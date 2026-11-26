import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn(async () => ({ success: true })) }));

import { checklistBlockedMessage, notifyChecklistStatus, pendingTaskList } from '@/lib/checklist-engine';
import { createNotification } from '@/lib/notifications';

/*
 * A blocked clock-out names the tasks still to do (2026-11-26). On 24 Nov the
 * kiosk said only "1 pending task" and the person left with it undone.
 */
describe('blocked clock-out names the tasks', () => {
    it('lists one, two, or three and more', () => {
        expect(pendingTaskList(['Remove Expired Special Tickets'])).toBe('Remove Expired Special Tickets');
        expect(pendingTaskList(['A', 'B'])).toBe('A and B');
        expect(pendingTaskList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 more');
        expect(pendingTaskList(['', '  '])).toBe('');
    });

    it('keeps the "Incomplete Checklist" prefix the kiosk looks for', () => {
        const msg = checklistBlockedMessage(['Remove Expired Special Tickets'], 1);
        expect(msg.startsWith('Incomplete Checklist')).toBe(true);
        expect(msg).toContain('Still to do: Remove Expired Special Tickets.');
        expect(checklistBlockedMessage([], 2)).toContain('2 required tasks');
    });

    it('names the tasks in the CLOCK_OUT_BLOCKED notification', async () => {
        await notifyChecklistStatus('u1', 'b1', 'CLOCK_OUT_BLOCKED', 'Afternoon', 1, 's1', ['Remove Expired Special Tickets']);
        const sent = vi.mocked(createNotification).mock.calls.at(-1)?.[0] as { message: string };
        expect(sent.message).toBe('Clock-out blocked. Still to do: Remove Expired Special Tickets. Finish it, then clock out again.');
    });
});
