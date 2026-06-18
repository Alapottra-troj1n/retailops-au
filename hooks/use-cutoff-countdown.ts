import { useState, useEffect } from 'react';

export type CutoffStatus = 'safe' | 'warning' | 'urgent' | 'passed' | 'unknown';

export interface CutoffCountdown {
    label: string;      // e.g. "1h 45m left", "Cut-off passed", "N/A"
    status: CutoffStatus;
    minutesLeft: number | null;
}

/**
 * Returns a live countdown to a supplier cut-off time (HH:MM:SS or HH:MM format).
 * Updates every 60 seconds.
 *
 * Status thresholds:
 *   safe    — more than 120 minutes away
 *   warning — 31–120 minutes away
 *   urgent  — 0–30 minutes away (pulses red in UI)
 *   passed  — cut-off time has already passed
 *   unknown — no cutoff_time set
 */
export function useCutoffCountdown(cutoffTime: string | null | undefined): CutoffCountdown {
    const [now, setNow] = useState(() => new Date());

    useEffect(() => {
        if (!cutoffTime) return;
        const timer = setInterval(() => setNow(new Date()), 60_000);
        return () => clearInterval(timer);
    }, [cutoffTime]);

    if (!cutoffTime) {
        return { label: 'No cutoff', status: 'unknown', minutesLeft: null };
    }

    // Parse HH:MM or HH:MM:SS
    const parts = cutoffTime.split(':');
    const cutoffHour   = parseInt(parts[0] ?? '0', 10);
    const cutoffMinute = parseInt(parts[1] ?? '0', 10);

    // Build today's cutoff as a Date in local time
    const cutoffDate = new Date(now);
    cutoffDate.setHours(cutoffHour, cutoffMinute, 0, 0);

    const diffMs     = cutoffDate.getTime() - now.getTime();
    const diffMinutes = Math.floor(diffMs / 60_000);

    if (diffMinutes < 0) {
        return { label: 'Cut-off passed', status: 'passed', minutesLeft: diffMinutes };
    }

    const hours   = Math.floor(diffMinutes / 60);
    const minutes = diffMinutes % 60;

    let label: string;
    if (hours > 0) {
        label = `${hours}h ${minutes}m left`;
    } else {
        label = `${minutes}m left`;
    }

    let status: CutoffStatus;
    if (diffMinutes > 120) {
        status = 'safe';
    } else if (diffMinutes > 30) {
        status = 'warning';
    } else {
        status = 'urgent';
    }

    return { label, status, minutesLeft: diffMinutes };
}
