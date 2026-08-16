import type { SupabaseClient, User } from '@supabase/supabase-js';

const PER_PAGE = 1000;
const MAX_PAGES = 20;

/**
 * Look up an auth user by email address.
 *
 * `auth.admin.listUsers()` defaults to 50 users per page, so calling it without
 * arguments silently stops finding people once a project passes 50 accounts.
 * This pages through until the address is found or the list is exhausted.
 */
export async function findAuthUserByEmail(
    adminClient: SupabaseClient<any, any, any>,
    email: string
): Promise<User | null> {
    const target = email.trim().toLowerCase();

    for (let page = 1; page <= MAX_PAGES; page++) {
        const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: PER_PAGE });
        if (error) {
            throw new Error(error.message);
        }

        const found = data.users.find((u) => u.email?.toLowerCase() === target);
        if (found) return found;

        if (data.users.length < PER_PAGE) return null;
    }

    console.warn(`[findAuthUserByEmail] Gave up after ${MAX_PAGES * PER_PAGE} users looking for ${target}`);
    return null;
}
