import { describe, it, expect } from 'vitest';
import { requiredXeroRates, findMatchingXeroRate } from '@/lib/xero-setup';

/**
 * Tests for the Xero setup guide's derivation.
 *
 * The guide tells an owner which earnings rates to create in Xero and which
 * existing rate already satisfies each one. Both answers feed a configuration
 * that decides what people are paid, and neither fails loudly when wrong: Xero
 * computes `ordinary rate x multiplier`, so a wrong multiplier produces a
 * plausible payslip carrying the wrong number.
 */

const RATES = (over: Partial<Record<string, number>> = {}) => ({
    saturday_multiplier: 1.25,
    sunday_multiplier: 1.5,
    public_holiday_multiplier: 2.5,
    ...over,
});

describe('what a business needs to create', () => {
    it('reads the multipliers from the business rate history, not from defaults', () => {
        const required = requiredXeroRates([RATES({ saturday_multiplier: 1.3 })]);
        const saturday = required.find((r) => r.rate_type === 'saturday')!;

        // 1.3, not the 1.25 an award-agnostic default would assume.
        expect(saturday.multiplier).toBe(1.3);
    });

    it('falls back to standard multipliers only when there is no rate history', () => {
        const required = requiredXeroRates([]);

        expect(required.find((r) => r.rate_type === 'saturday')!.multiplier).toBe(1.25);
        expect(required.find((r) => r.rate_type === 'sunday')!.multiplier).toBe(1.5);
        expect(required.find((r) => r.rate_type === 'public Holiday')!.multiplier).toBe(2.5);
    });

    it('treats weekday as the ordinary rate, with no multiplier', () => {
        const weekday = requiredXeroRates([RATES()]).find((r) => r.rate_type === 'weekday')!;

        expect(weekday.multiplier).toBeNull();
        expect(weekday.xero_rate_type).toBe('RATEPERUNIT');
    });

    it('puts every rate in the Ordinary Time Earnings category so super accrues', () => {
        for (const r of requiredXeroRates([RATES()])) {
            expect(r.earnings_category).toBe('Ordinary Time Earnings');
        }
    });

    /**
     * A Xero earnings rate is organisation-wide and holds ONE multiplier, while
     * ours are per employee. Two employees on different Saturday loadings cannot
     * both be expressed, and the mapping stores one rate per type — so whichever
     * is created, somebody is paid the other's figure.
     */
    it('flags employees who do not share a multiplier instead of picking one', () => {
        const required = requiredXeroRates([
            RATES({ saturday_multiplier: 1.25 }),
            RATES({ saturday_multiplier: 1.3 }),
        ]);
        const saturday = required.find((r) => r.rate_type === 'saturday')!;

        expect(saturday.conflicting_multipliers).toEqual([1.25, 1.3]);
    });

    it('does not flag a conflict when everyone agrees', () => {
        const required = requiredXeroRates([RATES(), RATES(), RATES()]);

        for (const r of required) expect(r.conflicting_multipliers).toEqual([]);
    });

    it('keeps a deliberate zero multiplier rather than replacing it with a default', () => {
        const required = requiredXeroRates([RATES({ saturday_multiplier: 0 })]);

        expect(required.find((r) => r.rate_type === 'saturday')!.multiplier).toBe(0);
    });
});

describe('matching an existing Xero rate', () => {
    const SATURDAY = {
        earnings_rate_id: 'sat-guid',
        name: 'Weekend Loading',
        rate_type: 'MULTIPLE',
        multiplier: 1.25,
        earnings_type: 'ORDINARYTIMEEARNINGS',
    };
    const ORDINARY = {
        earnings_rate_id: 'ord-guid',
        name: 'Ordinary Hours',
        rate_type: 'RATEPERUNIT',
        earnings_type: 'ORDINARYTIMEEARNINGS',
    };

    const requirementFor = (rateType: string) =>
        requiredXeroRates([RATES()]).find((r) => r.rate_type === rateType)!;

    it('matches on the multiplier even when the name is nothing like ours', () => {
        const match = findMatchingXeroRate(requirementFor('saturday'), [ORDINARY, SATURDAY]);

        expect(match?.earnings_rate_id).toBe('sat-guid');
    });

    /**
     * The dangerous case. A rate NAMED "Saturday" carrying 1.5 would pay 20%
     * over on every Saturday hour, and nothing would error. Name matching must
     * never win over the number.
     */
    it('refuses a same-named rate whose multiplier disagrees', () => {
        const misnamed = { ...SATURDAY, earnings_rate_id: 'wrong-guid', name: 'Saturday', multiplier: 1.5 };

        const match = findMatchingXeroRate(requirementFor('saturday'), [misnamed]);

        expect(match).toBeNull();
    });

    it('does not match a rate that is exempt from super', () => {
        const overtime = { ...SATURDAY, earnings_rate_id: 'ot-guid', earnings_type: 'OVERTIMEEARNINGS' };

        expect(findMatchingXeroRate(requirementFor('saturday'), [overtime])).toBeNull();
    });

    it('matches weekday on shape, since its dollar value comes from the pay template', () => {
        const match = findMatchingXeroRate(requirementFor('weekday'), [SATURDAY, ORDINARY]);

        expect(match?.earnings_rate_id).toBe('ord-guid');
    });

    it('returns null when the tenant has nothing suitable', () => {
        expect(findMatchingXeroRate(requirementFor('sunday'), [ORDINARY])).toBeNull();
    });
});
