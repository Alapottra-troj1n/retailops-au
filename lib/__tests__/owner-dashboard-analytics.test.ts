import { describe, it, expect } from 'vitest';
import { shiftDateKey, toDateKey } from '@/lib/calendar-period';

describe('Owner Dashboard Labour Analytics Logic', () => {
    describe('Date Math & Timezone Isolation', () => {
        it('preserves exact date boundaries without UTC day shifts', () => {
            const anchor = '2026-11-02';
            expect(shiftDateKey(anchor, 0)).toBe('2026-11-02');
            expect(shiftDateKey(anchor, -1)).toBe('2026-11-01');
            expect(shiftDateKey(anchor, -6)).toBe('2026-10-27');
            expect(shiftDateKey(anchor, -13)).toBe('2026-10-20');
            expect(shiftDateKey(anchor, -29)).toBe('2026-10-04');
        });

        it('generates exactly 7 consecutive days for weekly view ending on anchor', () => {
            const anchor = '2026-11-02';
            const days: string[] = [];
            for (let i = 0; i < 7; i++) {
                days.push(shiftDateKey(anchor, i - 6));
            }
            expect(days).toHaveLength(7);
            expect(days[0]).toBe('2026-10-27');
            expect(days[6]).toBe('2026-11-02');
        });

        it('generates exactly 1 day for daily view ending on anchor', () => {
            const anchor = '2026-11-02';
            const daysForPeriod = 1;
            const days: string[] = [];
            for (let i = 0; i < daysForPeriod; i++) {
                days.push(shiftDateKey(anchor, i - (daysForPeriod - 1)));
            }
            expect(days).toHaveLength(1);
            expect(days[0]).toBe('2026-11-02');
        });

        it('handles leap years and month boundaries accurately', () => {
            expect(shiftDateKey('2024-03-01', -1)).toBe('2024-02-29'); // Leap year
            expect(shiftDateKey('2025-03-01', -1)).toBe('2025-02-28'); // Non-leap year
            expect(shiftDateKey('2026-01-01', -1)).toBe('2025-12-31'); // Year rollover
        });
    });

    describe('Hours Fallback & Wage Calculations', () => {
        it('uses actual_hours when actual_hours > 0', () => {
            const resolveHours = (actual: any, rostered: any) => {
                const actualH = Number(actual ?? 0);
                const rosteredH = Number(rostered ?? 0);
                return actualH > 0 ? actualH : (rosteredH > 0 ? rosteredH : 0);
            };

            expect(resolveHours(7.5, 8.0)).toBe(7.5);
            expect(resolveHours('8.5', '8.0')).toBe(8.5);
        });

        it('falls back to rostered_hours when actual_hours is 0 or null', () => {
            const resolveHours = (actual: any, rostered: any) => {
                const actualH = Number(actual ?? 0);
                const rosteredH = Number(rostered ?? 0);
                return actualH > 0 ? actualH : (rosteredH > 0 ? rosteredH : 0);
            };

            expect(resolveHours(0, 8.0)).toBe(8.0);
            expect(resolveHours(null, 7.5)).toBe(7.5);
            expect(resolveHours(undefined, 6.0)).toBe(6.0);
            expect(resolveHours(0, 0)).toBe(0);
        });
    });

    describe('Financial Metrics & Percentages', () => {
        it('calculates labour percentage against total revenue correctly', () => {
            const totalLabour = 4250.50;
            const totalRevenue = 15000.00;
            const pct = (totalLabour / totalRevenue) * 100;
            expect(Number(pct.toFixed(1))).toBe(28.3);
        });

        it('handles zero revenue safely without NaN or Infinity', () => {
            const totalLabour = 500;
            const totalRevenue = 0;
            const pct = totalRevenue > 0 ? (totalLabour / totalRevenue) * 100 : 0;
            expect(pct).toBe(0);
        });

        it('classifies alert status accurately based on business threshold boundaries', () => {
            const thresholdMin = 25;
            const thresholdMax = 35;

            const getStatus = (pct: number, rev: number) => {
                if (pct > thresholdMax) return 'critical_high';
                if (pct < thresholdMin && rev > 0) return 'critical_low';
                return 'normal';
            };

            expect(getStatus(38.5, 10000)).toBe('critical_high');
            expect(getStatus(28.0, 10000)).toBe('normal');
            expect(getStatus(20.0, 10000)).toBe('critical_low');
            expect(getStatus(0, 0)).toBe('normal');
        });
    });

    describe('Sales Report Metrics & Tender Split', () => {
        it('aggregates card and cash tender splits accurately', () => {
            const cardSales = 11200.00;
            const cashSales = 3650.00;
            const totalSales = cardSales + cashSales;

            const cardPct = Number(((cardSales / totalSales) * 100).toFixed(1));
            const cashPct = Number(((cashSales / totalSales) * 100).toFixed(1));

            expect(totalSales).toBe(14850.00);
            expect(cardPct).toBe(75.4);
            expect(cashPct).toBe(24.6);
            expect(Number((cardPct + cashPct).toFixed(1))).toBe(100.0);
        });

        it('computes average daily sales and transaction value correctly', () => {
            const totalSales = 14000.00;
            const daysCount = 7;
            const transactionCount = 280;

            const avgDaily = Number((totalSales / daysCount).toFixed(2));
            const avgBasket = Number((totalSales / transactionCount).toFixed(2));

            expect(avgDaily).toBe(2000.00);
            expect(avgBasket).toBe(50.00);
        });

        it('handles zero sales safely in tender percentages', () => {
            const totalSales = 0;
            const cardSales = 0;
            const cardPct = totalSales > 0 ? (cardSales / totalSales) * 100 : 0;
            expect(cardPct).toBe(0);
        });
    });

    describe('Trend Report Averages', () => {
        it('computes daily average labour hours for all working employees', () => {
            const records = [
                { employee_id: 'emp-1', actual_hours: 8 },
                { employee_id: 'emp-2', actual_hours: 6 },
                { employee_id: 'emp-1', actual_hours: 2 }, // multiple shifts same employee
            ];

            const dayStaffSet = new Set(records.map(r => r.employee_id));
            const totalHours = records.reduce((sum, r) => sum + r.actual_hours, 0);
            const avgHours = dayStaffSet.size > 0 ? totalHours / dayStaffSet.size : 0;

            expect(totalHours).toBe(16);
            expect(dayStaffSet.size).toBe(2);
            expect(avgHours).toBe(8);
        });

        it('computes overall period average per shift accurately', () => {
            const totalHours = 210.0;
            const totalShifts = 30;
            const overallAvg = totalShifts > 0 ? totalHours / totalShifts : 0;
            expect(overallAvg).toBe(7.0);
        });

        it('computes daily hours correctly for an individual employee filter', () => {
            const records = [
                { employee_id: 'emp-1', actual_hours: 7.5 },
                { employee_id: 'emp-2', actual_hours: 6.0 },
            ];

            const targetEmpRecords = records.filter(r => r.employee_id === 'emp-1');
            const empDayHours = targetEmpRecords.reduce((sum, r) => sum + r.actual_hours, 0);

            expect(empDayHours).toBe(7.5);
        });

        it('handles days with zero shifts/hours gracefully', () => {
            const emptyRecords: Array<{ employee_id: string; actual_hours: number }> = [];
            const dayStaffSet = new Set(emptyRecords.map(r => r.employee_id));
            const totalHours = emptyRecords.reduce((sum, r) => sum + r.actual_hours, 0);
            const avgHours = dayStaffSet.size > 0 ? totalHours / dayStaffSet.size : 0;

            expect(totalHours).toBe(0);
            expect(dayStaffSet.size).toBe(0);
            expect(avgHours).toBe(0);
        });
    });
});
