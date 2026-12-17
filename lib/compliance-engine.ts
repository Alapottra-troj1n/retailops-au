import { SupabaseClient } from '@supabase/supabase-js';
import { createNotification } from './notifications';
import { createAdminClient } from '@/lib/supabase/admin';
import { logAudit } from '@/lib/audit';
import {
    ComplianceFieldValidation,
    ComplianceSubmissionValueInsert
} from '@/types/database';
import { validateValue, FieldValueInput, orderedPair } from './compliance-validation';
import { pushCopiesToShopTasks } from '@/lib/shop-task-server';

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

/** One field as the template builder sends it. */
export interface IncomingComplianceField {
    /** Present when the field already exists and must be UPDATED, not recreated. */
    field_id?: string | null;
    /** The builder's local id for this row. Conditional rules reference it. */
    client_id?: string | null;
    label: string;
    field_type: string;
    instructions?: string | null;
    is_required?: boolean;
    sort_order?: number;
    grid_columns_json?: any;
    /** Choice list for 'dropdown' and 'checklist'. Ignored by other types. */
    options_json?: string[] | null;
    validation?: any;
}

/** The field types whose answer must be one of a configured list. */
export const CHOICE_FIELD_TYPES = ['dropdown', 'checklist'] as const;

/**
 * Normalise a submitted choice list: strings only, trimmed, no blanks, no
 * duplicates, order preserved. Returns null for a field type that has no
 * choices, so the column stays NULL rather than holding an empty array.
 */
export function normaliseFieldOptions(fieldType: string, raw: unknown): string[] | null {
    if (!(CHOICE_FIELD_TYPES as readonly string[]).includes(fieldType)) return null;
    if (!Array.isArray(raw)) return null;

    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of raw) {
        if (typeof entry !== 'string') continue;
        const label = entry.trim();
        if (!label || seen.has(label)) continue;
        seen.add(label);
        out.push(label);
    }
    return out.length > 0 ? out : null;
}

/** Thrown when applying a field set would destroy recorded readings. */
export class ComplianceFieldInUseError extends Error {
    constructor(public readonly labels: string[]) {
        super(
            `Cannot remove ${labels.length === 1 ? 'the field' : 'the fields'} ${labels
                .map((l) => `"${l}"`)
                .join(', ')} because ${labels.length === 1 ? 'it has' : 'they have'} already been filled in on a submitted log. ` +
                'Archive this template and create a new version instead, so the existing records stay readable.'
        );
    }
}

/**
 * Reconcile a template's fields with what the builder submitted.
 *
 * Why this is not "delete them all and re-insert":
 *   ComplianceSubmissionValue.field_id references ComplianceField ON DELETE
 *   CASCADE. Recreating the field set therefore deleted every reading ever
 *   recorded against this template — a submitted log survived as a header with
 *   no values, which is exactly the record the log exists to keep. Editing a
 *   template's wording must not rewrite history.
 *
 * Conditional rules are resolved here too. The builder points
 * validation.conditional_field_id at ITS OWN row id, which for a field that has
 * never been saved is a Math.random() string. Inserted verbatim that violates
 * the foreign key and fails the whole save, so it is mapped through the ids
 * this function actually wrote.
 *
 * Throws ComplianceFieldInUseError when a field the caller dropped already
 * carries submitted values.
 */
export async function syncComplianceFields(
    supabase: SupabaseClient,
    templateId: string,
    fields: IncomingComplianceField[]
): Promise<void> {
    const { data: existing, error: existingError } = await supabase
        .from('ComplianceField')
        .select('field_id')
        .eq('template_id', templateId);

    if (existingError) throw existingError;

    const existingIds = new Set((existing || []).map((f: any) => f.field_id));
    const keptIds = new Set(
        fields
            .map((f) => f.field_id)
            .filter((id): id is string => !!id && existingIds.has(id))
    );
    const removedIds = [...existingIds].filter((id) => !keptIds.has(id));

    // Refuse to drop a field that has been answered. Fails BEFORE any write, so
    // a rejected save leaves the template exactly as it was.
    if (removedIds.length > 0) {
        const { data: usedValues, error: usedError } = await supabase
            .from('ComplianceSubmissionValue')
            .select('field_id')
            .in('field_id', removedIds);

        if (usedError) throw usedError;

        const usedIds = [...new Set((usedValues || []).map((v: any) => v.field_id))];
        if (usedIds.length > 0) {
            const { data: usedFields } = await supabase
                .from('ComplianceField')
                .select('field_id, label')
                .in('field_id', usedIds);
            throw new ComplianceFieldInUseError(
                (usedFields || []).map((f: any) => f.label || 'Unnamed field')
            );
        }

        const { error: deleteError } = await supabase
            .from('ComplianceField')
            .delete()
            .in('field_id', removedIds);

        if (deleteError) throw deleteError;
    }

    // clientId -> the field_id actually stored, so conditional rules resolve.
    const resolvedIds = new Map<string, string>();
    // Same ids by position, so a field that carries neither a client_id nor a
    // field_id still gets its own validation row written.
    const resolvedByIndex: string[] = [];

    for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        const payload = {
            label: f.label,
            field_type: f.field_type,
            instructions: f.instructions || null,
            is_required: f.is_required !== false,
            sort_order: f.sort_order ?? i,
            grid_columns_json: f.grid_columns_json || null,
            // Cleared when a field is switched away from a choice type, so a
            // stale list cannot come back if it is switched to one again.
            options_json: normaliseFieldOptions(f.field_type, f.options_json)
        };

        let fieldId: string;

        if (f.field_id && keptIds.has(f.field_id)) {
            const { error } = await supabase
                .from('ComplianceField')
                .update({ ...payload, updated_at: new Date().toISOString() })
                .eq('field_id', f.field_id);
            if (error) throw error;
            fieldId = f.field_id;
        } else {
            const { data, error } = await supabase
                .from('ComplianceField')
                .insert({ template_id: templateId, ...payload })
                .select('field_id')
                .single();
            if (error || !data) throw error || new Error('Failed to save compliance field.');
            fieldId = data.field_id;
        }

        if (f.client_id) resolvedIds.set(f.client_id, fieldId);
        if (f.field_id) resolvedIds.set(f.field_id, fieldId);
        resolvedIds.set(fieldId, fieldId);
        resolvedByIndex[i] = fieldId;
    }

    // Validation rows are cheap to rebuild and carry no history of their own,
    // so they are replaced wholesale once every field id is known.
    const allFieldIds = [...new Set(resolvedIds.values())];
    if (allFieldIds.length > 0) {
        const { error: clearError } = await supabase
            .from('ComplianceFieldValidation')
            .delete()
            .in('field_id', allFieldIds);
        if (clearError) throw clearError;
    }

    for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        const val = f.validation;
        if (!val) continue;

        const fieldId = resolvedByIndex[i];
        if (!fieldId) continue;

        // An unresolvable dependency is dropped rather than inserted: it would
        // violate the foreign key and take the whole save down with it.
        const conditionalRaw = val.conditional_field_id || null;
        const conditionalId = conditionalRaw ? resolvedIds.get(conditionalRaw) ?? null : null;

        // Stored low-high whichever order they were typed in (see orderedPair).
        const [minValue, maxValue] = orderedPair(val.min_value ?? null, val.max_value ?? null);
        const [rangeStart, rangeEnd] = orderedPair(val.accepted_range_start ?? null, val.accepted_range_end ?? null);

        const { error } = await supabase
            .from('ComplianceFieldValidation')
            .insert({
                field_id: fieldId,
                min_value: minValue,
                max_value: maxValue,
                accepted_range_start: rangeStart,
                accepted_range_end: rangeEnd,
                regex_pattern: val.regex_pattern || null,
                duplicate_hours_window: val.duplicate_hours_window || null,
                conditional_field_id: conditionalId,
                conditional_value: conditionalId ? val.conditional_value || null : null
            });

        if (error) throw error;
    }
}

/**
 * Who to tell about a compliance event on this template.
 *
 * ComplianceLogTemplate.notification_recipients has always been stored and
 * never read: every alert went to every owner and manager regardless of who the
 * template nominated. On a template that exists to route a fridge failure to
 * the person responsible for the fridge, that made the setting a decoration.
 *
 * The nominated list wins when it holds anyone still valid. Each id is checked
 * against the business — the column is a bare text[] with no foreign key, so a
 * stale id from a departed employee would otherwise silently address nobody and
 * the alert would be lost rather than misdelivered.
 *
 * Falls back to every owner and manager: an unset list, or one whose members
 * have all left, must not mean "tell no one" for a compliance failure.
 */
export async function resolveComplianceRecipients(
    supabase: SupabaseClient,
    businessId: string,
    notificationRecipients: string[] | null | undefined
): Promise<string[]> {
    const nominated = (notificationRecipients ?? []).filter(
        (id): id is string => typeof id === 'string' && id.trim() !== ''
    );

    if (nominated.length > 0) {
        const { data: valid } = await supabase
            .from('User')
            .select('user_id')
            .eq('business_id', businessId)
            .in('user_id', nominated);

        const ids = (valid ?? []).map((u: any) => u.user_id);
        if (ids.length > 0) return ids;

        console.warn(
            `[ComplianceEngine] notification_recipients named ${nominated.length} user(s), none of whom are in business ${businessId}. Falling back to owners and managers.`
        );
    }

    const { data: managers } = await supabase
        .from('User')
        .select('user_id')
        .eq('business_id', businessId)
        .in('role', ['owner', 'manager']);

    return (managers ?? []).map((m: any) => m.user_id);
}

/**
 * Why a value failed. Alerts used to call every failure "a value fell outside
 * safe bounds", so a log with a required photo left blank was announced as a
 * temperature problem and sent someone to check a fridge that was fine.
 */
export type ValidationErrorKind = 'out_of_range' | 'missing' | 'duplicate';

export interface ValidationResult {
    isValid: boolean;
    errors: { field_id: string; row_index: number; error: string; kind: ValidationErrorKind }[];
}

/** How many of a result's errors are of each kind, for the alert wording. */
export function countErrorKinds(errors: Array<{ kind?: ValidationErrorKind }> | null | undefined) {
    const list = errors ?? [];
    return {
        missing: list.filter((e) => e.kind === 'missing').length,
        // Untagged counts as out of range: that is what every error meant before kinds.
        outOfRange: list.filter((e) => e.kind !== 'missing').length,
    };
}

/**
 * Validates a batch of submitted compliance form values against template field schemas.
 */
export async function validateSubmission(
    values: FieldValueInput[],
    templateId: string,
    businessId: string,
    supabase: SupabaseClient,
    /**
     * The submission being corrected, when there is one. Its own current
     * readings are left out of the duplicate check, or saving a correction
     * would be refused as a duplicate of itself.
     */
    options: { excludeSubmissionId?: string | null } = {}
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

    const errors: ValidationResult['errors'] = [];

    // 2. Validate values
    for (const input of values) {
        const field = fields.find(f => f.field_id === input.field_id);
        if (!field) continue;

        const valConfig = validationMap.get(input.field_id) || null;
        const err = validateValue(input.value_text, field, valConfig, values);
        if (err) {
            // A blank answer (or an unticked required checkbox) failed for
            // being absent; anything with a value in it failed its rules.
            const blank = (input.value_text ?? '').trim() === '' ||
                (field.field_type === 'checkbox' && field.is_required && (input.value_text ?? '').trim() !== 'true');
            errors.push({
                field_id: input.field_id,
                row_index: input.row_index ?? 0,
                error: err,
                kind: blank ? 'missing' : 'out_of_range'
            });
        }

        // Duplicate window validation (prevent submitting duplicate readings within N hours)
        // Recurring physical measurements (temperature, weight, currency) are excluded so identical valid readings across shifts are not blocked.
        const isRecurringMeasurement = ['temperature', 'weight', 'currency'].includes(field.field_type);
        if (valConfig?.duplicate_hours_window && input.value_text !== '' && !isRecurringMeasurement) {
            const windowHours = valConfig.duplicate_hours_window;
            const checkTime = new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString();
            
            // `!inner` is required: without it PostgREST applies the embedded
            // filters to the joined payload only, NOT to the parent row selection,
            // so the duplicate window would match values from every other tenant.
            let duplicateQuery = supabase
                .from('ComplianceSubmissionValue')
                .select('value_id, ComplianceSubmission!inner(submitted_at)')
                .eq('field_id', input.field_id)
                .eq('value_text', input.value_text)
                .eq('row_index', input.row_index ?? 0)
                .eq('ComplianceSubmission.business_id', businessId)
                .gt('ComplianceSubmission.submitted_at', checkTime);
            if (options.excludeSubmissionId) {
                duplicateQuery = duplicateQuery.neq('submission_id', options.excludeSubmissionId);
            }
            const { data: duplicateCheck } = await duplicateQuery;

            if (duplicateCheck && duplicateCheck.length > 0) {
                errors.push({
                    field_id: input.field_id,
                    row_index: input.row_index ?? 0,
                    error: `A duplicate value was already logged within the last ${windowHours} hours.`,
                    kind: 'duplicate'
                });
            }
        }
    }

    // 3. Check for missing required and conditionally required fields that weren't sent in payload.
    //
    // Grids are included. They used to be excluded outright, so marking a
    // temperature grid "required" bought nothing — a log could be submitted
    // with zero rows in it and still read as complete. A grid sends one value
    // per row, so "no values for this field" is precisely "no rows".
    fields.forEach(field => {
        const valConfig = validationMap.get(field.field_id);
        let isConditionallyRequired = false;
        if (valConfig?.conditional_field_id) {
            const sibling = values.find(v => v.field_id === valConfig.conditional_field_id);
            if (sibling && sibling.value_text === valConfig.conditional_value) {
                isConditionallyRequired = true;
            }
        }

        if (field.is_required || isConditionallyRequired) {
            const hasVal = values.some(v => v.field_id === field.field_id && v.value_text !== undefined && v.value_text !== null && v.value_text.trim() !== '');
            if (!hasVal) {
                errors.push({
                    field_id: field.field_id,
                    row_index: 0,
                    error: isConditionallyRequired
                        ? `${field.label} is required under this condition.`
                        : `${field.label} is required.`,
                    kind: 'missing'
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
 * The template's own signature and photo rules. Throws the message the person
 * filling the form should see.
 */
async function assertSignOffRules(
    template: { employee_signature_required?: boolean | null; photo_required?: boolean | null },
    template_id: string,
    values: FieldValueInput[],
    employee_signature_url: string | null | undefined,
    supabase: SupabaseClient
) {
    if (template.employee_signature_required && !employee_signature_url) {
        throw new Error('This compliance log requires your signature before it can be submitted.');
    }

    if (template.photo_required) {
        const photoFieldIds = new Set(
            (await supabase
                .from('ComplianceField')
                .select('field_id')
                .eq('template_id', template_id)
                .eq('field_type', 'photo')
            ).data?.map((f: any) => f.field_id) ?? []
        );

        const hasPhoto = values.some(
            (v) => photoFieldIds.has(v.field_id) && (v.value_text ?? '').trim() !== ''
        );

        if (!hasPhoto) {
            throw new Error('This compliance log requires a photo before it can be submitted.');
        }
    }
}

/**
 * Tell the template's reviewers that a log failed or needs sign-off.
 *
 * Shared by a new submission and a corrected manual log, so the wording of the
 * alert cannot drift between the two.
 */
async function alertComplianceReviewers(params: {
    supabase: SupabaseClient;
    business_id: string;
    template: { name: string; notification_recipients?: string[] | null };
    submission_id: string;
    errors: ValidationResult['errors'];
    actorId: string | null;
    skipUserId?: string | null;
    hasCorrectiveAction: boolean;
    taskLeftIncomplete: boolean;
    /** Prefixed to the title, e.g. for a corrected log. */
    titlePrefix?: string;
}) {
    const { supabase, business_id, template, submission_id, errors, actorId, skipUserId, hasCorrectiveAction, taskLeftIncomplete, titlePrefix = '' } = params;

    const recipientIds = await resolveComplianceRecipients(
        supabase,
        business_id,
        template.notification_recipients
    );
    const managerIds = skipUserId ? recipientIds.filter((id) => id !== skipUserId) : recipientIds;
    if (managerIds.length === 0) return;

    // Say what actually went wrong. A blank required field is not a
    // reading outside safe bounds, and only a log opened from a shift
    // has a task left incomplete.
    const { missing, outOfRange } = countErrorKinds(errors);
    const missingLabels = errors
        .filter((e) => e.kind === 'missing')
        .map((e) => e.error.replace(/ is required.*$| must be checked\.$/, ''))
        .join(', ');
    const taskNote = taskLeftIncomplete ? ' The task remains incomplete.' : '';

    const title = titlePrefix + (outOfRange > 0
        ? `⚠️ Compliance Failure: ${template.name}`
        : missing > 0
            ? `📋 Incomplete Log: ${template.name}`
            : `📋 Review Required: ${template.name}`);

    let message: string;
    if (outOfRange > 0) {
        message = hasCorrectiveAction
            ? `A value fell outside safe bounds. Corrective Action logged. Review is pending.`
            : `A value fell outside safe bounds and NO corrective action was recorded.${taskNote}`;
        if (missing > 0) message += ` Also left blank: ${missingLabels}.`;
    } else if (missing > 0) {
        message = `Submitted with required fields left blank: ${missingLabels}. Review is pending.${taskNote}`;
    } else {
        message = `A new compliance entry requires manager sign-off.`;
    }

    await createNotification({
        business_id,
        user_ids: managerIds,
        actor_id: actorId,
        type: 'CHECKLIST_REMINDER', // Reuse generic template checklist reminder type
        title,
        message,
        entity_id: submission_id,
        entity_type: 'compliance_submission',
        // Kept under /manager/ on purpose: notification-bell.tsx and
        // resolvePushUrl() swap only the leading role segment at click
        // time, so this must stay a valid path under both /manager and
        // /owner. The ?tab= survives that rewrite untouched.
        link_url: `/manager/compliance?tab=approvals`,
        supabaseClient: supabase
    });
}

/**
 * Process a compliance log submission.
 */
export async function submitComplianceLog(
    params: {
        template_id: string;
        shift_id?: string | null;
        /** The ShiftChecklistItem this log was opened from, when there is one. */
        checklist_item_id?: string | null;
        user_id?: string | null;
        business_id: string;
        values: FieldValueInput[];
        notes?: string;
        gps_coordinates?: any;
        corrective_action?: string;
        employee_signature_url?: string;
        /**
         * Set when the log is being added by hand from the History tab (see
         * lib/compliance-manual.ts). `user_id` is still whose reading it is;
         * this records who typed it in, when the reading was taken, and why.
         * The caller has already authorised and validated it.
         */
        manual?: {
            entered_by: string;
            recorded_at: string;
            reason: string;
        } | null;
    },
    supabase: SupabaseClient
) {
    const { template_id, shift_id, checklist_item_id, user_id, business_id, values, notes, gps_coordinates, corrective_action, employee_signature_url, manual } = params;

    // Who is vouching for what was written: the person who filled the form,
    // or, for a manual log, the person who typed it in. They drew the
    // signature and wrote the corrective action, not the staff member the
    // reading belongs to.
    const actorId = manual?.entered_by ?? (user_id || null);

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

    // 2a. The template's own sign-off rules, enforced HERE rather than only in
    //     the form.
    //
    // Every one of these was a client-side check. The API accepted a submission
    // without the signature the template demanded, and form-runner's signature
    // upload caught its own failure, warned "Continuing anyway" and submitted a
    // null — so the log that a person signed for could be stored unsigned. A
    // rule that only the form enforces is not a rule; it is a suggestion, and a
    // compliance record is exactly where that distinction is load-bearing.
    await assertSignOffRules(template, template_id, values, employee_signature_url, supabase);

    // 2. Validate Submission
    const valResult = await validateSubmission(values, template_id, business_id, supabase);

    // 3. Determine Status
    // A submission is pending approval if validation fails (out of range/missing required parameters) OR if manager approval is explicitly required
    let finalStatus: 'completed' | 'pending_approval' = 'completed';
    const isOutofRange = !valResult.isValid;

    if (isOutofRange || template.manager_approval_required) {
        finalStatus = 'pending_approval';
    }

    // 3b. Which version of the form this answers.
    //
    // A template stays editable after logs exist against it, so without this a
    // reading is read back through whatever the form says today — a range
    // tightened later makes a compliant reading look like a failure, and a
    // renamed field relabels history. Recorded at submit time because that is
    // the only moment the pairing is known for certain.
    const { data: currentVersion } = await supabase
        .from('AuditHistory')
        .select('version')
        .eq('template_id', template_id)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle();

    // 4. Save Submission
    const insertSubmission = (enteredBy: string | null | undefined) => supabase
        .from('ComplianceSubmission')
        .insert({
            template_id,
            shift_id: shift_id || null,
            user_id: user_id || null,
            business_id,
            status: finalStatus,
            template_version: currentVersion?.version ?? null,
            notes: notes || null,
            gps_coordinates: gps_coordinates || null,
            // A manual log is dated when the reading was taken, so it lands on
            // the right day in every report; when it was really typed in is
            // kept in entered_at (migration 047).
            ...(manual ? {
                submitted_at: manual.recorded_at,
                is_manual: true,
                entered_by: enteredBy ?? null,
                entered_at: new Date().toISOString(),
                manual_reason: manual.reason,
            } : {})
        })
        .select()
        .single();

    let { data: submission, error: subError } = await insertSubmission(manual?.entered_by);
    // Before migration 056, entered_by must be a "User" row, and a plain
    // employee has none: keep the log, without the name, rather than lose it.
    if (subError && manual?.entered_by && /entered_by_fkey/.test(subError.message || '')) {
        ({ data: submission, error: subError } = await insertSubmission(null));
    }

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
                user_id: actorId,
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
                user_id: actorId, // anonymous submissions store no signer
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

    //
    // The task is identified by checklist_item_id when the caller knows it. The
    // template alone is not an identifier: a shift may legitimately carry the
    // same form twice (a fridge check at open AND at close), and matching on
    // compliance_template_id ticked both off from a single submission.
    // Matching on the template is kept only as the fallback for a caller that
    // sends no item id, and even then it is confined to items not already
    // linked to a submission.
    if (shift_id) {
        const adminSupabase = createAdminClient();

        let itemQuery = adminSupabase
            .from('ShiftChecklistItem')
            .update({
                status: completesTask ? 'done' : 'pending',
                completed_by: completesTask ? (user_id || null) : null,
                completed_at: completesTask ? new Date().toISOString() : null,
                compliance_submission_id: submission.submission_id
            })
            .eq('shift_id', shift_id)
            .eq('business_id', business_id);

        itemQuery = checklist_item_id
            ? itemQuery.eq('checklist_item_id', checklist_item_id)
            : itemQuery.eq('compliance_template_id', template_id).is('compliance_submission_id', null);

        const { data: linked, error: chUpdateError } = await itemQuery.select('checklist_item_id');

        if (chUpdateError) {
            console.error('[ComplianceEngine] Failed to link checklist item:', chUpdateError);
        } else {
            // A shared check (migration 069) is answered for the whole shop.
            await pushCopiesToShopTasks((linked || []).map((r: { checklist_item_id: string }) => r.checklist_item_id), adminSupabase);
        }
    }

    // 9. Send Alerts for Failures / Approval Requests
    if (isOutofRange || finalStatus === 'pending_approval') {
        await alertComplianceReviewers({
            supabase,
            business_id,
            template,
            submission_id: submission.submission_id,
            errors: valResult.errors,
            actorId,
            // Nobody is told about the log they just typed in themselves.
            skipUserId: manual?.entered_by ?? null,
            hasCorrectiveAction: !!corrective_action,
            taskLeftIncomplete: !!shift_id && !completesTask,
        });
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

/** The submission header a correction starts from. */
export interface ManualLogRow {
    submission_id: string;
    template_id: string;
    business_id: string;
    user_id: string | null;
    status: string;
    submitted_at: string;
    manual_reason: string | null;
    notes: string | null;
}

/**
 * Correct a manually entered log in place: new readings, time, reason and
 * corrective action, re-validated exactly as a new submission is.
 *
 * The caller has already authorised the edit (manualLogEditProblem). What the
 * log said before is written to the audit log, so a correction never erases
 * what was first recorded. A manual log is never linked to a shift task, so
 * nothing on any shift changes.
 *
 * No multi-statement transaction is available (see rollbackSubmission), so the
 * steps are ordered to be undoable: header, then the new readings, then the
 * old readings removed. A failure undoes the steps before it.
 */
export async function updateManualComplianceLog(
    params: {
        submission: ManualLogRow;
        edited_by: string;
        values: FieldValueInput[];
        notes?: string | null;
        corrective_action?: string | null;
        employee_signature_url?: string | null;
        recorded_at: string;
        reason: string;
    },
    supabase: SupabaseClient
) {
    const { submission, edited_by, values, notes, corrective_action, employee_signature_url, recorded_at, reason } = params;
    const { submission_id, template_id, business_id } = submission;

    const { data: template, error: tempError } = await supabase
        .from('ComplianceLogTemplate')
        .select('*')
        .eq('template_id', template_id)
        .eq('business_id', business_id)
        .single();
    if (tempError || !template) {
        throw new Error('Compliance template not found.');
    }

    await assertSignOffRules(template, template_id, values, employee_signature_url, supabase);

    const valResult = await validateSubmission(values, template_id, business_id, supabase, {
        excludeSubmissionId: submission_id,
    });
    const isOutofRange = !valResult.isValid;
    const finalStatus: 'completed' | 'pending_approval' =
        isOutofRange || template.manager_approval_required ? 'pending_approval' : 'completed';

    // What the log said before, for the audit trail.
    const [{ data: oldValues }, { data: oldActions }] = await Promise.all([
        supabase.from('ComplianceSubmissionValue')
            .select('value_id, field_id, row_index, value_text')
            .eq('submission_id', submission_id),
        supabase.from('CorrectiveAction')
            .select('action_taken')
            .eq('submission_id', submission_id),
    ]);

    // 1. Header.
    const { error: headerError } = await supabase
        .from('ComplianceSubmission')
        .update({
            status: finalStatus,
            submitted_at: recorded_at,
            manual_reason: reason,
            notes: notes || null,
        })
        .eq('submission_id', submission_id)
        .eq('business_id', business_id);
    if (headerError) throw headerError;

    const restoreHeader = async () => {
        const { error } = await supabase
            .from('ComplianceSubmission')
            .update({
                status: submission.status,
                submitted_at: submission.submitted_at,
                manual_reason: submission.manual_reason,
                notes: submission.notes,
            })
            .eq('submission_id', submission_id)
            .eq('business_id', business_id);
        if (error) console.error('[ComplianceEngine] Edit rollback: header restore failed:', error.message);
    };

    // 2. The new readings, then 3. the old ones removed.
    const valInserts: ComplianceSubmissionValueInsert[] = values.map(val => {
        const errorItem = valResult.errors.find(e => e.field_id === val.field_id && e.row_index === (val.row_index ?? 0));
        return {
            submission_id,
            field_id: val.field_id,
            row_index: val.row_index ?? 0,
            value_text: val.value_text,
            is_valid: !errorItem,
            validation_error: errorItem ? errorItem.error : null
        };
    });

    const { data: inserted, error: insertError } = await supabase
        .from('ComplianceSubmissionValue')
        .insert(valInserts)
        .select('value_id');
    if (insertError) {
        await restoreHeader();
        throw insertError;
    }

    const previous = (oldValues ?? []) as Array<{ value_id: string; field_id: string; row_index: number; value_text: string }>;
    const oldIds = previous.map((v) => v.value_id);
    if (oldIds.length > 0) {
        const { error: deleteError } = await supabase
            .from('ComplianceSubmissionValue')
            .delete()
            .in('value_id', oldIds);
        if (deleteError) {
            const newIds = ((inserted ?? []) as Array<{ value_id: string }>).map((v) => v.value_id);
            if (newIds.length > 0) {
                await supabase.from('ComplianceSubmissionValue').delete().in('value_id', newIds);
            }
            await restoreHeader();
            throw deleteError;
        }
    }

    // 4. Corrective action: replaced, and only kept while a reading is out of range.
    await supabase.from('CorrectiveAction').delete().eq('submission_id', submission_id);
    if (isOutofRange && corrective_action) {
        const { error: caError } = await supabase
            .from('CorrectiveAction')
            .insert({ submission_id, user_id: edited_by, action_taken: corrective_action });
        if (caError) {
            console.error('[ComplianceEngine] Edit: failed to save corrective action:', caError);
            throw new Error('The readings were saved, but the corrective action was not. Open the log and save it again.');
        }
    }

    // 5. A new signature replaces the old one; none sent keeps the old one.
    if (employee_signature_url) {
        await supabase.from('DigitalSignature').delete()
            .eq('submission_id', submission_id)
            .eq('signer_role', 'employee');
        const { error: sigError } = await supabase
            .from('DigitalSignature')
            .insert({ submission_id, user_id: edited_by, signer_role: 'employee', signature_url: employee_signature_url });
        if (sigError) console.error('[ComplianceEngine] Edit: failed to save signature:', sigError);
    }

    await logAudit({
        businessId: business_id,
        tableName: 'ComplianceSubmission',
        recordId: submission_id,
        action: 'UPDATE',
        changedBy: edited_by,
        beforeValue: {
            status: submission.status,
            recorded_at: submission.submitted_at,
            reason: submission.manual_reason,
            notes: submission.notes,
            values: previous.map((v) => ({ field_id: v.field_id, row_index: v.row_index, value_text: v.value_text })),
            corrective_actions: ((oldActions ?? []) as Array<{ action_taken: string }>).map((a) => a.action_taken),
        },
        afterValue: {
            status: finalStatus,
            recorded_at,
            reason,
            notes: notes || null,
            values: values.map(v => ({ field_id: v.field_id, row_index: v.row_index ?? 0, value_text: v.value_text })),
            corrective_actions: isOutofRange && corrective_action ? [corrective_action] : [],
        },
        reason: 'Manual compliance log corrected',
    });

    if (isOutofRange || finalStatus === 'pending_approval') {
        await alertComplianceReviewers({
            supabase,
            business_id,
            template,
            submission_id,
            errors: valResult.errors,
            actorId: edited_by,
            skipUserId: edited_by,
            hasCorrectiveAction: !!corrective_action,
            taskLeftIncomplete: false,
            titlePrefix: 'Corrected: ',
        });
    }

    return {
        success: true,
        submission_id,
        status: finalStatus,
        isValid: valResult.isValid,
        errors: valResult.errors,
    };
}
