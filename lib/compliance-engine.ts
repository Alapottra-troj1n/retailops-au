import { SupabaseClient } from '@supabase/supabase-js';
import { createNotification } from './notifications';
import { createAdminClient } from '@/lib/supabase/admin';
import {
    ComplianceFieldValidation,
    ComplianceSubmissionValueInsert
} from '@/types/database';
import { validateValue, FieldValueInput } from './compliance-validation';

/**
 * Compensating rollback for a partially-written compliance submission.
 *
 * Supabase's JS client has no multi-statement transaction, so the header is
 * already committed by the time a child insert can fail. This deletes the child
 * rows and then the header, so a half-written submission never becomes visible
 * to reports or approvals.
 *
 * Best-effort: failures are logged, never thrown, so they cannot mask the
 * original error that triggered the rollback.
 *
 * NOTE: the durable fix is a Postgres RPC that wraps the whole write in one
 * transaction (plan 1.7). This is the in-application stand-in until that lands.
 */
async function rollbackSubmission(supabase: SupabaseClient, submissionId: string): Promise<void> {
    const children = ['ComplianceSubmissionValue', 'CorrectiveAction', 'DigitalSignature'];

    for (const table of children) {
        const { error } = await supabase.from(table).delete().eq('submission_id', submissionId);
        if (error) {
            console.error(`[ComplianceEngine] Rollback: failed clearing ${table} for ${submissionId}:`, error.message);
        }
    }

    const { error } = await supabase
        .from('ComplianceSubmission')
        .delete()
        .eq('submission_id', submissionId);

    if (error) {
        console.error(
            `[ComplianceEngine] Rollback: FAILED to remove orphaned submission ${submissionId}:`,
            error.message
        );
    } else {
        console.warn(`[ComplianceEngine] Rolled back incomplete submission ${submissionId}`);
    }
}

export interface ValidationResult {
    isValid: boolean;
    errors: { field_id: string; row_index: number; error: string }[];
}

/**
 * Validates a batch of submitted compliance form values against template field schemas.
 */
export async function validateSubmission(
    values: FieldValueInput[],
    templateId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<ValidationResult> {
    // 1. Fetch Fields and Validations
    const { data: fields, error: fieldsError } = await supabase
        .from('ComplianceField')
        .select('*')
        .eq('template_id', templateId);

    if (fieldsError || !fields) {
        throw new Error('Failed to load compliance fields for validation.');
    }

    const fieldIds = fields.map(f => f.field_id);
    const { data: validations } = await supabase
        .from('ComplianceFieldValidation')
        .select('*')
        .in('field_id', fieldIds);

    const validationMap = new Map<string, ComplianceFieldValidation>();
    validations?.forEach(v => validationMap.set(v.field_id, v));

    const errors: { field_id: string; row_index: number; error: string }[] = [];

    // 2. Validate values
    for (const input of values) {
        const field = fields.find(f => f.field_id === input.field_id);
        if (!field) continue;

        const valConfig = validationMap.get(input.field_id) || null;
        const err = validateValue(input.value_text, field, valConfig, values);
        if (err) {
            errors.push({
                field_id: input.field_id,
                row_index: input.row_index ?? 0,
                error: err
            });
        }

        // Duplicate window validation (prevent submitting duplicate readings within N hours)
        if (valConfig?.duplicate_hours_window && input.value_text !== '') {
            const windowHours = valConfig.duplicate_hours_window;
            const checkTime = new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString();
            
            // `!inner` is required: without it PostgREST applies the embedded
            // filters to the joined payload only, NOT to the parent row selection,
            // so the duplicate window would match values from every other tenant.
            const { data: duplicateCheck } = await supabase
                .from('ComplianceSubmissionValue')
                .select('value_id, ComplianceSubmission!inner(submitted_at)')
                .eq('field_id', input.field_id)
                .eq('value_text', input.value_text)
                .eq('row_index', input.row_index ?? 0)
                .eq('ComplianceSubmission.business_id', businessId)
                .gt('ComplianceSubmission.submitted_at', checkTime);

            if (duplicateCheck && duplicateCheck.length > 0) {
                errors.push({
                    field_id: input.field_id,
                    row_index: input.row_index ?? 0,
                    error: `A duplicate value was already logged within the last ${windowHours} hours.`
                });
            }
        }
    }

    // 3. Check for missing required fields that weren't sent in payload
    fields.forEach(field => {
        if (field.is_required && field.field_type !== 'grid') {
            const hasVal = values.some(v => v.field_id === field.field_id);
            if (!hasVal) {
                errors.push({
                    field_id: field.field_id,
                    row_index: 0,
                    error: `${field.label} is required.`
                });
            }
        }
    });

    return {
        isValid: errors.length === 0,
        errors
    };
}

/**
 * Process a compliance log submission.
 */
export async function submitComplianceLog(
    params: {
        template_id: string;
        shift_id?: string | null;
        user_id?: string | null;
        business_id: string;
        values: FieldValueInput[];
        notes?: string;
        gps_coordinates?: any;
        corrective_action?: string;
        employee_signature_url?: string;
    },
    supabase: SupabaseClient
) {
    const { template_id, shift_id, user_id, business_id, values, notes, gps_coordinates, corrective_action, employee_signature_url } = params;

    // 1. Fetch template settings
    const { data: template, error: tempError } = await supabase
        .from('ComplianceLogTemplate')
        .select('*')
        .eq('template_id', template_id)
        .eq('business_id', business_id)
        .single();

    if (tempError || !template) {
        throw new Error('Compliance template not found.');
    }

    // 2. Validate Submission
    const valResult = await validateSubmission(values, template_id, business_id, supabase);

    // 3. Determine Status
    // A submission is pending approval if validation fails (out of range/missing required parameters) OR if manager approval is explicitly required
    let finalStatus: 'completed' | 'pending_approval' = 'completed';
    const isOutofRange = !valResult.isValid;

    if (isOutofRange || template.manager_approval_required) {
        finalStatus = 'pending_approval';
    }

    // 4. Save Submission
    const { data: submission, error: subError } = await supabase
        .from('ComplianceSubmission')
        .insert({
            template_id,
            shift_id: shift_id || null,
            user_id: user_id || null,
            business_id,
            status: finalStatus,
            notes: notes || null,
            gps_coordinates: gps_coordinates || null
        })
        .select()
        .single();

    if (subError || !submission) {
        throw subError || new Error('Failed to save compliance log submission header.');
    }

    // 5. Save Values
    const valInserts: ComplianceSubmissionValueInsert[] = values.map(val => {
        const errorItem = valResult.errors.find(e => e.field_id === val.field_id && e.row_index === (val.row_index ?? 0));
        return {
            submission_id: submission.submission_id,
            field_id: val.field_id,
            row_index: val.row_index ?? 0,
            value_text: val.value_text,
            is_valid: !errorItem,
            validation_error: errorItem ? errorItem.error : null
        };
    });

    const { error: valsError } = await supabase
        .from('ComplianceSubmissionValue')
        .insert(valInserts);

    if (valsError) {
        // The header is already committed. Without a rollback it would remain as an
        // orphaned submission carrying a status but no readings — which reads as a
        // completed compliance log in every report.
        await rollbackSubmission(supabase, submission.submission_id);
        throw valsError;
    }

    // 6. Save Corrective Action if validation failed
    if (isOutofRange && corrective_action) {
        const { error: caError } = await supabase
            .from('CorrectiveAction')
            .insert({
                submission_id: submission.submission_id,
                user_id: user_id || null,
                action_taken: corrective_action
            });

        if (caError) {
            // Fatal when out of range: the corrective action is what permits the
            // checklist item to complete (step 8). Recording completion without the
            // action that justified it would be a false compliance record.
            console.error('[ComplianceEngine] Failed to save corrective action:', caError);
            await rollbackSubmission(supabase, submission.submission_id);
            throw caError;
        }
    }

    // 7. Save Signature if provided
    if (employee_signature_url) {
        const { error: sigError } = await supabase
            .from('DigitalSignature')
            .insert({
                submission_id: submission.submission_id,
                user_id: user_id || null, // anonymous submissions store no signer
                signer_role: 'employee',
                signature_url: employee_signature_url
            });
        if (sigError) console.error('[ComplianceEngine] Failed to save signature:', sigError);
    }

    // 8. Update checklist item status if linked to a shift checklist
    //
    // A reading that fell outside safe bounds only completes the task when the
    // employee also recorded a corrective action. Otherwise the item stays
    // 'pending' so the clock-out gate continues to hold — an out-of-range log is
    // not a completed one. The submission is still linked either way, so the UI
    // can show what was entered.
    const completesTask = !isOutofRange || !!corrective_action;

    if (shift_id) {
        const adminSupabase = createAdminClient();
        const { data: checklistItems } = await adminSupabase
            .from('ShiftChecklistItem')
            .select('checklist_item_id')
            .eq('shift_id', shift_id)
            .eq('business_id', business_id)
            .eq('compliance_template_id', template_id);

        if (checklistItems && checklistItems.length > 0) {
            const { error: chUpdateError } = await adminSupabase
                .from('ShiftChecklistItem')
                .update({
                    status: completesTask ? 'done' : 'pending',
                    completed_by: completesTask ? (user_id || null) : null,
                    completed_at: completesTask ? new Date().toISOString() : null,
                    compliance_submission_id: submission.submission_id
                })
                .eq('shift_id', shift_id)
                .eq('business_id', business_id)
                .eq('compliance_template_id', template_id);

            if (chUpdateError) {
                console.error('[ComplianceEngine] Failed to link checklist item:', chUpdateError);
            }
        }
    }

    // 9. Send Alerts for Failures / Approval Requests
    if (isOutofRange || finalStatus === 'pending_approval') {
        // Fetch managers/owners to notify
        const { data: managers } = await supabase
            .from('User')
            .select('user_id')
            .eq('business_id', business_id)
            .in('role', ['owner', 'manager']);

        const managerIds = managers?.map((m: any) => m.user_id) || [];
        if (managerIds.length > 0) {
            const title = isOutofRange 
                ? `⚠️ Compliance Failure: ${template.name}`
                : `📋 Review Required: ${template.name}`;
            const message = isOutofRange
                ? corrective_action
                    ? `A value fell outside safe bounds. Corrective Action logged. Review is pending.`
                    : `A value fell outside safe bounds and NO corrective action was recorded. The task remains incomplete.`
                : `A new compliance entry requires manager sign-off.`;

            await createNotification({
                business_id,
                user_ids: managerIds,
                actor_id: user_id || null,
                type: 'CHECKLIST_REMINDER', // Reuse generic template checklist reminder type
                title,
                message,
                entity_id: submission.submission_id,
                entity_type: 'compliance_submission',
                // Kept under /manager/ on purpose: notification-bell.tsx and
                // resolvePushUrl() swap only the leading role segment at click
                // time, so this must stay a valid path under both /manager and
                // /owner. The ?tab= survives that rewrite untouched.
                link_url: `/manager/compliance?tab=approvals`,
                supabaseClient: supabase
            });
        }
    }

    return {
        success: true,
        submission_id: submission.submission_id,
        status: finalStatus,
        isValid: valResult.isValid,
        errors: valResult.errors,
        /** False when an out-of-range reading was logged without a corrective action,
         *  meaning the linked checklist item is still 'pending'. */
        completesTask
    };
}
