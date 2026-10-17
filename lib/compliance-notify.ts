import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification } from '@/lib/notifications';

/**
 * Notify every owner of the business that a compliance log was submitted.
 *
 * Owners only, by request: managers already live in the approvals queue for
 * logs that need sign-off. The submitter is left out when they are an owner
 * themselves. Recipients can still switch the type off in their notification
 * preferences (createNotification honours that).
 *
 * Shared by the form submission route and the manual-entry route, so a log
 * typed in by hand is announced exactly like one filled in on shift. `manual`
 * says so in the message: an owner reads a manual entry differently.
 */
export async function notifyOwnersOfSubmission(args: {
    supabase: any;
    businessId: string;
    actorUserId: string;
    actorName: string;
    templateId: string;
    submissionId: string;
    readings: number;
    outOfRange: number;
    /** Required fields left blank. Counted apart so a blank photo is not called a reading out of range. */
    missing?: number;
    correctiveAction: boolean;
    manual?: { recordedForName: string } | null;
}): Promise<void> {
    const admin = createAdminClient();

    const [{ data: owners }, { data: template }] = await Promise.all([
        admin.from('User').select('user_id').eq('business_id', args.businessId).eq('role', 'owner'),
        admin.from('ComplianceLogTemplate').select('name').eq('template_id', args.templateId).maybeSingle(),
    ]);

    const recipients = (owners ?? [])
        .map((o: { user_id: string }) => o.user_id)
        .filter((id: string) => id !== args.actorUserId);

    if (recipients.length === 0) return;

    const logName = template?.name || 'a compliance log';
    const readingWord = args.readings === 1 ? 'reading' : 'readings';

    const missing = args.missing ?? 0;
    const blankNote = missing > 0 ? ` ${missing} required ${missing === 1 ? 'field' : 'fields'} left blank.` : '';

    const detail = args.outOfRange > 0
        ? `${args.outOfRange} of ${args.readings} ${readingWord} out of range${args.correctiveAction ? ', corrective action recorded' : ', no corrective action recorded'}.${blankNote}`
        : missing > 0
            ? blankNote.trim()
            : `${args.readings} ${readingWord}, all within range.`;

    const what = args.manual
        ? `${args.actorName} manually added ${logName} for ${args.manual.recordedForName}.`
        : `${args.actorName} submitted ${logName}.`;

    await createNotification({
        business_id: args.businessId,
        user_ids: recipients,
        actor_id: args.actorUserId,
        type: 'COMPLIANCE_SUBMITTED',
        title: args.outOfRange > 0 || missing > 0 ? `Compliance log needs a look: ${logName}` : `Compliance log ${args.manual ? 'added manually' : 'submitted'}: ${logName}`,
        message: `${what} ${detail}`,
        entity_id: args.submissionId,
        entity_type: 'compliance_submission',
        link_url: '/owner/compliance?tab=reports',
        supabaseClient: args.supabase,
    });
}
