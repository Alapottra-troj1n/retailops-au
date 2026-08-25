/**
 * Generates a 3-letter abbreviation for a business name.
 * Priority: 
 * 1. 3-word initials (e.g., "Australia Payroll System" -> "APS")
 * 2. 2-word initials + first char of last (e.g., "Beaver Labs" -> "BLS"?) 
 *    Actually, let's keep it simple: 
 *    - 3+ words: take first char of first 3 words.
 *    - 1-2 words: take first 3 chars of the name (stripping spaces).
 */
export function generateBusinessPrefix(businessName: string): string {
    const words = businessName.trim().split(/\s+/).filter(w => w.length > 0);
    
    if (words.length >= 3) {
        return (words[0][0] + words[1][0] + words[2][0]).toUpperCase();
    }
    
    const cleanName = businessName.replace(/[^a-zA-Z]/g, '').toUpperCase();
    if (cleanName.length >= 3) {
        return cleanName.substring(0, 3);
    }
    
    return cleanName.padEnd(3, 'X');
}

/**
 * Pads a number to 4 digits for use in Employee IDs.
 */
export function formatEmpSuffix(num: number): string {
    return num.toString().padStart(4, '0');
}

/**
 * Helper to extract the numeric suffix from an ID like BVL1234
 */
export function getNumericSuffix(employeeId: string): number {
    const match = employeeId.match(/\d{4}$/);
    return match ? parseInt(match[0]) : 0;
}

/** Postgres unique_violation. An employee_id collision arrives as this. */
const UNIQUE_VIOLATION = '23505';

/**
 * The subset of the Supabase client this module needs — just `from`.
 *
 * Deliberately untyped past that point: spelling out the query-builder chain
 * made TypeScript walk the full generated database types on every call site and
 * give up with "Type instantiation is excessively deep". The chain used here is
 * three links long and covered by tests.
 */
type EmployeeIdClient = { from: (table: string) => any };

/**
 * True once the database allocator has failed in this process, so later calls
 * do not pay a failing round trip each time.
 */
let allocatorUnavailable = false;

/** Reset the allocator probe. Exists for tests. */
export function resetAllocatorProbe(): void {
    allocatorUnavailable = false;
}

/**
 * Ask Postgres for the next serial, or work it out by reading the table.
 *
 * `next_employee_serial` (migration 018) increments and returns in a single
 * statement, so two concurrent callers cannot be handed the same number — the
 * race is removed rather than retried. Until that migration is applied the old
 * read-the-maximum path still runs, which is why the retry loop above stays:
 * it is what makes the fallback survivable, and it costs nothing once the
 * allocator is answering.
 *
 * `attempt` only matters to the fallback, where it steps past ids this loop has
 * already had taken from under it so a burst walks forward instead of retrying
 * the same number until it runs out of attempts. The allocator hands out a
 * fresh number every call and needs no such nudge.
 */
async function allocateSerial(
    client: EmployeeIdClient,
    businessId: string,
    attempt: number
): Promise<number> {
    if (!allocatorUnavailable && typeof (client as any).rpc === 'function') {
        try {
            const { data, error } = await (client as any).rpc('next_employee_serial', {
                p_business_id: businessId,
            });

            if (error) throw new Error(error.message);
            if (typeof data === 'number' && data > 0) return data;

            throw new Error(`next_employee_serial returned ${JSON.stringify(data)}`);
        } catch (err) {
            allocatorUnavailable = true;
            console.error(
                '[employee-id] Falling back to reading the highest serial — ids are now ' +
                'allocated by check-then-act and rely on the retry loop. ' +
                `Has migration 018 been applied? ${err instanceof Error ? err.message : String(err)}`
            );
        }
    }

    const { data: allEmps } = await client
        .from('Employee')
        .select('employee_id')
        .eq('business_id', businessId);

    let maxSerial = 0;
    for (const e of allEmps || []) {
        const serial = getNumericSuffix(e.employee_id ?? '');
        if (serial > maxSerial) maxSerial = serial;
    }

    return maxSerial + 1 + attempt;
}

/**
 * Allocate the next employee_id for a business and insert the row under it,
 * retrying if someone else takes that id first.
 *
 * All three creation paths (add, invite, self-join) computed `max(serial) + 1`
 * from a full read of the table and inserted straight away. That is check-then-
 * act on a PRIMARY KEY: two people added at the same moment both read the same
 * maximum, both build the same id, and the second insert dies on
 * `employee_pkey` — surfacing as "Failed to create employee: duplicate key",
 * which reads like a bug in the form rather than "try again".
 *
 * Postgres is the authority here, so the collision is not prevented — it is
 * detected and retried against a freshly read maximum. `attempts` bounds that:
 * a genuine duplicate on some OTHER unique column (email, bank account number)
 * also raises 23505 and would otherwise retry forever, so the error is returned
 * unchanged once the id is not what is being complained about.
 */
export async function insertEmployeeWithGeneratedId(
    client: EmployeeIdClient,
    businessId: string,
    businessName: string | null | undefined,
    row: Record<string, unknown>,
    attempts = 5
): Promise<{ data: any; error: { code?: string; message: string } | null; employeeId: string | null }> {
    const prefix = businessName ? generateBusinessPrefix(businessName) : 'EMP';
    let lastError: { code?: string; message: string } | null = null;

    for (let attempt = 0; attempt < attempts; attempt++) {
        const serial = await allocateSerial(client, businessId, attempt);
        const employeeId = `${prefix}${formatEmpSuffix(serial)}`;

        const { data, error } = await client
            .from('Employee')
            .insert({ ...row, employee_id: employeeId, business_id: businessId })
            .select()
            .single();

        if (!error) return { data, error: null, employeeId };

        lastError = error;

        // Only an id collision is worth retrying. A duplicate email or bank
        // account number is the caller's problem and will never resolve itself.
        const isIdCollision =
            error.code === UNIQUE_VIOLATION &&
            (error.message.includes('employee_pkey') || error.message.includes('employee_id'));

        if (!isIdCollision) return { data: null, error, employeeId: null };
    }

    return { data: null, error: lastError, employeeId: null };
}

/**
 * Insert with the id the caller supplied, no allocation and no retry.
 *
 * Used when a caller hands over an id that is already in the business-prefixed
 * format — it is theirs, and quietly moving them to a different one would be
 * worse than telling them it is taken.
 */
export async function insertEmployeeExactly(
    client: EmployeeIdClient,
    businessId: string,
    employeeId: string,
    row: Record<string, unknown>
): Promise<{ data: any; error: { code?: string; message: string } | null; employeeId: string | null }> {
    const { data, error } = await client
        .from('Employee')
        .insert({ ...row, employee_id: employeeId, business_id: businessId })
        .select()
        .single();

    return { data, error, employeeId: error ? null : employeeId };
}

/**
 * Turn an insert failure into something an owner can act on.
 *
 * Employee carries four unique constraints, and Postgres reports all of them
 * with the same code and a message naming the internal constraint. Handing that
 * to the form ("duplicate key value violates unique constraint
 * Employee_email_key") tells the person nothing about which field to change.
 *
 * Note `employee_bank_account_number_key`: bank details were previously
 * hardcoded to null on create, so that constraint could never fire. Now that
 * they are actually stored, two staff sharing a joint account will hit it.
 */
export function describeEmployeeInsertError(
    error: { code?: string; message: string } | null
): string {
    if (!error) return 'Failed to create employee. Please try again.';

    if (error.code === UNIQUE_VIOLATION) {
        if (error.message.includes('email')) {
            return 'An employee with this email address already exists.';
        }
        if (error.message.includes('bank_account_number')) {
            return 'That bank account number is already recorded against another employee.';
        }
        if (error.message.includes('user_id')) {
            return 'That login account is already linked to another employee.';
        }
        if (error.message.includes('employee_pkey') || error.message.includes('employee_id')) {
            return 'Could not allocate an employee ID — too many staff were added at once. Please try again.';
        }
    }

    return `Failed to create employee: ${error.message}`;
}
