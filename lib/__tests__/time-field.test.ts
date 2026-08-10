import { describe, it, expect } from 'vitest';

/**
 * Tests for the 24-hour time field's normalisation.
 *
 * This replaced <input type="time">, which renders in the BROWSER's locale — an
 * en-US machine shows an AM/PM picker and no HTML, CSS or `lang` setting can
 * force 24-hour. Since the mask is now ours, so is the risk: a wrong rule here
 * silently files a visit at the wrong time rather than failing loudly.
 */

import {
    TIME_OPTIONS,
    buildTimeOptions,
    isValidTimeString,
    normaliseTimeDigits,
} from '@/components/ui/time-field';

describe('normaliseTimeDigits', () => {
    it('treats a lone digit as an hour', () => {
        expect(normaliseTimeDigits('9')).toBe('09:00');
        expect(normaliseTimeDigits('0')).toBe('00:00');
    });

    it('treats two digits as an hour', () => {
        expect(normaliseTimeDigits('14')).toBe('14:00');
        expect(normaliseTimeDigits('07')).toBe('07:00');
    });

    it('reads a third digit as the TENS of the minute', () => {
        // "143" is how people abbreviate 14:30 — not 14:03.
        expect(normaliseTimeDigits('143')).toBe('14:30');
        expect(normaliseTimeDigits('091')).toBe('09:10');
    });

    it('takes four digits as written', () => {
        expect(normaliseTimeDigits('1430')).toBe('14:30');
        expect(normaliseTimeDigits('0005')).toBe('00:05');
        expect(normaliseTimeDigits('2359')).toBe('23:59');
    });

    it('clamps an impossible clock value rather than storing it', () => {
        expect(normaliseTimeDigits('25')).toBe('23:00');
        expect(normaliseTimeDigits('9975')).toBe('23:59');
        expect(normaliseTimeDigits('1275')).toBe('12:59');
    });

    it('returns empty for empty input', () => {
        expect(normaliseTimeDigits('')).toBe('');
    });

    it('always produces a zero-padded HH:mm', () => {
        for (const digits of ['0', '5', '12', '123', '1234']) {
            expect(normaliseTimeDigits(digits)).toMatch(/^\d{2}:\d{2}$/);
        }
    });
});

describe('TIME_OPTIONS', () => {
    it('is a 15-minute grid across 24 hours', () => {
        expect(TIME_OPTIONS).toHaveLength(96);
        expect(TIME_OPTIONS[0]).toBe('00:00');
        expect(TIME_OPTIONS[1]).toBe('00:15');
        expect(TIME_OPTIONS.at(-1)).toBe('23:45');
    });

    it('is 24-hour and zero-padded throughout', () => {
        for (const t of TIME_OPTIONS) expect(isValidTimeString(t)).toBe(true);
    });
});

describe('isValidTimeString', () => {
    it('accepts a real 24-hour clock value', () => {
        for (const t of ['00:00', '09:05', '14:30', '23:59']) {
            expect(isValidTimeString(t)).toBe(true);
        }
    });

    it('rejects anything else', () => {
        for (const t of ['24:00', '9:05', '14:60', '2:30 PM', '1430', '']) {
            expect(isValidTimeString(t)).toBe(false);
        }
    });
});

describe('buildTimeOptions', () => {
    it('offers the whole grid when nothing is typed', () => {
        expect(buildTimeOptions('', '')).toHaveLength(96);
    });

    it('filters by the typed term', () => {
        const options = buildTimeOptions('14:', '');
        expect(options).toEqual(['14:00', '14:15', '14:30', '14:45']);
    });

    it('matches digits typed without the colon', () => {
        expect(buildTimeOptions('1430', '')).toContain('14:30');
    });

    /**
     * The roster picker's flaw: it lists only 15-minute increments, so an
     * off-grid value shows in the trigger but matches no option and cannot be
     * re-selected. A visitor register needs the real arrival minute.
     */
    it('offers an exact off-grid time that was typed', () => {
        const options = buildTimeOptions('1437', '');
        expect(options[0]).toBe('14:37');
    });

    it('keeps an off-grid CURRENT value visible so it stays highlightable', () => {
        expect(buildTimeOptions('', '09:07')).toContain('09:07');
    });

    it('does not duplicate a value that is already on the grid', () => {
        const options = buildTimeOptions('', '09:15');
        expect(options.filter(t => t === '09:15')).toHaveLength(1);
    });

    it('returns nothing for a term that cannot be a time', () => {
        expect(buildTimeOptions('99:99', '')).toHaveLength(0);
    });
});
