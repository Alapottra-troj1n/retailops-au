import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requireAnyPermission, requirePermission } from '@/lib/permissions';
import { createAdminClient } from '@/lib/supabase/admin';
import { ComplianceFieldInUseError, syncComplianceFields } from '@/lib/compliance-engine';
import { templateSetupProblem } from '@/lib/compliance-validation';
import { NextRequest } from 'next/server';

/**
 * GET /api/compliance-templates/[id]
 * 
 * Retrieve detailed configurations for a compliance log template
 * Access: Owner, Manager, Supervisor, Employee
 *
 * 'checklists' and 'shifts' sit alongside 'compliance' because this endpoint has
 * TWO callers, not one. Managers read it to build a template; the person ON the
 * shift reads it to fill the form in that a checklist task links to. Gating it
 * on 'compliance' alone meant a custom role holding only "My Shifts" got a 401
 * here, and the "Open Compliance Form" link on their own task did nothing —
 * silently, because the client has no template to render.
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['compliance', 'checklists', 'shifts'], 'read', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = createAdminClient();

        const { data: template, error } = await supabase
            .from('ComplianceLogTemplate')
            .select(`
                *,
                fields:ComplianceField(
                    *,
                    validation:ComplianceFieldValidation!ComplianceFieldValidation_field_id_fkey(*)
                )
            `)
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !template) {
            return errorResponse(error?.message || 'Compliance template not found', 404);
        }

        if (template.fields && Array.isArray(template.fields)) {
            template.fields.sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        }

        return successResponse(template, 'Compliance template details loaded');
    } catch (err) {
        console.error('Get compliance template details error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/compliance-templates/[id]
 * 
 * Update compliance log template parameters (including archiving and field rebuilds)
 * Access: Owner, Manager
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('compliance', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = createAdminClient();

        // 1. Fetch old template to verify ownership
        const { data: oldTemplate, error: checkError } = await supabase
            .from('ComplianceLogTemplate')
            .select('template_id, photo_required')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (checkError || !oldTemplate) {
            return errorResponse('Compliance template not found', 404);
        }

        const { 
            name, 
            description, 
            is_active,
            is_archived,
            days_of_week, 
            effective_date, 
            expiry_date, 
            manager_approval_required, 
            employee_signature_required, 
            manager_signature_required, 
            photo_required, 
            corrective_action_required, 
            notification_recipients,
            fields // if sent, will completely refresh fields for the template
        } = body;

        // The template as it will stand after this save, whichever half of it
        // the request changes: "Photo required" switched on against the
        // existing fields, or the photo field removed while it stays on.
        // Archiving is let through, so a broken template can still be retired.
        if (is_archived !== true && (photo_required !== undefined || Array.isArray(fields))) {
            const fieldsAfter = Array.isArray(fields)
                ? fields
                : (await supabase.from('ComplianceField').select('field_type').eq('template_id', id)).data ?? [];
            const setupProblem = templateSetupProblem(photo_required ?? oldTemplate.photo_required, fieldsAfter);
            if (setupProblem) return errorResponse(setupProblem, 400);
        }

        // 2. Update Template settings
        const updatePayload: any = {};
        if (name !== undefined) updatePayload.name = name;
        if (description !== undefined) updatePayload.description = description;
        if (is_active !== undefined) updatePayload.is_active = is_active;
        if (is_archived !== undefined) updatePayload.is_archived = is_archived;
        if (days_of_week !== undefined) updatePayload.days_of_week = days_of_week;
        if (effective_date !== undefined) updatePayload.effective_date = effective_date;
        if (expiry_date !== undefined) updatePayload.expiry_date = expiry_date;
        if (manager_approval_required !== undefined) updatePayload.manager_approval_required = manager_approval_required;
        if (employee_signature_required !== undefined) updatePayload.employee_signature_required = employee_signature_required;
        if (manager_signature_required !== undefined) updatePayload.manager_signature_required = manager_signature_required;
        if (photo_required !== undefined) updatePayload.photo_required = photo_required;
        if (corrective_action_required !== undefined) updatePayload.corrective_action_required = corrective_action_required;
        if (notification_recipients !== undefined) updatePayload.notification_recipients = notification_recipients;

        updatePayload.updated_at = new Date().toISOString();

        const { data: template, error: tempError } = await supabase
            .from('ComplianceLogTemplate')
            .update(updatePayload)
            .eq('template_id', id)
            .select()
            .single();

        if (tempError || !template) {
            return errorResponse(tempError?.message || 'Failed to update template', 400);
        }

        // 2.5 If archived, detach the form from the tasks that link to it.
        //
        // Detach, not delete. Deleting the ChecklistTemplateItem removed the
        // TASK as well as the form — "Record fridge temperatures" vanished from
        // the opening checklist because the form behind it was retired, and no
        // amount of un-archiving brought it back. Downgrading it to a plain
        // task keeps the instruction on the list for a manager to re-point at a
        // replacement form.
        if (is_archived === true) {
            await supabase
                .from('ChecklistTemplateItem')
                .update({ item_type: 'task', compliance_template_id: null })
                .eq('business_id', authUser.business_id)
                .eq('compliance_template_id', id);

            // Shift checklists: only the outstanding ones. A task already
            // marked done is part of that shift's record.
            await supabase
                .from('ShiftChecklistItem')
                .update({ item_type: 'task', compliance_template_id: null })
                .eq('business_id', authUser.business_id)
                .eq('compliance_template_id', id)
                .neq('status', 'done');
        }

        // 3. Track in Audit History.
        //
        // The version used to be the literal 1 on every row, so 26 edits read as
        // 26 first versions and the history could not be ordered or cited. An
        // auditor asking "what did this form say when that log was signed?" had
        // no answer. Now it increments, and the row carries the fields as they
        // stand AFTER the change, so a version is a reconstructable snapshot
        // rather than a diff against something unrecorded.
        const { data: lastVersion } = await supabase
            .from('AuditHistory')
            .select('version')
            .eq('template_id', id)
            .order('version', { ascending: false })
            .limit(1)
            .maybeSingle();

        const { data: fieldsAfter } = await supabase
            .from('ComplianceField')
            .select('field_id, label, field_type, is_required, sort_order, options_json, grid_columns_json')
            .eq('template_id', id)
            .order('sort_order', { ascending: true });

        await supabase
            .from('AuditHistory')
            .insert({
                template_id: id,
                version: (lastVersion?.version ?? 0) + 1,
                changed_by: authUser.user_id,
                changes_json: { requested: body, fields_after: fieldsAfter ?? [] }
            });

        // 4. Reconcile fields if the payload contains 'fields'.
        //
        // This used to delete every ComplianceField and re-insert the set.
        // ComplianceSubmissionValue.field_id cascades on delete, so saving a
        // wording change to a template emptied out every log ever submitted
        // against it. syncComplianceFields updates what already exists, and
        // refuses to drop a field that has been filled in.
        if (fields && Array.isArray(fields)) {
            try {
                await syncComplianceFields(supabase, id, fields);
            } catch (fieldErr: any) {
                console.error('Failed to update compliance fields:', fieldErr);
                if (fieldErr instanceof ComplianceFieldInUseError) {
                    return errorResponse(fieldErr.message, 409);
                }
                return errorResponse(`Failed to update fields: ${fieldErr?.message ?? 'unknown error'}`, 400);
            }
        }

        return successResponse(template, 'Compliance log template updated successfully');
    } catch (err) {
        console.error('Update compliance template error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/compliance-templates/[id]
 * 
 * Permanent delete:
 * - Deletes associated tasks from checklist templates (ChecklistTemplateItem) and shift checklists (ShiftChecklistItem).
 * - Renames the template to [DELETED] <Name> and sets is_archived = true so that historical submissions remain visible.
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('compliance', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = createAdminClient();

        // Check template ownership and get name
        const { data: template, error: checkError } = await supabase
            .from('ComplianceLogTemplate')
            .select('template_id, name')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (checkError || !template) {
            return errorResponse('Compliance template not found', 404);
        }

        // 1. Detach the form from the checklist tasks that link to it, keeping
        //    the tasks themselves. See the same reasoning under archive above.
        const { error: chTemplateError } = await supabase
            .from('ChecklistTemplateItem')
            .update({ item_type: 'task', compliance_template_id: null })
            .eq('business_id', authUser.business_id)
            .eq('compliance_template_id', id);

        if (chTemplateError) {
            console.error('Failed to detach associated ChecklistTemplateItem records:', chTemplateError);
        }

        // 2. Same for shift checklists — but a COMPLETED task is that shift's
        //    record of what was done and stays exactly as it is. Deleting those
        //    rows, as this used to, erased the audit trail this soft-delete
        //    exists to preserve.
        const { error: shiftItemError } = await supabase
            .from('ShiftChecklistItem')
            .update({ item_type: 'task', compliance_template_id: null })
            .eq('business_id', authUser.business_id)
            .eq('compliance_template_id', id)
            .neq('status', 'done');

        if (shiftItemError) {
            console.error('Failed to detach associated ShiftChecklistItem records:', shiftItemError);
        }

        // 3. Soft-delete the template by renaming and archiving to preserve historical logs
        const newName = template.name.startsWith('[DELETED]') ? template.name : `[DELETED] ${template.name}`;
        const { error } = await supabase
            .from('ComplianceLogTemplate')
            .update({ 
                name: newName,
                is_archived: true, 
                is_active: false 
            })
            .eq('template_id', id);

        if (error) return errorResponse(error.message, 400);

        return successResponse(null, 'Compliance log template deleted successfully and tasks removed from checklists');
    } catch (err) {
        console.error('Delete compliance template error:', err);
        return errorResponse('Internal server error', 500);
    }
}
