import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createAdminClient } from '@/lib/supabase/admin';
import { NextRequest } from 'next/server';

/**
 * GET /api/compliance-templates/[id]
 * 
 * Retrieve detailed configurations for a compliance log template
 * Access: Owner, Manager, Supervisor, Employee
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('compliance', 'read', 'owner', 'manager', 'supervisor', 'employee');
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
            .select('template_id')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (checkError || !oldTemplate) {
            return errorResponse('Compliance template not found', 404);
        }

        const { 
            name, 
            description, 
            department, 
            category, 
            is_active,
            is_archived,
            frequency, 
            shift_type, 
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

        // 2. Update Template settings
        const updatePayload: any = {};
        if (name !== undefined) updatePayload.name = name;
        if (description !== undefined) updatePayload.description = description;
        if (department !== undefined) updatePayload.department = department;
        if (category !== undefined) updatePayload.category = category;
        if (is_active !== undefined) updatePayload.is_active = is_active;
        if (is_archived !== undefined) updatePayload.is_archived = is_archived;
        if (frequency !== undefined) updatePayload.frequency = frequency;
        if (shift_type !== undefined) updatePayload.shift_type = shift_type;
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

        // 2.5 If archived, delete from template checklists and remove uncompleted shift checklist tasks
        if (is_archived === true) {
            // Delete from checklist templates
            await supabase
                .from('ChecklistTemplateItem')
                .delete()
                .eq('compliance_template_id', id);

            // Delete uncompleted checklist items in shift checklists
            await supabase
                .from('ShiftChecklistItem')
                .delete()
                .eq('compliance_template_id', id)
                .neq('status', 'done');
        }

        // 3. Track in Audit History (Save original settings delta)
        await supabase
            .from('AuditHistory')
            .insert({
                template_id: id,
                version: 1, // simplified version tracking
                changed_by: authUser.user_id,
                changes_json: body
            });

        // 4. Refresh Fields if payload contains 'fields'
        if (fields && Array.isArray(fields)) {
            // Delete old fields (foreign keys will automatically delete validations)
            await supabase
                .from('ComplianceField')
                .delete()
                .eq('template_id', id);

            // Re-insert fields
            for (let i = 0; i < fields.length; i++) {
                const f = fields[i];
                const { data: fieldData, error: fieldError } = await supabase
                    .from('ComplianceField')
                    .insert({
                        template_id: id,
                        label: f.label,
                        field_type: f.field_type,
                        instructions: f.instructions || null,
                        is_required: f.is_required !== false,
                        sort_order: f.sort_order ?? i,
                        grid_columns_json: f.grid_columns_json || null
                    })
                    .select()
                    .single();

                if (fieldError) {
                    console.error('Failed to update field:', fieldError);
                    return errorResponse(`Failed to recreate field: ${fieldError.message}`, 400);
                }

                if (f.validation) {
                    const val = f.validation;
                    const { error: valError } = await supabase
                        .from('ComplianceFieldValidation')
                        .insert({
                            field_id: fieldData.field_id,
                            min_value: val.min_value !== undefined ? val.min_value : null,
                            max_value: val.max_value !== undefined ? val.max_value : null,
                            accepted_range_start: val.accepted_range_start !== undefined ? val.accepted_range_start : null,
                            accepted_range_end: val.accepted_range_end !== undefined ? val.accepted_range_end : null,
                            regex_pattern: val.regex_pattern || null,
                            duplicate_hours_window: val.duplicate_hours_window || null,
                            conditional_field_id: val.conditional_field_id || null,
                            conditional_value: val.conditional_value || null
                        });

                    if (valError) {
                        console.error('Failed to recreate field validation:', valError);
                        return errorResponse(`Failed to recreate validation rule: ${valError.message}`, 400);
                    }
                }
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

        // 1. Delete associated ChecklistTemplateItem records
        const { error: chTemplateError } = await supabase
            .from('ChecklistTemplateItem')
            .delete()
            .eq('compliance_template_id', id);

        if (chTemplateError) {
            console.error('Failed to delete associated ChecklistTemplateItem records:', chTemplateError);
        }

        // 2. Delete associated ShiftChecklistItem records
        const { error: shiftItemError } = await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('compliance_template_id', id);

        if (shiftItemError) {
            console.error('Failed to delete associated ShiftChecklistItem records:', shiftItemError);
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
