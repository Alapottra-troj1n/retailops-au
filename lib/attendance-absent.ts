import { getDateInTimezone } from '@/lib/timezone-utils';

export interface AbsentShiftInput {
    shift_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_status: string;
    shift_type?: string;
    Employee?: {
        first_name: string;
        last_name: string;
        role_title?: string;
    } | null;
    Roster?: any;
    ShiftChecklistItem?: any[];
}

export interface AttendedRecordLookup {
    employee_id: string;
    date: string;
    first_in?: string | null;
    last_out?: string | null;
    is_absent?: boolean;
    sessions?: any[];
}

export interface AbsentAttendanceRecord {
    id: string;
    employee_id: string;
    Employee: {
        first_name: string;
        last_name: string;
        role_title: string;
    } | null;
    date: string;
    searchDate?: string;
    first_in: null;
    last_out: null;
    sessions: any[];
    total_hours: number;
    total_break_minutes: number;
    rostered_minutes: number;
    is_manual: boolean;
    device_info: string;
    override_reason?: string;
    raw_logs: any[];
    is_absent: true;
    status: 'absent';
    shift: AbsentShiftInput;
}

export interface IdentifyAbsentOptions {
    /** Grace period in minutes after shift start to consider absent while still on the current day. If omitted, uses shift end time. */
    gracePeriodMinutes?: number;
}

/**
 * Checks whether an employee has an attended session matching a scheduled shift.
 */
export function hasMatchingAttendance(
    shift: AbsentShiftInput,
    localShiftDate: string,
    attendedRecords: AttendedRecordLookup[],
    timezone: string
): boolean {
    if (!shift.employee_id) return false;

    const shiftStartMs = new Date(shift.start_time).getTime();
    const shiftEndMs = new Date(shift.end_time).getTime();
    const twoHoursMs = 2 * 60 * 60 * 1000;

    return attendedRecords.some((record) => {
        if (record.employee_id !== shift.employee_id) return false;
        if (record.is_absent) return false;

        // 1. Direct date match (same local calendar date)
        if (record.date === localShiftDate) {
            return (record.first_in !== null && record.first_in !== undefined) ||
                   (record.sessions && record.sessions.length > 0);
        }

        // 2. Proximity match for cross-midnight or timezone shifts
        if (record.first_in) {
            const clockInMs = new Date(record.first_in).getTime();
            if (clockInMs >= shiftStartMs - twoHoursMs && clockInMs <= shiftEndMs) {
                return true;
            }
        }

        return false;
    });
}

/**
 * Evaluates published shifts against recorded attendance logs to identify absent shifts.
 * 
 * Rules:
 * 1. Only published shifts assigned to an employee are evaluated.
 * 2. If the employee clocked in/out for the shift, they are not absent.
 * 3. Shifts in the past (before today in business timezone) with no punch are Absent.
 * 4. Shifts today with no punch are Absent if the shift has already ended (or exceeded grace period).
 * 5. Shifts in the future are Scheduled / Upcoming (never Absent).
 */
export function identifyAbsentShifts(
    shifts: AbsentShiftInput[],
    attendedRecords: AttendedRecordLookup[],
    timezone: string,
    now: Date = new Date(),
    options?: IdentifyAbsentOptions
): AbsentAttendanceRecord[] {
    if (!shifts || shifts.length === 0) return [];

    const currentLocalDate = getDateInTimezone(now.toISOString(), timezone);
    const absentRecords: AbsentAttendanceRecord[] = [];

    for (const shift of shifts) {
        // Skip unassigned or non-published shifts
        if (!shift.employee_id || shift.shift_status !== 'published') continue;
        if (!shift.start_time || !shift.end_time) continue;

        // Determine local calendar date of the shift
        const localShiftDate = shift.shift_date
            ? shift.shift_date.split('T')[0]
            : getDateInTimezone(shift.start_time, timezone);

        // Calculate shift duration in minutes
        const start = new Date(shift.start_time);
        const end = new Date(shift.end_time);
        const diffMinutes = Math.max(0, Math.round((end.getTime() - start.getTime()) / (1000 * 60)));

        // Determine if the shift timing qualifies for absent evaluation
        const isPastDate = localShiftDate < currentLocalDate;
        const isToday = localShiftDate === currentLocalDate;

        let isTimePassed = false;
        if (isPastDate) {
            isTimePassed = true;
        } else if (isToday) {
            if (options?.gracePeriodMinutes !== undefined) {
                const graceDeadline = start.getTime() + options.gracePeriodMinutes * 60 * 1000;
                isTimePassed = now.getTime() >= graceDeadline;
            } else {
                // Default: absent once the shift has ended
                isTimePassed = now.getTime() >= end.getTime();
            }
        }

        // Future shifts are not absent
        if (!isTimePassed) continue;

        // Check if employee has any matching clock-in / session
        const hasClocked = hasMatchingAttendance(shift, localShiftDate, attendedRecords, timezone);
        if (hasClocked) continue;

        // Create the synthesized Absent Attendance record
        absentRecords.push({
            id: `absent_${shift.shift_id}`,
            employee_id: shift.employee_id,
            Employee: shift.Employee
                ? {
                    first_name: shift.Employee.first_name,
                    last_name: shift.Employee.last_name,
                    role_title: shift.Employee.role_title || '',
                }
                : null,
            date: localShiftDate,
            searchDate: localShiftDate,
            first_in: null,
            last_out: null,
            sessions: [],
            total_hours: 0,
            total_break_minutes: 0,
            rostered_minutes: diffMinutes,
            is_manual: false,
            device_info: 'No punch recorded',
            override_reason: 'Rostered shift — employee did not clock in or out',
            raw_logs: [],
            is_absent: true,
            status: 'absent',
            shift: shift,
        });
    }

    return absentRecords;
}

/**
 * Merges attended records with synthesized absent records and sorts them descending by date.
 */
export function mergeAttendanceWithAbsences<T extends { date: string; first_in?: string | null; Employee?: any }>(
    attended: T[],
    absent: AbsentAttendanceRecord[]
): Array<T | AbsentAttendanceRecord> {
    const combined: Array<T | AbsentAttendanceRecord> = [...attended, ...absent];

    return combined.sort((a, b) => {
        const timeA = new Date(a.first_in || a.date).getTime();
        const timeB = new Date(b.first_in || b.date).getTime();
        if (timeB !== timeA) return timeB - timeA;
        const nameA = `${a.Employee?.first_name || ''} ${a.Employee?.last_name || ''}`;
        const nameB = `${b.Employee?.first_name || ''} ${b.Employee?.last_name || ''}`;
        return nameA.localeCompare(nameB);
    });
}
