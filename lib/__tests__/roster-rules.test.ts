import { describe, it, expect } from 'vitest';
import {
    deleteBlocker,
    describeSkipReasons,
    isTaskTouched,
    releaseBlocker,
    deriveRosterState,
    findLeaveForShift,
    findOverlappingShift,
    freeBlockAround,
    isTaskWindowOpen,
    isValidShiftSpan,
    leaveCoversShift,
    pickRosterForDate,
    planRostersForDates,
    screenPlannedShifts,
    shiftCalendarDays,
    shiftsOverlap,
    weekOf,
    type PlannedShift,
    type RosterLike,
} from '@/lib/roster-rules';
import { isShiftMovable } from '@/lib/shift-dnd';
import { pairSessions } from '@/lib/employee-roster';
import { MODULES, hasApiAccess } from '@/lib/permissions/modules';

/**
 * The roster rules every shift write path shares (ROSTER_AUDIT.md §3, §4).
 * Before these, each path answered "does this overlap?", "is this person on
 * leave?" and "which roster is this?" its own way.
 */

const s = (start: string, end: string, extra: Record<string, unknown> = {}) => ({
    start_time: start,
    end_time: end,
    ...extra,
});

describe('shiftsOverlap — ONE strict rule everywhere (3.3)', () => {
    it('back-to-back shifts do not clash', () => {
        expect(shiftsOverlap(s('2026-10-05T09:00:00', '2026-10-05T14:00:00'), s('2026-10-05T14:00:00', '2026-10-05T18:00:00'))).toBe(false);
    });

    it('a real overlap does', () => {
        expect(shiftsOverlap(s('2026-10-05T09:00:00', '2026-10-05T14:00:00'), s('2026-10-05T13:59:00', '2026-10-05T18:00:00'))).toBe(true);
    });

    it('sees the overnight shift from the day before, and lets the next shift start as it ends', () => {
        const overnight = s('2026-10-04T22:00:00', '2026-10-05T06:00:00');
        expect(shiftsOverlap(overnight, s('2026-10-05T05:00:00', '2026-10-05T09:00:00'))).toBe(true);
        expect(shiftsOverlap(overnight, s('2026-10-05T06:00:00', '2026-10-05T09:00:00'))).toBe(false);
    });

    it('accepts the space-separated / no-seconds shapes the database and UI send', () => {
        expect(shiftsOverlap(s('2026-10-05 09:00', '2026-10-05 14:00'), s('2026-10-05T10:00:00', '2026-10-05T11:00:00'))).toBe(true);
    });

    it('only the same employee, and never the shift being edited', () => {
        const others = [
            { shift_id: 'a', employee_id: 'E1', ...s('2026-10-05T09:00:00', '2026-10-05T17:00:00') },
            { shift_id: 'b', employee_id: 'E2', ...s('2026-10-05T09:00:00', '2026-10-05T17:00:00') },
        ];
        const cand = { employee_id: 'E1', ...s('2026-10-05T10:00:00', '2026-10-05T12:00:00') };
        expect(findOverlappingShift(cand, others)?.shift_id).toBe('a');
        expect(findOverlappingShift(cand, others, 'a')).toBeUndefined();
        expect(findOverlappingShift({ ...cand, employee_id: null }, others)).toBeUndefined();
    });
});

describe('isValidShiftSpan — end after start (2.3)', () => {
    it('refuses inverted and zero-length shifts', () => {
        expect(isValidShiftSpan(s('2026-10-05T22:00:00', '2026-10-05T06:00:00'))).toBe(false);
        expect(isValidShiftSpan(s('2026-10-05T09:00:00', '2026-10-05T09:00:00'))).toBe(false);
        expect(isValidShiftSpan(s('2026-10-05T22:00:00', '2026-10-06T06:00:00'))).toBe(true);
        expect(isValidShiftSpan(s('garbage', '2026-10-06T06:00:00'))).toBe(false);
    });
});

describe('leave covers every day a shift touches (§6, 3.1)', () => {
    it('an overnight shift ending ON a leave day is blocked', () => {
        const leave = { employee_id: 'E1', start_date: '2026-10-06', end_date: '2026-10-08' };
        expect(leaveCoversShift(leave, s('2026-10-05T22:00:00', '2026-10-06T06:00:00'))).toBe(true);
        expect(leaveCoversShift(leave, s('2026-10-05T09:00:00', '2026-10-05T17:00:00'))).toBe(false);
    });

    it('a shift ending exactly at midnight does not reach into the next day', () => {
        expect(shiftCalendarDays(s('2026-10-05T16:00:00', '2026-10-06T00:00:00'))).toEqual({ first: '2026-10-05', last: '2026-10-05' });
        expect(leaveCoversShift({ start_date: '2026-10-06', end_date: '2026-10-06' }, s('2026-10-05T16:00:00', '2026-10-06T00:00:00'))).toBe(false);
    });

    it('only the shift\'s own employee\'s leave counts', () => {
        const leaves = [{ employee_id: 'E2', start_date: '2026-10-05', end_date: '2026-10-05' }];
        expect(findLeaveForShift({ employee_id: 'E1', ...s('2026-10-05T09:00:00', '2026-10-05T17:00:00') }, leaves)).toBeUndefined();
        expect(findLeaveForShift({ employee_id: 'E2', ...s('2026-10-05T09:00:00', '2026-10-05T17:00:00') }, leaves)).toBeDefined();
    });
});

describe('isTaskWindowOpen — staff tick tasks only while the shift is on (9.6)', () => {
    const shift = s('2026-10-05T09:00:00', '2026-10-05T17:00:00');
    // The same window the My Shifts UI offers (lib/shift-utils.ts), so the
    // server never refuses what the screen enabled.
    it('opens four hours before the start', () => {
        expect(isTaskWindowOpen(shift, '2026-10-05T04:59:00')).toBe(false);
        expect(isTaskWindowOpen(shift, '2026-10-05T05:00:00')).toBe(true);
    });
    it('stays open until sixteen hours after the end', () => {
        expect(isTaskWindowOpen(shift, '2026-10-06T09:00:00')).toBe(true);
        expect(isTaskWindowOpen(shift, '2026-10-06T09:01:00')).toBe(false);
    });
    it('next week\'s shift cannot be ticked today', () => {
        expect(isTaskWindowOpen(s('2026-10-12T09:00:00', '2026-10-12T17:00:00'), '2026-10-05T10:00:00')).toBe(false);
    });
});

describe('rosters — deterministic, never overlapping (4.6 / 4.7 / 9.3)', () => {
    const r = (roster_id: string, start_date: string, end_date: string, status = 'draft'): RosterLike => ({ roster_id, start_date, end_date, status });

    it('weeks run Monday to Sunday', () => {
        expect(weekOf('2026-10-07')).toEqual({ start: '2026-10-05', end: '2026-10-11' });
        expect(weekOf('2026-10-11')).toEqual({ start: '2026-10-05', end: '2026-10-11' });
    });

    it('picks the same roster every time when legacy rosters overlap', () => {
        const rosters = [r('b', '2026-10-05', '2026-10-31'), r('a', '2026-10-05', '2026-10-11')];
        expect(pickRosterForDate(rosters, '2026-10-07')?.roster_id).toBe('a'); // the narrowest
        expect(pickRosterForDate([...rosters].reverse(), '2026-10-07')?.roster_id).toBe('a');
        expect(pickRosterForDate(rosters, '2026-10-20')?.roster_id).toBe('b');
    });

    it('uses the roster that covers a date', () => {
        const plan = planRostersForDates([r('w1', '2026-10-05', '2026-10-11')], ['2026-10-07']);
        expect(plan.byDate.get('2026-10-07')).toBe('w1');
        expect(plan.expand.size).toBe(0);
        expect(plan.create).toEqual([]);
    });

    it('grows a touching roster only to the shift\'s own week', () => {
        // Roster Wed–Sun; a shift on Monday grows it back to Monday, no further.
        const plan = planRostersForDates([r('w1', '2026-10-07', '2026-10-11')], ['2026-10-05']);
        expect(plan.byDate.get('2026-10-05')).toBe('w1');
        expect(plan.expand.get('w1')).toEqual({ start_date: '2026-10-05', end_date: '2026-10-11' });
    });

    it('creates a new week roster for an uncovered week, clipped so it overlaps nothing', () => {
        const plan = planRostersForDates([r('prev', '2026-09-28', '2026-10-06', 'locked')], ['2026-10-09']);
        // The locked roster is not grown; the new one starts the day after it.
        expect(plan.create).toEqual([{ key: 'new:0', start_date: '2026-10-07', end_date: '2026-10-11' }]);
        expect(plan.byDate.get('2026-10-09')).toBe('new:0');
        expect(freeBlockAround([r('prev', '2026-09-28', '2026-10-06')], '2026-10-09')).toEqual({ start: '2026-10-07', end: '2026-10-11' });
    });

    it('several dates in one uncovered week share one new roster', () => {
        const plan = planRostersForDates([], ['2026-10-06', '2026-10-09', '2026-10-13']);
        expect(plan.create).toEqual([
            { key: 'new:0', start_date: '2026-10-05', end_date: '2026-10-11' },
            { key: 'new:1', start_date: '2026-10-12', end_date: '2026-10-18' },
        ]);
        expect(plan.byDate.get('2026-10-06')).toBe('new:0');
        expect(plan.byDate.get('2026-10-09')).toBe('new:0');
        expect(plan.byDate.get('2026-10-13')).toBe('new:1');
    });

    it('reports a date whose roster is locked', () => {
        const plan = planRostersForDates([r('lk', '2026-10-05', '2026-10-11', 'locked')], ['2026-10-07']);
        expect(plan.locked.has('2026-10-07')).toBe(true);
    });

    it('roster status follows its shifts (4.2)', () => {
        expect(deriveRosterState({ status: 'draft' }, { total: 3, published: 1 })).toEqual({ status: 'published', clearPublishedAt: false });
        expect(deriveRosterState({ status: 'published' }, { total: 2, published: 0 })).toEqual({ status: 'draft', clearPublishedAt: false });
        expect(deriveRosterState({ status: 'published' }, { total: 0, published: 0 })).toEqual({ status: 'draft', clearPublishedAt: true });
        expect(deriveRosterState({ status: 'locked' }, { total: 0, published: 0 }).status).toBe('locked');
    });
});

describe('screenPlannedShifts — the copy paths skip, never silently create (§3)', () => {
    const p = (employee_id: string | null, start: string, end: string, extra: Record<string, unknown> = {}): PlannedShift & { tag?: string } => ({
        employee_id,
        shift_date: start.slice(0, 10),
        start_time: start,
        end_time: end,
        ...extra,
    });
    const base = {
        existing: [] as Array<{ shift_id: string; employee_id: string | null; start_time: string; end_time: string }>,
        leaves: [] as Array<{ employee_id: string; start_date: string; end_date: string }>,
        inactiveEmployeeIds: new Set<string>(),
        nowLocal: '2026-10-01T12:00:00',
        names: new Map([['E1', 'Ann Lee']]),
    };

    it('skips a copy onto approved leave (3.2) — including an overnight one ending on it', () => {
        const out = screenPlannedShifts(
            [p('E1', '2026-10-05T09:00:00', '2026-10-05T17:00:00'), p('E1', '2026-10-06T22:00:00', '2026-10-07T06:00:00')],
            { ...base, leaves: [{ employee_id: 'E1', start_date: '2026-10-05', end_date: '2026-10-05' }, { employee_id: 'E1', start_date: '2026-10-07', end_date: '2026-10-07' }] }
        );
        expect(out.accepted).toEqual([]);
        expect(out.skipped.map((x) => x.code)).toEqual(['leave', 'leave']);
        expect(out.skipped[0].reason).toMatch(/Ann Lee is on approved leave/);
    });

    it('skips an inactive employee and a copy that would start in the past', () => {
        const out = screenPlannedShifts(
            [p('E9', '2026-10-05T09:00:00', '2026-10-05T17:00:00'), p('E1', '2026-10-01T09:00:00', '2026-10-01T17:00:00')],
            { ...base, inactiveEmployeeIds: new Set(['E9']) }
        );
        expect(out.skipped.map((x) => x.code)).toEqual(['inactive', 'past']);
    });

    it('skips an inverted (end-before-start) copy', () => {
        const out = screenPlannedShifts([p('E1', '2026-10-05T22:00:00', '2026-10-05T06:00:00')], base);
        expect(out.skipped[0].code).toBe('invalid_time');
    });

    it('overlap against the roster AND within the batch, by the same strict rule (3.4)', () => {
        const out = screenPlannedShifts(
            [
                p('E1', '2026-10-05T09:00:00', '2026-10-05T13:00:00'),
                p('E1', '2026-10-05T12:00:00', '2026-10-05T16:00:00'), // overlaps the first copy: different times, still a clash
                p('E1', '2026-10-05T13:00:00', '2026-10-05T17:00:00'), // back-to-back with the first: fine
                p('E1', '2026-10-06T05:00:00', '2026-10-06T09:00:00'), // overlaps an overnight shift already rostered
            ],
            { ...base, existing: [{ shift_id: 'x', employee_id: 'E1', start_time: '2026-10-05T22:00:00', end_time: '2026-10-06T06:00:00' }] }
        );
        expect(out.accepted.map((a) => a.start_time)).toEqual(['2026-10-05T09:00:00', '2026-10-05T13:00:00']);
        expect(out.skipped.map((x) => x.code)).toEqual(['overlap', 'overlap']);
    });

    it('an unassigned copy is skipped only when the same open slot already exists', () => {
        const out = screenPlannedShifts(
            [p(null, '2026-10-05T09:00:00', '2026-10-05T17:00:00'), p(null, '2026-10-05T09:00:00', '2026-10-05T17:00:00'), p(null, '2026-10-05T10:00:00', '2026-10-05T17:00:00')],
            base
        );
        expect(out.accepted).toHaveLength(2);
        expect(out.skipped.map((x) => x.code)).toEqual(['duplicate']);
    });

    it('skips a copy into a locked roster', () => {
        const out = screenPlannedShifts([p('E1', '2026-10-05T09:00:00', '2026-10-05T17:00:00')], { ...base, lockedDates: new Set(['2026-10-05']) });
        expect(out.skipped[0].code).toBe('locked');
    });
});

describe('isShiftMovable — the business clock when given one (§6)', () => {
    const published = { shift_id: 's', shift_date: '2026-10-05', start_time: '2026-10-05T09:00:00', end_time: '2026-10-05T17:00:00', shift_status: 'published' };
    it('a published shift is movable until it ends, by the business "now"', () => {
        expect(isShiftMovable(published, '2026-10-05T16:59:00')).toBe(true);
        expect(isShiftMovable(published, '2026-10-05T17:00:00')).toBe(false);
    });
    it('drafts always move, and the old one-argument call still works', () => {
        expect(isShiftMovable({ ...published, shift_status: 'draft' }, '2030-01-01T00:00:00')).toBe(true);
        expect(typeof isShiftMovable(published)).toBe('boolean');
    });
});

describe('employee roster worked time across a DST change', () => {
    it('measures worked minutes between the real instants', () => {
        // Sydney clocks go forward at 02:00 on 4 Oct 2026: 01:30 AEST is
        // 15:30Z on the 3rd, 03:30 AEDT is 16:30Z — one real hour.
        const [session] = pairSessions([
            { event_type: 'CLOCK_IN', timestamp: '2026-10-03T15:30:00Z' },
            { event_type: 'CLOCK_OUT', timestamp: '2026-10-03T16:30:00Z' },
        ], 'Australia/Sydney');
        expect(session.clock_in).toBe('2026-10-04T01:30');
        expect(session.clock_out).toBe('2026-10-04T03:30');
        expect(session.worked_minutes).toBe(60);
    });
});

describe('"My Shifts" no longer manages the roster (1.2)', () => {
    it('the roster module owns /api/shift; My Shifts keeps /api/shifts', () => {
        expect(MODULES.roster.api).toContain('/api/shift');
        expect(MODULES.shifts.api).not.toContain('/api/shift');
    });
    it('a My Shifts grant cannot write the roster', () => {
        expect(hasApiAccess({ shifts: 'write' }, 'roster', 'write')).toBe(false);
        expect(hasApiAccess({ shifts: 'write' }, 'roster', 'read')).toBe(false);
    });
    it('Attendance no longer implies My Shifts (which once meant every draft)', () => {
        expect(MODULES.attendance.requires).not.toContain('shifts');
    });
});

describe('release and delete eligibility — never take a shift off someone working it (6, 7)', () => {
    const shift = { start_time: '2026-09-28T14:00:00', end_time: '2026-09-28T22:00:00' };

    it('a shift more than 4h away with no clock-in or acted-on task may be released', () => {
        expect(releaseBlocker(shift, '2026-09-28T09:59:00')).toBeNull();
        expect(releaseBlocker(shift, '2026-09-28T09:59:00', { clockInsLocal: [], tasks: [{ status: 'pending' }] })).toBeNull();
    });

    it('inside the 4h early-start window it is kept, even with nothing done yet', () => {
        expect(releaseBlocker(shift, '2026-09-28T10:00:00')).toBe('starting_soon');
        expect(releaseBlocker(shift, '2026-09-28T13:59:00')).toBe('starting_soon');
    });

    it('a started shift is never released', () => {
        expect(releaseBlocker(shift, '2026-09-28T14:00:00')).toBe('started');
    });

    it('a clock-in in the shift window keeps it; one outside the window does not', () => {
        expect(releaseBlocker(shift, '2026-09-28T09:00:00', { clockInsLocal: ['2026-09-28T10:30:00'] })).toBe('being_worked');
        expect(releaseBlocker(shift, '2026-09-28T09:00:00', { clockInsLocal: ['2026-09-27T14:00:00'] })).toBeNull();
    });

    it('a ticked, N/A, not-done or photographed task keeps it', () => {
        for (const task of [{ status: 'done' }, { status: 'not_applicable' }, { status: 'not_done' }, { status: 'pending', proof_image_url: 'x.jpg' }]) {
            expect(isTaskTouched(task)).toBe(true);
            expect(releaseBlocker(shift, '2026-09-28T06:00:00', { tasks: [task] })).toBe('being_worked');
        }
        expect(isTaskTouched({ status: 'pending' })).toBe(false);
    });

    it('a started DRAFT with ticked tasks cannot be deleted; a started draft with nothing done can', () => {
        const draft = { ...shift, shift_status: 'draft' };
        expect(deleteBlocker(draft, '2026-09-28T15:00:00', { tasks: [{ status: 'done' }] })).toMatch(/being worked/);
        expect(deleteBlocker(draft, '2026-09-28T15:00:00', { clockInsLocal: ['2026-09-28T13:55:00'] })).toMatch(/being worked/);
        expect(deleteBlocker(draft, '2026-09-28T15:00:00', { tasks: [{ status: 'pending' }] })).toBeNull();
    });

    it('a started published shift is refused as before; a future one with nothing done is not', () => {
        const pub = { ...shift, shift_status: 'published' };
        expect(deleteBlocker(pub, '2026-09-28T14:00:00')).toMatch(/already started/);
        expect(deleteBlocker(pub, '2026-09-28T08:00:00')).toBeNull();
    });

    it('an early clock-in (inside the 4h lead) blocks deleting a not-yet-started shift', () => {
        const pub = { ...shift, shift_status: 'published' };
        expect(deleteBlocker(pub, '2026-09-28T12:30:00', { clockInsLocal: ['2026-09-28T12:15:00'] })).toMatch(/being worked/);
    });

    it('describeSkipReasons groups the skips by reason', () => {
        expect(describeSkipReasons([
            { reason: 'The roster is locked' },
            { reason: 'Published shift has already started' },
            { reason: 'The roster is locked' },
        ])).toBe('2 × The roster is locked; 1 × Published shift has already started');
        expect(describeSkipReasons(undefined)).toBe('');
    });
});
