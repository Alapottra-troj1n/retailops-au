import { describe, it, expect } from 'vitest';
import { sortMyShiftTabs } from '@/lib/shift-utils';

/*
 * 2026-11-10, Zarif: shifts 14:00–20:30 on 9 Nov and 10 Nov. The page was open
 * all afternoon; at 20:35 "ongoing" refetched (empty, the shift had ended) but
 * "history" was the copy from 14:44, without today's shift. Today's shift
 * vanished; the top of History was 9 Nov, whose sales were closed.
 */
const yesterday = { shift_id: '6060', start_time: '2026-11-09T14:00:00', end_time: '2026-11-09T20:30:00' };
const today = { shift_id: '2107', start_time: '2026-11-10T14:00:00', end_time: '2026-11-10T20:30:00' };
const tomorrow = { shift_id: '9999', start_time: '2026-11-11T14:00:00', end_time: '2026-11-11T20:30:00' };
const at2035 = '2026-11-10T20:35:00';

describe('My Shifts tabs after a shift runs past its end', () => {
    const staleHistory = [yesterday];
    const freshOngoing: typeof today[] = [];
    const window = [yesterday, today, tomorrow];

    it('before the fix: today vanished and yesterday topped History', () => {
        const tabs = sortMyShiftTabs([freshOngoing, [], staleHistory], at2035, null, false);
        expect([...tabs.ongoing, ...tabs.past].map((s) => s.shift_id)).not.toContain('2107');
        expect(tabs.past[0].shift_id).toBe('6060');
    });

    it('keeps today in the list through the active window, even with stale history', () => {
        const tabs = sortMyShiftTabs([window, freshOngoing, [], staleHistory], at2035, null, false);
        expect(tabs.past.map((s) => s.shift_id)).toEqual(['2107', '6060']);
    });

    it('keeps the shift under Ongoing while still clocked in to it', () => {
        const tabs = sortMyShiftTabs([window, freshOngoing, [], staleHistory], at2035, today, true);
        expect(tabs.ongoing.map((s) => s.shift_id)).toEqual(['2107']);
        expect(tabs.past.map((s) => s.shift_id)).toEqual(['6060']);
        expect(tabs.upcoming.map((s) => s.shift_id)).toEqual(['9999']);
    });

    it('moves it to History once clocked out', () => {
        const tabs = sortMyShiftTabs([window], at2035, today, false);
        expect(tabs.ongoing).toEqual([]);
        expect(tabs.past[0].shift_id).toBe('2107');
    });

    it('leaves a shift still within its hours alone', () => {
        const tabs = sortMyShiftTabs([window], '2026-11-10T18:00:00', today, true);
        expect(tabs.ongoing.map((s) => s.shift_id)).toEqual(['2107']);
        expect(tabs.past.map((s) => s.shift_id)).toEqual(['6060']);
    });
});
