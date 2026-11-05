/**
 * Labour and Revenue calculation & reconciliation engine.
 * 
 * Provides unified, accurate financial aggregation across:
 * - Sales data (combining ShiftSale dockets + SalesData rollup)
 * - Labour cost (TimeSheet gross pay + live AttendanceLog + scheduled Shift estimation)
 * - Multi-period breakdown (daily, weekly, fortnightly, monthly)
 * - Divide-by-zero safe labour percentages
 */

import { getDateInTimezone, createBusinessTimestamp, FALLBACK_TIMEZONE } from '@/lib/timezone-utils';
import { resolveRateForDate, RateRow } from '@/lib/rate-history';
import { shiftDateKey } from '@/lib/calendar-period';

export interface RawSalesDataRow {
    sales_date: string;
    total_sales: number | string | null;
    cogs?: number | string | null;
}

export interface RawShiftSaleRow {
    trading_date: string;
    cash_sales?: number | string | null;
    eftpos_sales?: number | string | null;
    gross_sales?: number | string | null;
    nett_sales?: number | string | null;
}

export interface RawTimeSheetRow {
    timesheet_id?: string;
    employee_id?: string | null;
    date: string;
    gross_pay?: number | string | null;
    actual_hours?: number | string | null;
    rostered_hours?: number | string | null;
    status?: string | null;
}

export interface RawShiftRow {
    shift_id?: string;
    employee_id?: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_status?: string | null;
}

export interface RawAttendanceLogRow {
    log_id?: string;
    employee_id?: string | null;
    event_type: string;
    timestamp: string;
}

export interface PeriodMetricResult {
    cost: number;
    revenue: number;
    hours: number;
    labour_percentage: number;
}

export interface DailyLabourRevenuePoint {
    date: string;
    fullDate: string;
    dayOfWeek: string;
    revenue: number;
    labour: number;
    labour_percentage: number;
    hours: number;
}

/**
 * Reconcile total sales per date by prioritizing ShiftSale (cash + card / gross sales)
 * and falling back to SalesData (total_sales), taking the higher reconciled figure.
 */
export function reconcileDailyRevenue(
    salesDataRows: RawSalesDataRow[],
    shiftSaleRows: RawShiftSaleRow[],
    dates: string[]
): Record<string, number> {
    const shiftSalesByDate: Record<string, { cash: number; card: number; gross: number; count: number }> = {};
    for (const s of shiftSaleRows) {
        if (!s.trading_date) continue;
        const d = s.trading_date.slice(0, 10);
        if (!shiftSalesByDate[d]) {
            shiftSalesByDate[d] = { cash: 0, card: 0, gross: 0, count: 0 };
        }
        const cash = Number(s.cash_sales ?? 0);
        const card = Number(s.eftpos_sales ?? 0);
        const gross = Number(s.gross_sales ?? 0);
        shiftSalesByDate[d].cash += cash;
        shiftSalesByDate[d].card += card;
        shiftSalesByDate[d].gross += gross;
        shiftSalesByDate[d].count++;
    }

    const salesDataByDate: Record<string, number> = {};
    for (const sd of salesDataRows) {
        if (!sd.sales_date) continue;
        const d = sd.sales_date.slice(0, 10);
        salesDataByDate[d] = (salesDataByDate[d] || 0) + Number(sd.total_sales ?? 0);
    }

    const revenueByDate: Record<string, number> = {};
    for (const date of dates) {
        const shifts = shiftSalesByDate[date];
        const sdTotal = salesDataByDate[date] || 0;

        let shiftTotal = 0;
        if (shifts && shifts.count > 0) {
            const tenderTotal = shifts.cash + shifts.card;
            shiftTotal = tenderTotal > 0 ? tenderTotal : shifts.gross;
        }

        let dayRevenue = 0;
        if (shiftTotal > 0 && sdTotal > 0) {
            dayRevenue = Math.max(shiftTotal, sdTotal);
        } else if (shiftTotal > 0) {
            dayRevenue = shiftTotal;
        } else if (sdTotal > 0) {
            dayRevenue = sdTotal;
        }

        revenueByDate[date] = Number(dayRevenue.toFixed(2));
    }

    return revenueByDate;
}

/**
 * Parse a shift's start_time or end_time in local business context.
 */
export function parseRosterInstant(dateStr: string, timeStr: string | null, timezone: string): Date | null {
    if (!timeStr) return null;
    if (/([Zz]|[+-]\d{2}:?\d{2})$/.test(timeStr)) {
        return new Date(timeStr);
    }

    const [datePart, timePart] = timeStr.includes('T')
        ? [timeStr.slice(0, timeStr.indexOf('T')), timeStr.slice(timeStr.indexOf('T') + 1)]
        : [dateStr, timeStr];

    const targetDate = datePart || dateStr;
    const cleanTime = timePart.slice(0, 5);
    return new Date(createBusinessTimestamp(targetDate, cleanTime, timezone));
}

/**
 * Calculate net worked hours from attendance logs per employee per business-local date.
 */
export function calculateAttendanceHoursByDate(
    logs: RawAttendanceLogRow[],
    timezone: string,
    nowIso: string
): Record<string, Record<string, number>> {
    const logsByEmpAndDate: Record<string, Record<string, RawAttendanceLogRow[]>> = {};

    for (const log of logs) {
        if (!log.employee_id || !log.timestamp) continue;
        const logDate = getDateInTimezone(log.timestamp, timezone);
        if (!logsByEmpAndDate[log.employee_id]) {
            logsByEmpAndDate[log.employee_id] = {};
        }
        if (!logsByEmpAndDate[log.employee_id][logDate]) {
            logsByEmpAndDate[log.employee_id][logDate] = [];
        }
        logsByEmpAndDate[log.employee_id][logDate].push(log);
    }

    const todayDate = getDateInTimezone(nowIso, timezone);
    const nowMs = Date.parse(nowIso);
    const hoursByEmpAndDate: Record<string, Record<string, number>> = {};

    for (const empId of Object.keys(logsByEmpAndDate)) {
        hoursByEmpAndDate[empId] = {};
        for (const date of Object.keys(logsByEmpAndDate[empId])) {
            const dayLogs = [...logsByEmpAndDate[empId][date]].sort(
                (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
            );

            let workedMs = 0;
            let breakMs = 0;
            let openIn: number | null = null;
            let openBreak: number | null = null;

            for (const log of dayLogs) {
                const ts = Date.parse(log.timestamp);
                if (log.event_type === 'CLOCK_IN') {
                    if (openIn !== null) {
                        workedMs += Math.max(0, ts - openIn);
                    }
                    openIn = ts;
                } else if (log.event_type === 'CLOCK_OUT' && openIn !== null) {
                    workedMs += Math.max(0, ts - openIn);
                    openIn = null;
                } else if (log.event_type === 'BREAK_START') {
                    openBreak = ts;
                } else if (log.event_type === 'BREAK_END' && openBreak !== null) {
                    breakMs += Math.max(0, ts - openBreak);
                    openBreak = null;
                }
            }

            // If an unclosed clock-in session remains
            if (openIn !== null) {
                if (date === todayDate) {
                    workedMs += Math.max(0, nowMs - openIn);
                } else {
                    // Past day missed clock-out: cap at 8h
                    workedMs += Math.min(8 * 3600000, Math.max(0, nowMs - openIn));
                }
            }

            const netHours = Math.max(0, (workedMs - breakMs) / 3600000);
            hoursByEmpAndDate[empId][date] = Number(netHours.toFixed(2));
        }
    }

    return hoursByEmpAndDate;
}

/**
 * Calculate scheduled hours per employee per shift date for published shifts.
 */
export function calculateShiftHoursByDate(
    shifts: RawShiftRow[],
    timezone: string
): Record<string, Record<string, number>> {
    const shiftHours: Record<string, Record<string, number>> = {};

    for (const s of shifts) {
        if (!s.employee_id || !s.start_time || !s.end_time) continue;
        if (s.shift_status && s.shift_status !== 'published') continue;

        const date = s.shift_date.slice(0, 10);
        const start = parseRosterInstant(date, s.start_time, timezone);
        const end = parseRosterInstant(date, s.end_time, timezone);

        if (!start || !end) continue;
        const diffHours = Math.max(0, (end.getTime() - start.getTime()) / 3600000);

        if (!shiftHours[s.employee_id]) shiftHours[s.employee_id] = {};
        shiftHours[s.employee_id][date] = (shiftHours[s.employee_id][date] || 0) + diffHours;
    }

    return shiftHours;
}

/**
 * Determine the effective pay rate for an employee on a given date string (YYYY-MM-DD).
 */
export function getEffectivePayRate(
    employeeRates: unknown,
    dateStr: string,
    defaultHourlyRate = 30
): number {
    const resolved = resolveRateForDate(employeeRates, dateStr);
    const rate = resolved.rate;
    const baseRate = Number(rate?.weekday_rate ?? 0);
    const hourly = baseRate > 0 ? baseRate : defaultHourlyRate;

    const [y, m, d] = dateStr.split('-').map(Number);
    const dateObj = new Date(Date.UTC(y, m - 1, d));
    const dayOfWeek = dateObj.getUTCDay(); // 0 = Sun, 6 = Sat

    if (dayOfWeek === 6) {
        return hourly * Number(rate?.saturday_multiplier ?? 1.25);
    } else if (dayOfWeek === 0) {
        return hourly * Number(rate?.sunday_multiplier ?? 1.5);
    }
    return hourly;
}

/**
 * Calculate daily labour cost and hours across dates, blending TimeSheet gross_pay
 * with live AttendanceLog and scheduled Shift estimations for ungenerated/pending dates.
 */
export function calculateDailyLabour(args: {
    dates: string[];
    timesheets: RawTimeSheetRow[];
    attendanceHoursByEmp: Record<string, Record<string, number>>;
    shiftHoursByEmp: Record<string, Record<string, number>>;
    employeeRateMap: Record<string, RateRow[]>;
    nowInBusiness: string;
    defaultHourlyRate?: number;
}): {
    labourByDate: Record<string, number>;
    hoursByDate: Record<string, number>;
} {
    const {
        dates,
        timesheets,
        attendanceHoursByEmp,
        shiftHoursByEmp,
        employeeRateMap,
        nowInBusiness,
        defaultHourlyRate = 30,
    } = args;

    // Index timesheets by date
    const timesheetsByDate: Record<string, RawTimeSheetRow[]> = {};
    for (const ts of timesheets) {
        if (!ts.date) continue;
        const d = ts.date.slice(0, 10);
        if (!timesheetsByDate[d]) timesheetsByDate[d] = [];
        timesheetsByDate[d].push(ts);
    }

    // Collect all employee IDs across attendance and shifts
    const allEmployeeIds = new Set<string>();
    for (const empId of Object.keys(attendanceHoursByEmp)) allEmployeeIds.add(empId);
    for (const empId of Object.keys(shiftHoursByEmp)) allEmployeeIds.add(empId);

    const labourByDate: Record<string, number> = {};
    const hoursByDate: Record<string, number> = {};

    for (const date of dates) {
        let dayLabour = 0;
        let dayHours = 0;
        const coveredEmployees = new Set<string>();

        const dayTimesheets = timesheetsByDate[date] || [];
        for (const ts of dayTimesheets) {
            const gross = Number(ts.gross_pay ?? 0);
            const actualH = Number(ts.actual_hours ?? 0);
            const rosteredH = Number(ts.rostered_hours ?? 0);
            const h = actualH > 0 ? actualH : (rosteredH > 0 ? rosteredH : 0);

            if (gross > 0) {
                dayLabour += gross;
                dayHours += h;
                if (ts.employee_id) coveredEmployees.add(ts.employee_id);
            }
        }

        // For employees without a positive finalized timesheet on this date:
        for (const empId of allEmployeeIds) {
            if (coveredEmployees.has(empId)) continue;

            const attH = attendanceHoursByEmp[empId]?.[date] || 0;
            const shiftH = shiftHoursByEmp[empId]?.[date] || 0;

            let empHours = 0;
            if (date === nowInBusiness) {
                // For today, take maximum of attendance hours logged so far and scheduled shift hours
                empHours = Math.max(attH, shiftH);
            } else if (date < nowInBusiness) {
                // For past dates: if they clocked in, use attendance hours. If no attendance, they were absent.
                empHours = attH > 0 ? attH : 0;
            } else {
                // Future dates: planned shift hours
                empHours = shiftH;
            }

            if (empHours > 0) {
                const rates = employeeRateMap[empId] || [];
                const effectiveRate = getEffectivePayRate(rates, date, defaultHourlyRate);
                const cost = empHours * effectiveRate;

                dayLabour += cost;
                dayHours += empHours;
            }
        }

        labourByDate[date] = Number(dayLabour.toFixed(2));
        hoursByDate[date] = Number(dayHours.toFixed(1));
    }

    return { labourByDate, hoursByDate };
}

/**
 * Calculate divide-by-zero protected labour percentage.
 */
export function calculateLabourPercentage(totalLabour: number, totalRevenue: number): number {
    if (totalRevenue <= 0) return 0;
    return Number(((totalLabour / totalRevenue) * 100).toFixed(1));
}

/**
 * Helper to sum metrics for standard periods (1 day, 7 days, 14 days, 30 days).
 */
export function calcPeriodMetrics(
    daysCount: number,
    labourByDate: Record<string, number>,
    salesByDate: Record<string, number>,
    hoursByDate: Record<string, number>,
    nowInBusiness: string
): PeriodMetricResult {
    let cost = 0;
    let rev = 0;
    let hours = 0;

    for (let i = 0; i < daysCount; i++) {
        const daysOffset = i - (daysCount - 1);
        const k = shiftDateKey(nowInBusiness, daysOffset);
        cost += labourByDate[k] || 0;
        rev += salesByDate[k] || 0;
        hours += hoursByDate[k] || 0;
    }

    cost = Number(cost.toFixed(2));
    rev = Number(rev.toFixed(2));
    hours = Number(hours.toFixed(1));

    return {
        cost,
        revenue: rev,
        hours,
        labour_percentage: calculateLabourPercentage(cost, rev),
    };
}

