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

    describe('Labour & Revenue Reconciliation Engine', () => {
        it('reconciles revenue when only ShiftSale dockets exist', async () => {
            const { reconcileDailyRevenue } = await import('@/lib/labour-revenue-calc');
            const dates = ['2026-11-04'];
            const shiftSales = [
                { trading_date: '2026-11-04', cash_sales: 450.50, eftpos_sales: 1250.00 }
            ];
            const salesData: any[] = [];

            const result = reconcileDailyRevenue(salesData, shiftSales, dates);
            expect(result['2026-11-04']).toBe(1700.50);
        });

        it('reconciles revenue when only SalesData exists', async () => {
            const { reconcileDailyRevenue } = await import('@/lib/labour-revenue-calc');
            const dates = ['2026-11-04'];
            const shiftSales: any[] = [];
            const salesData = [
                { sales_date: '2026-11-04', total_sales: 2400.00 }
            ];

            const result = reconcileDailyRevenue(salesData, shiftSales, dates);
            expect(result['2026-11-04']).toBe(2400.00);
        });

        it('reconciles higher sales figure when both ShiftSale and SalesData exist', async () => {
            const { reconcileDailyRevenue } = await import('@/lib/labour-revenue-calc');
            const dates = ['2026-11-04'];
            const shiftSales = [
                { trading_date: '2026-11-04', cash_sales: 500, eftpos_sales: 1500 } // 2000
            ];
            const salesData = [
                { sales_date: '2026-11-04', total_sales: 2200 } // 2200 (e.g. additional online sales)
            ];

            const result = reconcileDailyRevenue(salesData, shiftSales, dates);
            expect(result['2026-11-04']).toBe(2200.00);
        });

        it('calculates labour cost from attendance logs when timesheet is not yet generated', async () => {
            const { calculateAttendanceHoursByDate, calculateDailyLabour } = await import('@/lib/labour-revenue-calc');
            const timezone = 'Australia/Brisbane';
            const nowIso = '2026-11-04T05:00:00Z'; // 15:00 in Brisbane

            // Emp 1 clocked in at 09:00 Brisbane (23:00 UTC previous day), took 30m break, clocked out at 15:00 Brisbane (05:00 UTC) = 5.5h
            const logs = [
                { employee_id: 'emp-1', event_type: 'CLOCK_IN', timestamp: '2026-11-03T23:00:00Z' },
                { employee_id: 'emp-1', event_type: 'BREAK_START', timestamp: '2026-11-04T02:00:00Z' },
                { employee_id: 'emp-1', event_type: 'BREAK_END', timestamp: '2026-11-04T02:30:00Z' },
                { employee_id: 'emp-1', event_type: 'CLOCK_OUT', timestamp: '2026-11-04T05:00:00Z' },
            ];

            const attHours = calculateAttendanceHoursByDate(logs, timezone, nowIso);
            expect(attHours['emp-1']['2026-11-04']).toBe(5.5);

            const labour = calculateDailyLabour({
                dates: ['2026-11-04'],
                timesheets: [], // No generated timesheet for today
                attendanceHoursByEmp: attHours,
                shiftHoursByEmp: {},
                employeeRateMap: {
                    'emp-1': [{ weekday_rate: 30, effective_from: '2026-01-01' }]
                },
                nowInBusiness: '2026-11-04',
            });

            expect(labour.hoursByDate['2026-11-04']).toBe(5.5);
            expect(labour.labourByDate['2026-11-04']).toBe(165.00); // 5.5 * $30 = $165.00
        });

        it('uses approved TimeSheet gross_pay when present and avoids double counting', async () => {
            const { calculateDailyLabour } = await import('@/lib/labour-revenue-calc');
            const labour = calculateDailyLabour({
                dates: ['2026-11-02'],
                timesheets: [
                    { employee_id: 'emp-1', date: '2026-11-02', gross_pay: 240.00, actual_hours: 8.0 }
                ],
                attendanceHoursByEmp: {
                    'emp-1': { '2026-11-02': 8.0 } // also has attendance logs
                },
                shiftHoursByEmp: {
                    'emp-1': { '2026-11-02': 8.0 }
                },
                employeeRateMap: {
                    'emp-1': [{ weekday_rate: 30 }]
                },
                nowInBusiness: '2026-11-04',
            });

            // Must use the official $240.00 gross_pay from TimeSheet, NOT add attendance again
            expect(labour.labourByDate['2026-11-02']).toBe(240.00);
            expect(labour.hoursByDate['2026-11-02']).toBe(8.0);
        });

        it('applies weekend penalty rates accurately for Saturday and Sunday shifts', async () => {
            const { calculateDailyLabour } = await import('@/lib/labour-revenue-calc');
            // 2026-11-07 is Saturday, 2026-11-08 is Sunday
            const dates = ['2026-11-07', '2026-11-08'];
            const labour = calculateDailyLabour({
                dates,
                timesheets: [],
                attendanceHoursByEmp: {},
                shiftHoursByEmp: {
                    'emp-1': { '2026-11-07': 4.0, '2026-11-08': 4.0 }
                },
                employeeRateMap: {
                    'emp-1': [{
                        weekday_rate: 30,
                        saturday_multiplier: 1.25, // $37.50/hr
                        sunday_multiplier: 1.5,    // $45.00/hr
                    }]
                },
                nowInBusiness: '2026-11-04',
            });

            // Saturday: 4h * $37.50 = $150.00
            expect(labour.labourByDate['2026-11-07']).toBe(150.00);
            // Sunday: 4h * $45.00 = $180.00
            expect(labour.labourByDate['2026-11-08']).toBe(180.00);
        });

        it('calculates multi-period metrics consistently', async () => {
            const { calcPeriodMetrics } = await import('@/lib/labour-revenue-calc');
            const labourByDate: Record<string, number> = {
                '2026-11-04': 200,
                '2026-11-03': 300,
                '2026-11-02': 250,
            };
            const salesByDate: Record<string, number> = {
                '2026-11-04': 1000,
                '2026-11-03': 1200,
                '2026-11-02': 800,
            };
            const hoursByDate: Record<string, number> = {
                '2026-11-04': 6.5,
                '2026-11-03': 10.0,
                '2026-11-02': 8.0,
            };

            const todayMetrics = calcPeriodMetrics(1, labourByDate, salesByDate, hoursByDate, '2026-11-04');
            expect(todayMetrics.cost).toBe(200);
            expect(todayMetrics.revenue).toBe(1000);
            expect(todayMetrics.hours).toBe(6.5);
            expect(todayMetrics.labour_percentage).toBe(20.0);

            const threeDayMetrics = calcPeriodMetrics(3, labourByDate, salesByDate, hoursByDate, '2026-11-04');
            expect(threeDayMetrics.cost).toBe(750);
            expect(threeDayMetrics.revenue).toBe(3000);
            expect(threeDayMetrics.hours).toBe(24.5);
            expect(threeDayMetrics.labour_percentage).toBe(25.0);
        });
    });
});
