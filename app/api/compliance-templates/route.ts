import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createAdminClient } from '@/lib/supabase/admin';
import { NextRequest } from 'next/server';

/**
 * GET /api/compliance-templates
 * 
 * List all compliance log templates for the business
 * Access: Owner, Manager, Supervisor, Employee (Staff)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('compliance', 'read', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const isActive = searchParams.get('is_active');
        const shiftType = searchParams.get('shift_type');
        const showArchived = searchParams.get('show_archived') === 'true';

        const supabase = createAdminClient();

        let query = supabase
            .from('ComplianceLogTemplate')
            .select(`
                *,
                fields:ComplianceField(
                    *,
                    validation:ComplianceFieldValidation!ComplianceFieldValidation_field_id_fkey(*)
                )
            `)
            .eq('business_id', authUser.business_id)
            .eq('is_archived', showArchived)
            .not('name', 'like', '[DELETED]%')
            .order('created_at', { ascending: false });

        if (isActive !== null && isActive !== undefined) {
            query = query.eq('is_active', isActive === 'true');
        }
        if (shiftType) {
            query = query.eq('shift_type', shiftType);
        }

        const { data: templates, error } = await query;

        if (error) return errorResponse(error.message, 400);

        return successResponse(templates, `Found ${templates.length} template(s)`);
    } catch (err) {
        console.error('List compliance templates error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/compliance-templates
 * 
 * Create a new compliance log template and its fields + validation rules
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('compliance', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['name']);
        if (validationError) return errorResponse(validationError, 400);

        const {
            name,
            description,
            department,
            category,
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
            fields // array of field items
        } = body;

        const supabase = createAdminClient();

        // 1. Insert Template
        const { data: template, error: tempError } = await supabase
            .from('ComplianceLogTemplate')
            .insert({
                business_id: authUser.business_id,
                name,
                description: description || null,
                department: department || null,
                category: category || null,
                frequency: frequency || 'daily',
                shift_type: shift_type || 'any',
                days_of_week: days_of_week || null,
                effective_date: effective_date || new Date().toISOString().split('T')[0],
                expiry_date: expiry_date || null,
                manager_approval_required: !!manager_approval_required,
                employee_signature_required: !!employee_signature_required,
                manager_signature_required: !!manager_signature_required,
                photo_required: !!photo_required,
                corrective_action_required: !!corrective_action_required,
                notification_recipients: notification_recipients || null,
                is_active: true,
                is_archived: false
            })
            .select()
            .single();

        if (tempError || !template) {
            return errorResponse(tempError?.message || 'Failed to create template', 400);
        }

        // 2. Insert Fields and Validations if provided
        if (fields && Array.isArray(fields) && fields.length > 0) {
            for (let i = 0; i < fields.length; i++) {
                const f = fields[i];
                const { data: fieldData, error: fieldError } = await supabase
                    .from('ComplianceField')
                    .insert({
                        template_id: template.template_id,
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
                    console.error('Failed to create field:', fieldError);
                    return errorResponse(`Failed to create field: ${fieldError.message}`, 400);
                }

                // Insert Validation Rules if provided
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
                        console.error('Failed to create field validation:', valError);
                        return errorResponse(`Failed to create validation rule: ${valError.message}`, 400);
                    }
                }
            }
        }

        return successResponse(template, 'Compliance log template created successfully', 201);
    } catch (err) {
        console.error('Create compliance template error:', err);
        return errorResponse('Internal server error', 500);
    }
}
