import { NextRequest, NextResponse, after } from 'next/server';
import { parseInbound, verifySignature, verifySubscription } from '@/lib/whatsapp/cloud-api';
import { handleInboundMessage } from '@/lib/whatsapp/handle-message';

/**
 * Meta WhatsApp Cloud API webhook.
 *
 * GET  — the one-time subscription handshake from the Meta dashboard
 *        (Configuration → Webhook → Verify and save).
 * POST — every inbound message and delivery status.
 *
 * Public by necessity: Meta calls it with no session. Authenticity comes from
 * the X-Hub-Signature-256 HMAC over the raw body, checked before anything is
 * parsed. The reply is produced AFTER the 200 is sent (next/server `after`):
 * Meta retries anything it does not see acknowledged within a few seconds,
 * and an AI answer takes longer than that. Retries are deduped on the message
 * id (WhatsAppMessage.wa_message_id).
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Room for the assistant's tool rounds after the response has gone. */
export const maxDuration = 60;

export async function GET(request: NextRequest) {
    const challenge = verifySubscription(request.nextUrl.searchParams, process.env.WHATSAPP_VERIFY_TOKEN);
    if (challenge === null) return new NextResponse('Forbidden', { status: 403 });
    return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } });
}

export async function POST(request: NextRequest) {
    const raw = await request.text();

    if (!verifySignature(raw, request.headers.get('x-hub-signature-256'), process.env.WHATSAPP_APP_SECRET)) {
        console.warn('[whatsapp] webhook signature rejected');
        return new NextResponse('Invalid signature', { status: 401 });
    }

    let payload: unknown;
    try {
        payload = JSON.parse(raw);
    } catch {
        return new NextResponse('Bad request', { status: 400 });
    }

    const messages = parseInbound(payload, process.env.WHATSAPP_PHONE_NUMBER_ID);
    if (messages.length > 0) {
        after(async () => {
            // In order: two quick messages from one person should be answered
            // in the order they were sent.
            for (const msg of messages) await handleInboundMessage(msg);
        });
    }

    return NextResponse.json({ received: true });
}
