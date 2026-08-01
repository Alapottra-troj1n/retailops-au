import { SupabaseClient } from '@supabase/supabase-js';
import { createNotification } from './notifications';
import { createAdminClient } from '@/lib/supabase/admin';
import { 
    ComplianceLogTemplate, 
    ComplianceField, 
    ComplianceFieldValidation, 
    ComplianceSubmission,
    ComplianceSubmissionValueInsert,
    ShiftChecklistItemStatus
} from '@/types/database';
import { validateValue, FieldValueInput } from './compliance-validation';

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
            
            const { data: duplicateCheck } = await supabase
                .from('ComplianceSubmissionValue')
                .select('value_id, ComplianceSubmission(submitted_at)')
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

    if (valsError) throw valsError;

    // 6. Save Corrective Action if validation failed
    if (isOutofRange && corrective_action) {
        const { error: caError } = await supabase
            .from('CorrectiveAction')
            .insert({
                submission_id: submission.submission_id,
                user_id: user_id || null,
                action_taken: corrective_action
            });
        if (caError) console.error('[ComplianceEngine] Failed to save corrective action:', caError);
    }

    // 7. Save Signature if provided
    if (employee_signature_url) {
        const { error: sigError } = await supabase
            .from('DigitalSignature')
            .insert({
                submission_id: submission.submission_id,
                user_id: user_id || template.business_id, // fallback if anonymous
                signer_role: 'employee',
                signature_url: employee_signature_url
            });
        if (sigError) console.error('[ComplianceEngine] Failed to save signature:', sigError);
    }

    // 8. Update checklist item status if linked to a shift checklist
    if (shift_id) {
        const adminSupabase = createAdminClient();
        const { data: checklistItems } = await adminSupabase
            .from('ShiftChecklistItem')
            .select('checklist_item_id')
            .eq('shift_id', shift_id)
            .eq('compliance_template_id', template_id);

        if (checklistItems && checklistItems.length > 0) {
            // Update the checklist item to indicate completion
            const { error: chUpdateError } = await adminSupabase
                .from('ShiftChecklistItem')
                .update({
                    status: 'done',
                    completed_by: user_id || null,
                    completed_at: new Date().toISOString(),
                    compliance_submission_id: submission.submission_id
                })
                .eq('shift_id', shift_id)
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
                ? `A value fell outside safe bounds. Corrective Action logged. Review is pending.`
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
                link_url: `/manager/compliance-approvals`,
                supabaseClient: supabase
            });
        }
    }

    return {
        success: true,
        submission_id: submission.submission_id,
        status: finalStatus,
        isValid: valResult.isValid,
        errors: valResult.errors
    };
}
