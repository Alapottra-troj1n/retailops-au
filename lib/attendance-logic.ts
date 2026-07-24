import { EventType } from '@/types/database';
import { getDateInTimezone } from './timezone-utils';

/**
 * Determines the next logical attendance action for a "Toggle" system.
 * 
 * Logic with Breaks:
 * - No previous logs? -> CLOCK_IN
 * - Last log was > 14 hours ago AND on a different day? -> CLOCK_IN (assumes new shift)
 * - Last log was CLOCK_OUT? -> CLOCK_IN
 * - Last log was CLOCK_IN? -> CLOCK_OUT (default toggle)
 * - Last log was BREAK_START? -> BREAK_END
 * 
 * @param lastLog The last log entry (nullable).
 * @param currentTime Current timestamp (for reset logic).
 * @param timezone The business timezone to compare dates.
 * @returns The EventType that should be recorded.
 */
export function getNextAttendanceEvent(
    lastLog: { event_type: EventType; timestamp: string } | null,
    currentTime: string = new Date().toISOString(),
    timezone: string = 'Australia/Sydney'
): EventType {
    if (!lastLog) return 'CLOCK_IN';

    const lastTime = new Date(lastLog.timestamp).getTime();
    const now = new Date(currentTime).getTime();
    const hoursSinceLast = (now - lastTime) / (1000 * 60 * 60);

    // Get the local calendar dates (YYYY-MM-DD) in the business timezone
    const lastLocalDate = getDateInTimezone(lastLog.timestamp, timezone);
    const currentLocalDate = getDateInTimezone(currentTime, timezone);

    // If the last action was CLOCK_IN (or any state that is not CLOCK_OUT),
    // and it is a different calendar day, AND it has been more than 14 hours,
    // automatically reset to CLOCK_IN to start a fresh day's shift.
    if (
        lastLog.event_type !== 'CLOCK_OUT' &&
        lastLocalDate !== currentLocalDate &&
        hoursSinceLast > 14
    ) {
        return 'CLOCK_IN';
    }

    // State machine logic
    if (lastLog.event_type === 'CLOCK_IN') return 'CLOCK_OUT';
    if (lastLog.event_type === 'BREAK_START') return 'BREAK_END';
    if (lastLog.event_type === 'BREAK_END') return 'CLOCK_OUT';
    
    // If the last thing they did was CLOCK_OUT, they must CLOCK_IN next.
    return 'CLOCK_IN';
}

/**
 * Returns the list of actions available for a kiosk UI based on current state.
 */
export function getAvailableActions(
    lastLog: { event_type: EventType; timestamp: string } | null,
    timezone: string = 'Australia/Sydney'
): { type: EventType; label: string; variant: 'default' | 'outline' | 'destructive' }[] {
    // 1. No history? Always Clock In.
    if (!lastLog) {
        return [{ type: 'CLOCK_IN', label: 'Clock In', variant: 'default' }];
    }

    const lastTime = new Date(lastLog.timestamp).getTime();
    const now = Date.now();
    const hoursSinceLast = (now - lastTime) / (1000 * 60 * 60);

    const lastLocalDate = getDateInTimezone(lastLog.timestamp, timezone);
    const currentLocalDate = getDateInTimezone(new Date().toISOString(), timezone);

    // 2. Logic for when they are currently CLOCKED OUT
    if (lastLog.event_type === 'CLOCK_OUT') {
        return [{ type: 'CLOCK_IN', label: 'Clock In', variant: 'default' }];
    }

    // 3. Logic for when they are currently CLOCKED IN or on BREAK
    // If they forgot to clock out (different day AND hoursSinceLast > 14), offer Clock In.
    if (
        lastLocalDate !== currentLocalDate &&
        hoursSinceLast > 14
    ) {
        return [{ type: 'CLOCK_IN', label: 'Clock In (New Shift)', variant: 'default' }];
    }

    if (lastLog.event_type === 'CLOCK_IN' || lastLog.event_type === 'BREAK_END') {
        return [
            { type: 'CLOCK_OUT', label: 'Clock Out', variant: 'destructive' },
            { type: 'BREAK_START', label: 'Take Break', variant: 'outline' }
        ];
    }

    if (lastLog.event_type === 'BREAK_START') {
        return [
            { type: 'CLOCK_OUT', label: 'Clock Out', variant: 'destructive' },
            { type: 'BREAK_END', label: 'Resume Work', variant: 'default' }
        ];
    }

    return [{ type: 'CLOCK_IN', label: 'Clock In', variant: 'default' }];
}

/**
 * Validates if an attendance event transition is allowed (for manual entries).
 */
export function validateAttendanceTransition(
    lastLog: { event_type: EventType; timestamp: string } | null,
    newEventType: EventType,
    currentTime: string = new Date().toISOString()
): string | null {
    const lastTime = lastLog?.timestamp ? new Date(lastLog.timestamp).getTime() : 0;
    const now = new Date(currentTime).getTime();
    const secondsSinceLast = (now - lastTime) / 1000;

    // Throttle duplicate actions within 1 minute
    if (lastLog?.event_type === newEventType && secondsSinceLast < 60) {
        return `Already ${newEventType.toLowerCase().replace('_', ' ')}ed recently.`;
    }

    return null;
}
