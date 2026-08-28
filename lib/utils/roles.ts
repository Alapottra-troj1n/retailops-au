import { normalisePermissions, slugify, isValidSlug, RESERVED_SLUGS } from '@/lib/permissions/modules';

/**
 * Validation for owner-submitted custom roles.
 *
 * Hand-rolled rather than schema-based because this repo has no zod — see the
 * same note at lib/utils/docket.ts:4.
 *
 * WHY THIS IS NOT IN THE ROUTE
 *   It used to be exported from app/api/roles/route.ts, with the `[id]` route
 *   importing it from there. Next.js allows a route module to export only the
 *   HTTP verbs and its own config keys (`dynamic`, `revalidate`, `runtime`, …)
 *   and fails the production build on anything else:
 *
 *     Type error: Route "app/api/roles/route.ts" does not match the required
 *     types of a Next.js Route. "validateRolePayload" is not a valid Route
 *     export field.
 *
 *   `next dev` does not run that check, so it only ever surfaced on deploy.
 *   Shared logic between two routes belongs in lib/ regardless — importing it
 *   across route files also drags one route's whole module graph into the
 *   other's bundle.
 */

/** Owner-supplied role names are shown in dropdowns and headers. */
export const MAX_NAME_LENGTH = 60;
export const MAX_DESCRIPTION_LENGTH = 200;

export interface ValidatedRole {
    name: string;
    slug: string;
    description: string | null;
    permissions: Record<string, string>;
}

/**
 * Validate an owner-submitted role payload.
 *
 * Returns an error string, or the cleaned values ready to write.
 */
export function validateRolePayload(body: any): { error: string } | ValidatedRole {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return { error: 'Role name is required' };
    if (name.length > MAX_NAME_LENGTH) {
        return { error: `Role name must be ${MAX_NAME_LENGTH} characters or fewer` };
    }

    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (description.length > MAX_DESCRIPTION_LENGTH) {
        return { error: `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer` };
    }

    const { permissions, unknownModules, forbiddenModules, invalidLevels } =
        normalisePermissions(body.permissions);

    // Reject rather than silently drop: an owner who ticked something and was
    // told "saved" must not later discover it was never stored.
    if (unknownModules.length) {
        return { error: `Unknown module(s): ${unknownModules.join(', ')}` };
    }
    if (forbiddenModules.length) {
        return { error: `These modules cannot be granted to a custom role: ${forbiddenModules.join(', ')}` };
    }
    if (invalidLevels.length) {
        return { error: `Invalid access level — must be none, read or write. Got ${invalidLevels.join('; ')}` };
    }

    // The form refuses to submit an empty matrix; the API has to agree, or a
    // direct caller can store a role that resolves to no modules at all. Anyone
    // holding it signs in to a shell with nothing in the sidebar and no way to
    // tell that from a permissions failure.
    if (Object.keys(permissions).length === 0) {
        return { error: 'Grant at least one module — a role with no modules cannot open anything' };
    }

    // The slug is the first segment of this role's URLs, so a name that reduces
    // to nothing ("!!!") or to a real route ("Owner", "API") has to be refused
    // here — the alternative is a role whose pages are shadowed by a route that
    // already exists, which looks like a permissions bug rather than a naming one.
    const slug = slugify(name);
    if (!slug) {
        return { error: 'Give the role a name containing at least one letter or number' };
    }
    if (RESERVED_SLUGS.has(slug)) {
        return { error: `"${name}" can't be used — it collides with a reserved address (/${slug}). Try a different name.` };
    }
    if (!isValidSlug(slug)) {
        return { error: `"${name}" can't be turned into a web address. Try a different name.` };
    }

    return { name, slug, description: description || null, permissions };
}

export interface ExistingRole {
    role_id: string;
    name: string | null;
    slug: string | null;
}

/**
 * The active role a candidate would collide with, or null.
 *
 * WHY THIS IS DONE IN JS AND NOT IN THE QUERY
 *   Both routes used to ask PostgREST for
 *   `.or("name.ilike." + name + ",slug.eq." + slug)`. That filter is assembled by
 *   string concatenation into a comma-separated grammar, so:
 *
 *     - "Chef, Head" truncated the filter at the comma. The check matched
 *       nothing, and only the unique index stopped the duplicate — reporting a
 *       different error than the one written for it.
 *     - "Head%" was passed to `ilike` with the `%` intact, so it matched the
 *       unrelated existing role "Head chef" and a perfectly legal name was
 *       rejected as a duplicate.
 *
 *   A business has a handful of roles, so comparing them here costs nothing and
 *   removes the whole class of problem rather than escaping around it.
 *
 * Name comparison is case- and whitespace-insensitive to match the partial
 * unique index on (business_id, lower(name)); the slug check catches two
 * different names that reduce to the same web address.
 */
export function findRoleClash(
    existing: ExistingRole[] | null | undefined,
    candidate: { name: string; slug: string },
    excludeRoleId?: string | null
): ExistingRole | null {
    const name = candidate.name.trim().toLowerCase();
    return (
        (existing ?? []).find(
            (role) =>
                role.role_id !== excludeRoleId &&
                ((role.name ?? '').trim().toLowerCase() === name || role.slug === candidate.slug)
        ) ?? null
    );
}

/** The message for a clash, naming whichever of the two rules it broke. */
export function roleClashMessage(clash: ExistingRole, candidate: { name: string; slug: string }): string {
    const sameName = (clash.name ?? '').trim().toLowerCase() === candidate.name.trim().toLowerCase();
    return sameName
        ? `A role named "${clash.name}" already exists`
        : `"${candidate.name}" would use the same address (/${candidate.slug}) as "${clash.name}"`;
}
