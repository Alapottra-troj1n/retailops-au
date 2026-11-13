import { describe, it, expect } from 'vitest';
import { mobileBarItems, navEntriesFor, flattenNavEntries } from '@/lib/nav/groups';

/**
 * The phone's bottom bar holds four modules. It used to take the first four of
 * the flat list, which for a manager ended in Task Management and left My
 * Shifts eight rows deep in the drawer.
 */
describe('mobileBarItems', () => {
    it("gives a manager My Shifts in the bar, not Task Management", () => {
        const keys = mobileBarItems(navEntriesFor('manager'), 'manager', 4).map((i) => i.key);

        expect(keys).toEqual(['dashboard', 'employees', 'roster', 'shifts']);
        expect(keys).not.toContain('checklists');
    });

    it('gives the owner Dashboard, then Roster, Attendance, Task Management and Sales', () => {
        const entries = navEntriesFor('owner');
        expect(mobileBarItems(entries, 'owner', 5).map((i) => i.key)).toEqual(['dashboard', 'roster', 'attendance', 'checklists', 'sales']);
    });

    it('gives an employee Shifts, Attendance, Leave, Orders and Knowledge — no Dashboard', () => {
        const items = mobileBarItems(navEntriesFor('employee'), 'employee', 5);
        expect(items.map((i) => i.key)).toEqual(['shifts', 'attendance', 'leave', 'orders', 'training']);
        expect(items.find((i) => i.key === 'training')?.label).toBe('Knowledge');
    });

    it('keeps the default first-four for a role with no pick list', () => {
        const keys = mobileBarItems(navEntriesFor('supervisor'), 'supervisor', 4).map((i) => i.key);
        expect(keys).toHaveLength(4);
        expect(keys[0]).toBe('dashboard');
    });

    it('skips a picked module the role cannot reach and fills from the flat list', () => {
        // A custom-role-shaped list that has no My Shifts: the slot must not be
        // a dead tab, and must not be left empty either.
        const entries = navEntriesFor('manager').filter((e) => e.id !== 'my_shifts');

        const keys = mobileBarItems(entries, 'manager', 4).map((i) => i.key);

        expect(keys).toHaveLength(4);
        expect(keys).not.toContain('shifts');
        expect(keys.slice(0, 3)).toEqual(['dashboard', 'employees', 'roster']);
    });

    it('never exceeds the limit', () => {
        expect(mobileBarItems(navEntriesFor('manager'), 'manager', 2)).toHaveLength(2);
    });
});
