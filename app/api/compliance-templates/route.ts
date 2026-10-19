import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createAdminClient } from '@/lib/supabase/admin';
import { syncComplianceFields } from '@/lib/compliance-engine';
import { templateSetupProblem } from '@/lib/compliance-validation';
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

        const { data: templates, error } = await query;

        if (error) return errorResponse(error.message, 400);

        if (templates && Array.isArray(templates)) {
            templates.forEach((t: any) => {
                if (Array.isArray(t.fields)) {
                    t.fields.sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
                }
            });
        }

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

        // Refused before anything is written: a template that demands a photo
        // and has nowhere to take one could never be submitted.
        const setupProblem = templateSetupProblem(photo_required, fields);
        if (setupProblem) return errorResponse(setupProblem, 400);

        const supabase = createAdminClient();

        // 1. Insert Template
        const { data: template, error: tempError } = await supabase
            .from('ComplianceLogTemplate')
            .insert({
                business_id: authUser.business_id,
                name,
                description: description || null,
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

        // 2. Insert Fields and Validations if provided.
        //
        // syncComplianceFields resolves a conditional rule's target through the
        // ids it writes. Inserting the builder's own row id verbatim, as this
        // did, violated ComplianceFieldValidation's foreign key and failed the
        // save with the template row already committed — a half-built template
        // with no fields.
        if (fields && Array.isArray(fields) && fields.length > 0) {
            try {
                await syncComplianceFields(supabase, template.template_id, fields);
            } catch (fieldErr: any) {
                console.error('Failed to create compliance fields:', fieldErr);
                // Nothing has been recorded against a template created seconds
                // ago, so clear it out rather than leaving a broken shell.
                await supabase.from('ComplianceLogTemplate').delete().eq('template_id', template.template_id);
                return errorResponse(`Failed to create field: ${fieldErr?.message ?? 'unknown error'}`, 400);
            }
        }

        // Version 1 of the audit trail. Without this the history began at the
        // first EDIT, so the state a template was originally published in — the
        // one the earliest submissions were made against — was never recorded.
        const { data: createdFields } = await supabase
            .from('ComplianceField')
            .select('field_id, label, field_type, is_required, sort_order, options_json, grid_columns_json')
            .eq('template_id', template.template_id)
            .order('sort_order', { ascending: true });

        await supabase
            .from('AuditHistory')
            .insert({
                template_id: template.template_id,
                version: 1,
                changed_by: authUser.user_id,
                changes_json: { requested: body, fields_after: createdFields ?? [] }
            });

        return successResponse(template, 'Compliance log template created successfully', 201);
    } catch (err) {
        console.error('Create compliance template error:', err);
        return errorResponse('Internal server error', 500);
    }
}
