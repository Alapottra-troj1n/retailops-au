import { describe, it, expect } from 'vitest';
import { readScheduleFields, readWindowFields } from '@/lib/scheduled-task-fields';
import { templateScopeChanged } from '@/lib/checklist-engine';

describe('due times on a template task', () => {
    it('saves valid times, leaves them alone when not sent, refuses where they make no sense', () => {
        expect(readScheduleFields({ due_times: [{ type: 'clock', time: '12:00' }], remind_every_minutes: 15 }, { itemType: 'task', templateCategory: 'daily' }))
            .toEqual({ fields: { due_times: [{ type: 'clock', time: '12:00' }], remind_every_minutes: 15 } });
        expect(readScheduleFields({ task_text: 'x' }, { itemType: 'task', templateCategory: 'daily' })).toEqual({ fields: {} });
        expect(readScheduleFields({ due_times: [] }, { itemType: 'task', templateCategory: 'daily' })).toEqual({ fields: { due_times: null } });
        expect(readScheduleFields({ due_times: [{ type: 'clock', time: '12:00' }] }, { itemType: 'sales_entry', templateCategory: 'daily' })).toHaveProperty('error');
        expect(readScheduleFields({ due_times: [{ type: 'clock', time: '12:00' }] }, { itemType: 'task', templateCategory: 'ordering' })).toHaveProperty('error');
        expect(readScheduleFields({ remind_every_minutes: 2 }, { itemType: 'task', templateCategory: 'daily' })).toHaveProperty('error');
    });
});

describe('monthly window on a template', () => {
    it('only Monthly templates keep one; others are cleared', () => {
        expect(readWindowFields({ window_start_day: 1, window_due_day: 15, window_due_time: '17:00' }, 'monthly'))
            .toEqual({ fields: { window_start_day: 1, window_due_day: 15, window_due_time: '17:00' } });
        expect(readWindowFields({ window_start_day: 1, window_due_day: 15, window_due_time: '17:00' }, 'daily'))
            .toEqual({ fields: { window_start_day: null, window_due_day: null, window_due_time: null } });
        expect(readWindowFields({ name: 'x' }, 'monthly')).toEqual({ fields: {} });
        expect(readWindowFields({ window_start_day: null, window_due_day: null, window_due_time: null }, 'monthly'))
            .toEqual({ fields: { window_start_day: null, window_due_day: null, window_due_time: null } });
        expect(readWindowFields({ window_start_day: 20, window_due_day: 15, window_due_time: '17:00' }, 'monthly')).toHaveProperty('error');
    });

    it('changing the window re-syncs upcoming shifts', () => {
        const before = { category: 'monthly', description: '[schedule:1]', window_start_day: null, window_due_day: null, window_due_time: null };
        expect(templateScopeChanged(before, { ...before, window_start_day: 1, window_due_day: 15, window_due_time: '17:00:00' })).toBe(true);
        expect(templateScopeChanged({ ...before, window_due_time: '17:00:00' }, { ...before, window_due_time: '17:00' })).toBe(false);
    });
});
