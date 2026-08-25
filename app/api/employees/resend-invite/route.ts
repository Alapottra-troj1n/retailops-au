import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { getSiteUrl } from '@/lib/utils/url';
import { findAuthUserByEmail } from '@/lib/supabase/find-auth-user';

/**
 * POST /api/employees/resend-invite
 * 
 * Resend the invitation email for a pending (invited) employee.
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "employee_id": "EMP-XXXXX"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('employees', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['employee_id']);
        if (validationError) return errorResponse(validationError, 400);

        const { employee_id } = body;

        const supabase = await createClient();

        // 1. Find the employee
        const { data: employee, error } = await supabase
            .from('Employee')
            .select('employee_id, email, status, first_name, last_name')
            .eq('employee_id', employee_id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !employee) return errorResponse('Employee not found', 404);
        if (employee.status !== 'invited') {
            return errorResponse('Can only resend invites for employees with "invited" status', 400);
        }

        let inviteSent = false;
        let actionLink: string | null = null;

        const adminClient = createAdminClient();
        const redirectUrl = `${getSiteUrl(request)}/onboarding`;

        // 2. Decide what to send based on the account's actual state, instead of
        //    firing inviteUserByEmail first and reacting to a 422. An account
        //    that has already accepted cannot be invited again, and re-inviting
        //    is only correct for someone whose invite is still pending.
        let existingAuthUser;
        try {
            existingAuthUser = await findAuthUserByEmail(adminClient, employee.email);
        } catch (lookupErr: any) {
            return errorResponse(`Could not look up the invitee: ${lookupErr.message}`, 500);
        }

        const hasAcceptedAccount = Boolean(existingAuthUser?.email_confirmed_at);

        if (!hasAcceptedAccount) {
            // No account yet, or an invite still pending. Re-issuing the invite
            // is the intent of "resend" — it does void any earlier link.
            const { error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(employee.email, {
                data: {
                    first_name: employee.first_name,
                    last_name: employee.last_name,
                    business_id: authUser.business_id,
                },
                redirectTo: redirectUrl,
            });

            if (inviteError) {
                return errorResponse(`Failed to resend invitation: ${inviteError.message}`, 500);
            }
            inviteSent = true;
        } else {
            // Already has a usable account — send a sign-in link instead.
            // Uses the admin client: the cookie-bound server client ran the OTP
            // against the acting owner's own session.
            const { error: otpError } = await adminClient.auth.signInWithOtp({
                email: employee.email,
                options: { emailRedirectTo: redirectUrl, shouldCreateUser: false },
            });

            if (otpError) {
                console.error(`[resend-invite] signInWithOtp failed for ${employee.email}:`, otpError.message);
                // Fallback: hand the owner a link they can share manually.
                const { data: linkData, error: linkError } = await adminClient.auth.admin.generateLink({
                    type: 'magiclink',
                    email: employee.email,
                    options: { redirectTo: redirectUrl },
                });

                if (linkError) {
                    return errorResponse(`Failed to generate fallback invitation link: ${linkError.message}`, 500);
                }

                if (linkData?.properties?.action_link) {
                    actionLink = linkData.properties.action_link;
                } else {
                    return errorResponse(`Failed to generate action link.`, 500);
                }
            } else {
                inviteSent = true;
            }
        }

        return successResponse({
            invite_link: actionLink,
            email: employee.email,
        }, inviteSent ? `Invitation resent to ${employee.email}` : `Email failed to send, but invite link is ready.`);
    } catch (error: any) {
        console.error('Resend invite error:', error);
        return errorResponse(error.message || 'Internal server error', 500);
    }
}
