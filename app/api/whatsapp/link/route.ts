import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { logAudit } from '@/lib/audit';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { consumeRateLimit } from '@/lib/rate-limit';
import { botDisplayNumber, isWhatsAppConfigured, maskPhone } from '@/lib/whatsapp/cloud-api';
import { assistantAllowed, normaliseWhatsAppSettings, WHATSAPP_SETTINGS_COLUMNS } from '@/lib/whatsapp/access';
import { generateLinkCode, hashLinkCode, LINK_CODE_TTL_MINUTES, linkMessageFor, waMeLink } from '@/lib/whatsapp/linking';

const NEEDS_MIGRATION = 'The WhatsApp assistant needs a database update (migration 053) first.';

/** Codes are cheap to make but each one is a guessable target; keep them few. */
const CODE_RULE = { limit: 10, windowMs: 60 * 60_000 };

async function loadSettings(businessId: string) {
    const { data, error } = await createAdminClient()
        .from('Business')
        .select(WHATSAPP_SETTINGS_COLUMNS)
        .eq('business_id', businessId)
        .maybeSingle();
    return normaliseWhatsAppSettings(error ? null : (data as any));
}

/**
 * GET /api/whatsapp/link
 *
 * The caller's own link status, and whether they may use the assistant.
 * Access: any signed-in person. Never impersonation-sensitive data: the
 * number is masked.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const admin = createAdminClient();
        const [settings, linkRes, botNumber] = await Promise.all([
            loadSettings(authUser.business_id),
            admin
                .from('WhatsAppLink')
                .select('phone, linked_at, last_message_at')
                .eq('user_id', authUser.user_id)
                .maybeSingle(),
            botDisplayNumber(),
        ]);
        if (linkRes.error && /WhatsAppLink/.test(linkRes.error.message || '')) {
            return successResponse({ configured: false, migrated: false });
        }

        const allowed = assistantAllowed(authUser, settings);
        return successResponse({
            configured: isWhatsAppConfigured(),
            migrated: true,
            allowed: allowed.allowed,
            reason: allowed.allowed ? null : allowed.reason,
            bot_number: botNumber,
            linked: !!linkRes.data,
            phone: linkRes.data ? maskPhone(linkRes.data.phone) : null,
            linked_at: linkRes.data?.linked_at ?? null,
            last_message_at: linkRes.data?.last_message_at ?? null,
        });
    } catch (err) {
        console.error('WhatsApp link status error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/whatsapp/link
 *
 * A fresh one-time code. The person sends "LINK <code>" to the bot from the
 * WhatsApp number they want linked; the webhook does the rest.
 * Access: any signed-in person the owner's switches allow.
 */
export async function POST() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!isWhatsAppConfigured()) return errorResponse('WhatsApp is not set up for this app yet.', 400);

        const settings = await loadSettings(authUser.business_id);
        const allowed = assistantAllowed(authUser, settings);
        if (!allowed.allowed) return errorResponse(allowed.reason, 403);

        const limited = await consumeRateLimit('wa-code', authUser.user_id, CODE_RULE.limit, CODE_RULE.windowMs);
        if (!limited.allowed) return errorResponse('Too many codes requested. Please try again later.', 429);

        const admin = createAdminClient();
        // One live code per person: a new request retires the old one.
        const { error: clearErr } = await admin
            .from('WhatsAppLinkCode')
            .delete()
            .eq('user_id', authUser.user_id)
            .is('used_at', null);
        if (clearErr) {
            return errorResponse(/WhatsAppLinkCode/.test(clearErr.message || '') ? NEEDS_MIGRATION : 'Could not create a code.', 400);
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MINUTES * 60_000).toISOString();

        // Avoid handing out a code another person's live code already hashes to.
        let code = generateLinkCode();
        for (let i = 0; i < 5; i++) {
            const { data: clash } = await admin
                .from('WhatsAppLinkCode')
                .select('code_id')
                .eq('code_hash', hashLinkCode(code))
                .is('used_at', null)
                .gt('expires_at', now.toISOString())
                .limit(1);
            if (!clash || clash.length === 0) break;
            code = generateLinkCode();
        }

        const { error } = await admin.from('WhatsAppLinkCode').insert({
            business_id: authUser.business_id,
            user_id: authUser.user_id,
            employee_id: authUser.employee_id ?? null,
            code_hash: hashLinkCode(code),
            expires_at: expiresAt,
        });
        if (error) {
            console.error('WhatsApp link code insert error:', error.message);
            return errorResponse('Could not create a code.', 500);
        }

        const botNumber = await botDisplayNumber();
        return successResponse({
            code,
            message: linkMessageFor(code),
            expires_at: expiresAt,
            bot_number: botNumber,
            wa_link: waMeLink(botNumber, code),
        });
    } catch (err) {
        console.error('WhatsApp link code error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/whatsapp/link
 *
 * Disconnect the caller's own number. Access: any signed-in person.
 */
export async function DELETE() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const admin = createAdminClient();
        const { data, error } = await admin
            .from('WhatsAppLink')
            .delete()
            .eq('user_id', authUser.user_id)
            .select('link_id');
        if (error) return errorResponse('Could not disconnect.', 500);

        for (const row of data ?? []) {
            await logAudit({
                businessId: authUser.business_id,
                tableName: 'WhatsAppLink',
                recordId: row.link_id,
                action: 'DELETE',
                changedBy: authUser.user_id,
                reason: 'WhatsApp number disconnected in the app',
            });
        }
        return successResponse({ linked: false }, 'WhatsApp disconnected');
    } catch (err) {
        console.error('WhatsApp unlink error:', err);
        return errorResponse('Internal server error', 500);
    }
}
