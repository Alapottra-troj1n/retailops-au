import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { logAudit } from '@/lib/audit';
import { consumeRateLimit } from '@/lib/rate-limit';
import { businessToday } from '@/lib/business-time';
import { resolveTimezone } from '@/lib/timezone-utils';
import { markReadWithTyping, sendText, type InboundMessage } from './cloud-api';
import { assistantAllowed, normaliseWhatsAppSettings, WHATSAPP_SETTINGS_COLUMNS } from './access';
import { loadActor } from './actor';
import { hashLinkCode, parseBotCommand, parseLinkCommand } from './linking';
import { runAssistant, type HistoryTurn } from './assistant';

/**
 * One inbound WhatsApp message, start to finish.
 *
 *   dedupe → LINK / UNLINK / HELP → who is this → may they → rate limit →
 *   assistant → reply → log
 *
 * Runs after the webhook has already answered Meta (see the route), so it
 * must never throw: every failure ends in a logged row and, where it helps
 * the person, a short reply.
 */

/** Per person: generous for real use, a ceiling on a stuck loop's cost. */
const CHAT_RULE = { limit: 40, windowMs: 60 * 60_000 };
/** Per business: bounds the AI bill if many people chat at once. */
const BUSINESS_RULE = { limit: 400, windowMs: 60 * 60_000 };
/** Six digits must not be walkable: five link attempts per number per hour. */
const LINK_RULE = { limit: 5, windowMs: 60 * 60_000 };
/** An unknown number gets the "how to link" reply at most this often. */
const UNKNOWN_RULE = { limit: 2, windowMs: 60 * 60_000 };

/** How far back the assistant remembers the conversation. */
const HISTORY_WINDOW_MS = 6 * 60 * 60_000;
const HISTORY_TURNS = 10;

const NOT_LINKED_REPLY =
    "Hi! This number isn't connected to an account yet.\n\n" +
    'To connect: open the app → *Profile* → *Security* → *WhatsApp assistant* → *Connect*, then send the code it shows here.';

const HELP_REPLY =
    'I can look things up for you, for example:\n' +
    '- "When am I working this week?"\n' +
    '- "Who\'s on with me Saturday?"\n' +
    '- "How much leave do I have?"\n' +
    '- "What tasks are left on my shift?"\n\n' +
    'Changes (swaps, leave requests, approvals) are done in the app for now.\n' +
    'Send *UNLINK* to disconnect this number.';

interface LogRow {
    business_id?: string | null;
    user_id?: string | null;
    phone: string;
    direction: 'in' | 'out';
    wa_message_id?: string | null;
    message_type?: string;
    body?: string | null;
    tool_calls?: unknown;
    model?: string | null;
    usage?: unknown;
    error?: string | null;
}

async function logMessage(admin: SupabaseClient, row: LogRow): Promise<{ duplicate: boolean }> {
    const { error } = await admin.from('WhatsAppMessage').insert({
        business_id: row.business_id ?? null,
        user_id: row.user_id ?? null,
        phone: row.phone,
        direction: row.direction,
        wa_message_id: row.wa_message_id ?? null,
        message_type: row.message_type ?? 'text',
        body: row.body ?? null,
        tool_calls: row.tool_calls ?? null,
        model: row.model ?? null,
        usage: row.usage ?? null,
        error: row.error ?? null,
    });
    if (error?.code === '23505') return { duplicate: true };
    if (error) console.error('[whatsapp] log write failed:', error.message);
    return { duplicate: false };
}

async function reply(
    admin: SupabaseClient,
    to: string,
    body: string,
    meta: Omit<LogRow, 'phone' | 'direction' | 'body'> = {}
): Promise<void> {
    const sent = await sendText(to, body);
    await logMessage(admin, {
        ...meta,
        phone: to,
        direction: 'out',
        wa_message_id: sent.messageId ?? null,
        body,
        error: sent.ok ? meta.error ?? null : `send failed: ${sent.error}`,
    });
}

/** "LINK 123456": prove the number, attach it to the account that made the code. */
async function handleLink(admin: SupabaseClient, msg: InboundMessage, code: string): Promise<void> {
    const limited = await consumeRateLimit('wa-link', msg.from, LINK_RULE.limit, LINK_RULE.windowMs);
    if (!limited.allowed) {
        await reply(admin, msg.from, 'Too many link attempts. Please wait an hour and try again.');
        return;
    }

    const now = new Date().toISOString();
    const { data: codes, error } = await admin
        .from('WhatsAppLinkCode')
        .select('code_id, business_id, user_id, employee_id')
        .eq('code_hash', hashLinkCode(code))
        .is('used_at', null)
        .gt('expires_at', now)
        .limit(2);

    if (error) {
        console.error('[whatsapp] link lookup failed:', error.message);
        await reply(admin, msg.from, "Sorry, I couldn't check that code right now. Please try again shortly.");
        return;
    }
    // Two live codes with one hash is a one-in-a-million collision; refusing
    // is safer than guessing which account meant it.
    if (!codes || codes.length !== 1) {
        await reply(admin, msg.from, "That code isn't valid or has expired. Get a new one in the app: *Profile* → *Security* → *WhatsApp assistant*.");
        return;
    }
    const linkCode = codes[0];

    // Spend the code first, conditionally, so two racing messages cannot both use it.
    const { data: spent } = await admin
        .from('WhatsAppLinkCode')
        .update({ used_at: now })
        .eq('code_id', linkCode.code_id)
        .is('used_at', null)
        .select('code_id');
    if (!spent || spent.length === 0) {
        await reply(admin, msg.from, 'That code has already been used. Get a new one in the app.');
        return;
    }

    // One number is one person: free this number and this person first.
    await admin.from('WhatsAppLink').delete().or(`phone.eq.${msg.from},user_id.eq.${linkCode.user_id}`);
    const { data: link, error: linkErr } = await admin
        .from('WhatsAppLink')
        .insert({
            business_id: linkCode.business_id,
            user_id: linkCode.user_id,
            employee_id: linkCode.employee_id,
            phone: msg.from,
        })
        .select('link_id')
        .single();

    if (linkErr || !link) {
        console.error('[whatsapp] link insert failed:', linkErr?.message);
        await reply(admin, msg.from, "Sorry, I couldn't connect this number. Please try again with a new code.");
        return;
    }

    await logAudit({
        businessId: linkCode.business_id,
        tableName: 'WhatsAppLink',
        recordId: link.link_id,
        action: 'INSERT',
        changedBy: linkCode.user_id,
        afterValue: { phone_last3: msg.from.slice(-3) },
        reason: 'WhatsApp number linked',
    });

    const actor = await loadActor(admin, linkCode);
    const name = actor?.first_name ? ` ${actor.first_name}` : '';
    await reply(admin, msg.from, `You're connected${name}! ✅\n\n${HELP_REPLY}`, {
        business_id: linkCode.business_id,
        user_id: linkCode.user_id,
    });
}

async function handleUnlink(
    admin: SupabaseClient,
    msg: InboundMessage,
    link: { link_id: string; business_id: string; user_id: string }
): Promise<void> {
    await admin.from('WhatsAppLink').delete().eq('link_id', link.link_id);
    await logAudit({
        businessId: link.business_id,
        tableName: 'WhatsAppLink',
        recordId: link.link_id,
        action: 'DELETE',
        changedBy: link.user_id,
        reason: 'WhatsApp number unlinked from WhatsApp',
    });
    await reply(admin, msg.from, 'This number is disconnected. You can connect again any time from the app.', {
        business_id: link.business_id,
    });
}

async function loadHistory(admin: SupabaseClient, phone: string, beforeId: string): Promise<HistoryTurn[]> {
    const since = new Date(Date.now() - HISTORY_WINDOW_MS).toISOString();
    const { data } = await admin
        .from('WhatsAppMessage')
        .select('direction, body, wa_message_id')
        .eq('phone', phone)
        .gte('created_at', since)
        .not('body', 'is', null)
        .order('created_at', { ascending: false })
        .limit(HISTORY_TURNS + 1);
    return (data ?? [])
        .filter((m: any) => m.wa_message_id !== beforeId)
        .slice(0, HISTORY_TURNS)
        .reverse()
        .map((m: any) => ({ role: m.direction === 'in' ? 'user' : 'assistant', content: m.body }));
}

export async function handleInboundMessage(msg: InboundMessage): Promise<void> {
    const admin = createAdminClient();
    try {
        const { data: link } = await admin
            .from('WhatsAppLink')
            .select('link_id, business_id, user_id, employee_id')
            .eq('phone', msg.from)
            .maybeSingle();

        const { duplicate } = await logMessage(admin, {
            business_id: link?.business_id ?? null,
            user_id: link?.user_id ?? null,
            phone: msg.from,
            direction: 'in',
            wa_message_id: msg.id,
            message_type: msg.type,
            body: msg.text,
        });
        // Meta redelivers when it does not see a fast 200; answer once.
        if (duplicate) return;

        const linkCode = parseLinkCommand(msg.text);
        if (linkCode) return await handleLink(admin, msg, linkCode);

        if (!link) {
            const limited = await consumeRateLimit('wa-unknown', msg.from, UNKNOWN_RULE.limit, UNKNOWN_RULE.windowMs);
            if (limited.allowed) await reply(admin, msg.from, NOT_LINKED_REPLY);
            return;
        }

        const command = parseBotCommand(msg.text);
        if (command === 'unlink') return await handleUnlink(admin, msg, link);

        const actor = await loadActor(admin, link);
        if (!actor) {
            // Deactivated or removed: the link is dead weight and must not answer.
            await admin.from('WhatsAppLink').delete().eq('link_id', link.link_id);
            await reply(admin, msg.from, 'This number is no longer connected to an active account.');
            return;
        }

        const { data: business } = await admin
            .from('Business')
            .select(`business_name, timezone, ${WHATSAPP_SETTINGS_COLUMNS}`)
            .eq('business_id', actor.business_id)
            .maybeSingle();
        const settings = normaliseWhatsAppSettings(business as any);
        const allowed = assistantAllowed(actor, settings);
        if (!allowed.allowed) {
            await reply(admin, msg.from, allowed.reason, { business_id: actor.business_id, user_id: actor.user_id });
            return;
        }

        if (command === 'help') {
            await reply(admin, msg.from, HELP_REPLY, { business_id: actor.business_id, user_id: actor.user_id });
            return;
        }

        if (!msg.text || !msg.text.trim()) {
            await reply(admin, msg.from, 'I can only read text messages for now. Please type your question.', {
                business_id: actor.business_id,
                user_id: actor.user_id,
            });
            return;
        }

        const [perUser, perBusiness] = await Promise.all([
            consumeRateLimit('wa-chat', actor.user_id, CHAT_RULE.limit, CHAT_RULE.windowMs),
            consumeRateLimit('wa-chat-business', actor.business_id, BUSINESS_RULE.limit, BUSINESS_RULE.windowMs),
        ]);
        if (!perUser.allowed || !perBusiness.allowed) {
            await reply(admin, msg.from, "You've sent a lot of messages this hour. Please try again a bit later.", {
                business_id: actor.business_id,
                user_id: actor.user_id,
            });
            return;
        }

        await markReadWithTyping(msg.id);
        await admin.from('WhatsAppLink').update({ last_message_at: new Date().toISOString() }).eq('link_id', link.link_id);

        const timezone = resolveTimezone((business as any)?.timezone);
        const history = await loadHistory(admin, msg.from, msg.id);
        const result = await runAssistant({
            actor,
            businessName: (business as any)?.business_name || 'your business',
            ctx: { admin, actor, timezone, today: businessToday(timezone) },
            history,
            message: msg.text.slice(0, 2000),
        });

        await reply(admin, msg.from, result.reply, {
            business_id: actor.business_id,
            user_id: actor.user_id,
            tool_calls: result.toolCalls.length ? result.toolCalls : null,
            model: result.model,
            usage: result.usage,
            error: result.error ?? null,
        });
    } catch (err: any) {
        console.error('[whatsapp] handling failed:', err?.message ?? err);
        await logMessage(admin, {
            phone: msg.from,
            direction: 'out',
            error: `handler: ${err?.message ?? String(err)}`,
        }).catch(() => undefined);
    }
}
