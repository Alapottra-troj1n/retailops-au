import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Guard: a column that records "who did this" must reference auth.users(id),
 * never "User"(user_id).
 *
 * Plain employees sign in but have no "User" row (they live in "Employee"
 * only, lib/auth.ts). On 2026-11-06 every staff Sales Entry submit failed
 * with ShiftSale_reviewed_by_fkey for exactly this reason (migration 056
 * re-pointed the four columns staff write). This test stops a new migration
 * bringing it back.
 *
 * A column only owners/managers/supervisors/custom roles ever write may still
 * reference "User": put `-- user-fk-ok: <why>` on the same line.
 */

const MIGRATIONS = join(process.cwd(), 'migrations');
/** Migrations written before the rule; 056 fixed the ones staff can reach. */
const LAST_BEFORE_RULE = 56;

describe('migrations: no new references to "User"(user_id)', () => {
    it('every migration after 056 points person columns at auth.users', () => {
        const offenders: string[] = [];
        for (const file of readdirSync(MIGRATIONS).filter((f) => /^\d{3}_.*\.sql$/.test(f))) {
            if (Number(file.slice(0, 3)) <= LAST_BEFORE_RULE) continue;
            readFileSync(join(MIGRATIONS, file), 'utf8').split('\n').forEach((line, i) => {
                const code = line.replace(/--.*$/, (c) => (c.includes('user-fk-ok') ? c : ''));
                if (/REFERENCES\s+(public\.)?"User"\s*\(\s*user_id\s*\)/i.test(code) && !code.includes('user-fk-ok')) {
                    offenders.push(`${file}:${i + 1}: ${line.trim()}`);
                }
            });
        }
        expect(offenders, `Use REFERENCES auth.users(id) — staff have no "User" row:\n${offenders.join('\n')}`).toEqual([]);
    });
});
