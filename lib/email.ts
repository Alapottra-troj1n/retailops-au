/**
 * Email Service Utility (Resend)
 *
 * Requires RESEND_API_KEY. Set RESEND_FROM to a sender on a domain you have
 * verified in Resend — the previous default, `onboarding@resend.dev`, is
 * Resend's shared sandbox address and only delivers to the Resend account
 * owner's own inbox, so every employee-facing email silently failed.
 */

const DEFAULT_FROM = "AU Payroll <onboarding@resend.dev>";

type SendEmailResult =
    | { success: true; data?: unknown }
    | { success: false; error: string; skipped?: boolean };

export async function sendEmail({ to, subject, html, text }: { to: string; subject: string; html: string; text: string }): Promise<SendEmailResult> {
    const apiKey = process.env.RESEND_API_KEY;

    if (!apiKey) {
        // Report this as a failure. Returning success here made a missing key
        // indistinguishable from a delivered email for every caller.
        console.warn(`[email] RESEND_API_KEY not set — email to ${to} ("${subject}") was not sent.`);
        return { success: false, error: "RESEND_API_KEY is not configured", skipped: true };
    }

    const from = process.env.RESEND_FROM || DEFAULT_FROM;
    if (from === DEFAULT_FROM) {
        console.warn(
            "[email] Sending from Resend's sandbox address; only the Resend account owner will receive it. " +
            "Set RESEND_FROM to an address on a verified domain."
        );
    }

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                from,
                to: [to],
                subject,
                html,
                text,
            }),
        });

        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "Failed to send email");

        return { success: true, data: result };
    } catch (error: any) {
        console.error("Email send error:", error);
        return { success: false, error: error.message };
    }
}
