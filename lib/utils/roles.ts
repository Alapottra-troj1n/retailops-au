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
