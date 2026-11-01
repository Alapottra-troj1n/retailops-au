import { describe, it, expect } from 'vitest';
import {
    assignmentStatus,
    awaitingSignoff,
    checklistLines,
    guessSource,
    isForRole,
    isValidDate,
    toEmbedUrl,
    validateAssignInput,
    validateItemInput,
    validatePackInput,
} from '@/lib/training-rules';

const TODAY = '2026-10-31';

describe('validateItemInput', () => {
    const video = { title: 'How to Print Shelf Tickets', content_type: 'video', source: 'youtube', url: 'https://youtu.be/abcdefghijk' };

    it('accepts a minimal video item', () => {
        const r = validateItemInput(video);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value).toMatchObject({ title: 'How to Print Shelf Tickets', is_active: true, requires_signoff: false, roles: [] });
    });

    it('requires a title and a known content type', () => {
        expect(validateItemInput({ ...video, title: '  ' })).toEqual({ ok: false, error: 'Add a title.' });
        expect(validateItemInput({ ...video, content_type: 'scorm' }).ok).toBe(false);
    });

    it('requires an https link for hosted content', () => {
        expect(validateItemInput({ ...video, url: '' }).ok).toBe(false);
        expect(validateItemInput({ ...video, url: 'http://youtu.be/abcdefghijk' }).ok).toBe(false);
        expect(validateItemInput({ ...video, url: 'javascript:alert(1)' }).ok).toBe(false);
    });

    it('needs no link for an in-app checklist, but needs lines', () => {
        expect(validateItemInput({ title: 'Close', content_type: 'checklist', steps: '' }).ok).toBe(false);
        expect(validateItemInput({ title: 'Close', content_type: 'checklist', steps: '- Cash up\n- Lock up' }).ok).toBe(true);
    });

    it('keeps only built-in roles it knows', () => {
        const r = validateItemInput({ ...video, roles: ['employee', 'owner', 'employee', 'nope'] });
        expect(r.ok && r.value.roles).toEqual(['employee']);
    });

    it('bounds the estimated time', () => {
        expect(validateItemInput({ ...video, estimated_minutes: 0 }).ok).toBe(false);
        expect(validateItemInput({ ...video, estimated_minutes: 3 }).ok).toBe(true);
        expect(validateItemInput({ ...video, estimated_minutes: 2.5 }).ok).toBe(false);
    });
});

describe('validatePackInput', () => {
    it('needs a name and at least one item', () => {
        expect(validatePackInput({ name: 'New Cashier Onboarding', item_ids: [] }).ok).toBe(false);
        expect(validatePackInput({ name: '', item_ids: ['a'] }).ok).toBe(false);
        const r = validatePackInput({ name: 'New Cashier Onboarding', item_ids: ['a', 'b', 'a'] });
        expect(r.ok && r.value.item_ids).toEqual(['a', 'b']);
    });
});

describe('validateAssignInput', () => {
    const base = { item_ids: ['i1'], audience: { type: 'people', employee_ids: ['e1'] } };

    it('accepts items to people', () => {
        expect(validateAssignInput(base, TODAY).ok).toBe(true);
    });

    it('wants items or a pack, not both or neither', () => {
        expect(validateAssignInput({ ...base, item_ids: [] }, TODAY).ok).toBe(false);
        expect(validateAssignInput({ ...base, pack_id: 'p1' }, TODAY).ok).toBe(false);
        expect(validateAssignInput({ ...base, item_ids: [], pack_id: 'p1' }, TODAY).ok).toBe(true);
    });

    it('rejects an empty audience and a past due date', () => {
        expect(validateAssignInput({ ...base, audience: { type: 'roles', roles: [], custom_role_ids: [] } }, TODAY).ok).toBe(false);
        expect(validateAssignInput({ ...base, due_date: '2026-10-30' }, TODAY).ok).toBe(false);
        expect(validateAssignInput({ ...base, due_date: '2026-10-31' }, TODAY).ok).toBe(true);
        expect(validateAssignInput({ ...base, due_date: '2026-02-30' }, TODAY).ok).toBe(false);
    });
});

describe('toEmbedUrl', () => {
    it('turns YouTube links into embeds', () => {
        const embed = 'https://www.youtube-nocookie.com/embed/abcdefghijk';
        expect(toEmbedUrl('https://www.youtube.com/watch?v=abcdefghijk')).toBe(embed);
        expect(toEmbedUrl('https://youtu.be/abcdefghijk?t=10')).toBe(embed);
        expect(toEmbedUrl('https://youtube.com/shorts/abcdefghijk')).toBe(embed);
    });

    it('turns Google Drive and Docs links into previews', () => {
        expect(toEmbedUrl('https://drive.google.com/file/d/FILE_123/view?usp=sharing')).toBe('https://drive.google.com/file/d/FILE_123/preview');
        expect(toEmbedUrl('https://docs.google.com/document/d/DOC_9/edit')).toBe('https://docs.google.com/document/d/DOC_9/preview');
    });

    it('returns null when the host is not embeddable or the link is unsafe', () => {
        expect(toEmbedUrl('https://supplier.example.com/manual')).toBeNull();
        expect(toEmbedUrl('http://youtu.be/abcdefghijk')).toBeNull();
        expect(toEmbedUrl(null)).toBeNull();
    });
});

describe('guessSource', () => {
    it('recognises the common hosts', () => {
        expect(guessSource('https://youtu.be/x')).toBe('youtube');
        expect(guessSource('https://docs.google.com/document/d/x')).toBe('google_drive');
        expect(guessSource('https://metcash.com.au')).toBe('other');
        expect(guessSource('not a url')).toBeNull();
    });
});

describe('checklistLines', () => {
    it('drops bullets, numbers and blank lines', () => {
        expect(checklistLines('- Cash up\n\n2. Lock up\n* Final fridge check\n   ')).toEqual(['Cash up', 'Lock up', 'Final fridge check']);
    });
});

describe('isForRole', () => {
    const cashier = { employee_id: 'e1', role: 'employee', custom_role_ids: ['cashier'] };

    it('treats no roles as everyone', () => {
        expect(isForRole({ roles: [], custom_role_ids: [] }, cashier)).toBe(true);
    });

    it('matches a built-in or a custom role', () => {
        expect(isForRole({ roles: ['employee'], custom_role_ids: [] }, cashier)).toBe(true);
        expect(isForRole({ roles: [], custom_role_ids: ['cashier'] }, cashier)).toBe(true);
        expect(isForRole({ roles: ['manager'], custom_role_ids: ['picker'] }, cashier)).toBe(false);
    });
});

describe('assignmentStatus', () => {
    it('is overdue only when past due and not completed', () => {
        expect(assignmentStatus({ status: 'not_started', due_date: '2026-10-30' }, TODAY)).toBe('overdue');
        expect(assignmentStatus({ status: 'not_started', due_date: TODAY }, TODAY)).toBe('not_started');
        expect(assignmentStatus({ status: 'not_started', due_date: null }, TODAY)).toBe('not_started');
        expect(assignmentStatus({ status: 'completed', due_date: '2026-01-01' }, TODAY)).toBe('completed');
    });
});

describe('awaitingSignoff', () => {
    it('only for completed items that need sign-off and have none', () => {
        expect(awaitingSignoff({ status: 'completed', signed_off_at: null }, { requires_signoff: true })).toBe(true);
        expect(awaitingSignoff({ status: 'completed', signed_off_at: '2026-10-31T00:00:00Z' }, { requires_signoff: true })).toBe(false);
        expect(awaitingSignoff({ status: 'not_started', signed_off_at: null }, { requires_signoff: true })).toBe(false);
        expect(awaitingSignoff({ status: 'completed', signed_off_at: null }, { requires_signoff: false })).toBe(false);
    });
});

describe('isValidDate', () => {
    it('accepts real calendar dates only', () => {
        expect(isValidDate('2026-10-31')).toBe(true);
        expect(isValidDate('2026-02-29')).toBe(false);
        expect(isValidDate('31/10/2026')).toBe(false);
    });
});
