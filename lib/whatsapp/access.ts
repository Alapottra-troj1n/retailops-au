/**
 * Who may use the WhatsApp assistant, and what it may show them.
 *
 * OWNERS ONLY (decided 2026-11-10)
 *   The assistant is an owner's tool. Managers, supervisors, staff and custom
 *   roles cannot link a number or get answers, whatever their permissions.
 *   The owner's one switch turns it on for their business.
 *
 * THE ASSISTANT IS THE PERSON, NEVER MORE
 *   It answers as the linked user, through the same role and permission
 *   matrix the app uses (lib/permissions). A staff member's assistant sees
 *   that staff member's shifts and tasks; it cannot see a colleague's hours,
 *   contact details or pay, because the app would not show them either.
 *
 * WHAT IS NEVER AVAILABLE OVER WHATSAPP, FOR ANYONE
 *   Payroll, pay rates, TFN, bank details, Xero, settings, roles and the audit
 *   log. A phone left on a bar is not the place for them. No tool reads them,
 *   so no prompt can reach them.
 *
 * The pure rules come first and are client-safe (the settings card uses
 * them). loadActor needs the admin client and is server-only.
 */

import type { AuthUser } from '@/lib/auth';
import { ACCESS_LEVEL_LABELS, hasApiAccess, type AccessLevel, type AccessNeed } from '@/lib/permissions/modules';

// ── Owner settings (migrations 053, 059) ────────────────────────────────────

/**
 * What the owner lets the assistant do, per module (migrations 059, 060).
 *
 * The SAME four-level scale as Custom Roles (lib/permissions ACCESS_LEVEL_LABELS)
 * so an owner reads it the way they already read the role matrix:
 *
 *   none   No access    — the assistant will not touch the module
 *   read   View only    — look things up
 *   edit   Add & edit   — also make changes (always confirmed with YES first)
 *   write  Full access  — also delete
 *
 * Each module has a CEILING: the highest level that means anything to an
 * assistant. Every module now goes to Full access (2026-11-18, the owner's
 * call: "all decisions are up to the owner"). Sales changes go through the
 * owner's own Sales approval functions, always confirmed first.
 * Payroll, pay rates, TFN, bank details and settings are not modules here at
 * all: no tool reads or writes them.
 */
export const ASSISTANT_MODULES = [
    {
        key: 'roster',
        label: 'Roster',
        ceiling: 'write',
        levels: { read: 'See who is working when, drafts included.', edit: 'Add, change, assign and publish shifts.', write: 'Also delete shifts.' },
    },
    {
        key: 'attendance',
        label: 'Attendance',
        ceiling: 'write',
        levels: { read: 'See who has clocked in or out.', edit: 'Correct a clock-in or clock-out, with a reason.', write: 'Also delete a clock entry.' },
    },
    {
        key: 'leave',
        label: 'Leave',
        ceiling: 'write',
        levels: { read: 'See leave requests and who is away.', edit: 'Record leave for someone, or cancel a request.', write: 'Also delete a leave request.' },
    },
    {
        key: 'approvals',
        label: 'Approvals',
        ceiling: 'write',
        levels: {
            read: 'See what is waiting for you.',
            edit: 'Approve or decline leave, shift swaps and attendance corrections.',
            write: 'Also remove a leave request from the queue.',
        },
    },
    {
        key: 'tasks',
        label: 'Tasks & compliance',
        ceiling: 'write',
        levels: { read: 'See task and compliance progress on each shift.', edit: 'Mark tasks done, not done or not applicable.', write: 'Also remove a task from a shift.' },
    },
    {
        key: 'orders',
        label: 'Orders',
        ceiling: 'write',
        levels: { read: "See the day's stock order and issues.", edit: 'Mark items ordered, set quantities, flag an issue.', write: 'Also remove an order line.' },
    },
    {
        key: 'sales',
        label: 'Sales',
        ceiling: 'write',
        levels: {
            read: 'See takings per day, flagged cash variances and entries waiting for you.',
            edit: "Add a day's takings, approve submitted takings, send them back with a reason, or correct sent-back figures and approve them.",
            write: 'Also delete a sent-back sales entry.',
        },
    },
] as const satisfies ReadonlyArray<{
    key: string;
    label: string;
    ceiling: AccessLevel;
    levels: Partial<Record<Exclude<AccessLevel, 'none'>, string>>;
}>;

export type AssistantModuleKey = (typeof ASSISTANT_MODULES)[number]['key'];
export type AssistantModules = Record<AssistantModuleKey, AccessLevel>;

const MODULE_KEYS = ASSISTANT_MODULES.map((m) => m.key) as AssistantModuleKey[];
const LEVEL_ORDER: AccessLevel[] = ['none', 'read', 'edit', 'write'];
const rank = (level: AccessLevel) => LEVEL_ORDER.indexOf(level);

/** The new-business default: look things up, change nothing until the owner says so. */
export const DEFAULT_MODULE_LEVEL: AccessLevel = 'read';

export function moduleCeiling(key: AssistantModuleKey): AccessLevel {
    return ASSISTANT_MODULES.find((m) => m.key === key)!.ceiling;
}

/**
 * A stored map as a full, valid one.
 *   missing      → View only (also how a module added later starts)
 *   false / true → No access / View only (the on/off switches of 059)
 *   a level      → that level, capped at the module's ceiling
 */
export function normaliseAssistantModules(raw: unknown): AssistantModules {
    const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const out = {} as AssistantModules;
    for (const key of MODULE_KEYS) {
        const v = map[key];
        let level: AccessLevel = DEFAULT_MODULE_LEVEL;
        if (v === false) level = 'none';
        else if (typeof v === 'string' && (LEVEL_ORDER as string[]).includes(v)) level = v as AccessLevel;
        const ceiling = moduleCeiling(key);
        out[key] = rank(level) > rank(ceiling) ? ceiling : level;
    }
    return out;
}

/**
 * Does `level` satisfy `need`? Same semantics as hasAccess() in
 * lib/permissions: 'edit' satisfies a 'write' need (add and change) but not a
 * 'delete' need — that is what the level exists for.
 */
export function levelAllows(level: AccessLevel, need: AccessNeed): boolean {
    const required = need === 'read' ? 1 : need === 'write' ? 2 : 3;
    return rank(level) >= required;
}

/**
 * Migration 053 also added whatsapp_allow_managers / whatsapp_allow_staff.
 * They are no longer read: the assistant is owners only.
 */
export interface WhatsAppSettings {
    whatsapp_assistant_enabled: boolean;
    whatsapp_modules: AssistantModules;
}

export const WHATSAPP_SETTINGS_DEFAULTS: WhatsAppSettings = {
    whatsapp_assistant_enabled: false,
    whatsapp_modules: normaliseAssistantModules({}),
};

/**
 * A stored Business row (or nothing) as settings with defaults. Read the row
 * with select('*'), not a column list: a database without migration 059 has
 * no whatsapp_modules column, and naming it would fail the whole read and
 * silently switch the assistant off.
 */
export function normaliseWhatsAppSettings(row: Record<string, any> | null | undefined): WhatsAppSettings {
    return {
        whatsapp_assistant_enabled: row?.whatsapp_assistant_enabled ?? WHATSAPP_SETTINGS_DEFAULTS.whatsapp_assistant_enabled,
        whatsapp_modules: normaliseAssistantModules(row?.whatsapp_modules),
    };
}

/**
 * Validate a PATCH body. Only the keys present are returned; whatsapp_modules
 * may be partial and is merged over the stored map by the route.
 */
export function validateWhatsAppSettings(
    body: Record<string, unknown>
): { updates: { whatsapp_assistant_enabled?: boolean; whatsapp_modules?: Partial<AssistantModules> } } | { error: string } {
    const updates: { whatsapp_assistant_enabled?: boolean; whatsapp_modules?: Partial<AssistantModules> } = {};
    if ('whatsapp_assistant_enabled' in body) {
        if (typeof body.whatsapp_assistant_enabled !== 'boolean') return { error: 'whatsapp_assistant_enabled must be true or false.' };
        updates.whatsapp_assistant_enabled = body.whatsapp_assistant_enabled;
    }
    if ('whatsapp_modules' in body) {
        const raw = body.whatsapp_modules;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'whatsapp_modules must be an object.' };
        const modules: Partial<AssistantModules> = {};
        for (const [key, value] of Object.entries(raw)) {
            if (!(MODULE_KEYS as string[]).includes(key)) return { error: `Unknown module: ${key}.` };
            if (typeof value !== 'string' || !(LEVEL_ORDER as string[]).includes(value)) {
                return { error: `${key} must be one of none, read, edit, write.` };
            }
            const ceiling = moduleCeiling(key as AssistantModuleKey);
            if (rank(value as AccessLevel) > rank(ceiling)) {
                return { error: `${key} cannot go above ${ACCESS_LEVEL_LABELS[ceiling]} on WhatsApp.` };
            }
            modules[key as AssistantModuleKey] = value as AccessLevel;
        }
        if (Object.keys(modules).length) updates.whatsapp_modules = modules;
    }
    if (Object.keys(updates).length === 0) return { error: 'Nothing to update.' };
    return { updates };
}

/** The person's real built-in role, even while served through an add-on. */
function baseRole(user: Pick<AuthUser, 'role' | 'base_role'>): string {
    return user.base_role ?? user.role;
}

export const OWNER_ONLY_REASON = 'The WhatsApp assistant is only available to the business owner.';

/**
 * May this person use the assistant at all? Owners only, and only while the
 * owner's switch is on. Returns the reason when not, worded for the person
 * asking. `ownerOnly` tells the webhook to drop a non-owner's old link.
 */
export function assistantAllowed(
    user: Pick<AuthUser, 'role' | 'base_role'>,
    settings: WhatsAppSettings
): { allowed: true } | { allowed: false; reason: string; ownerOnly: boolean } {
    if (baseRole(user) !== 'owner') return { allowed: false, reason: OWNER_ONLY_REASON, ownerOnly: true };
    if (!settings.whatsapp_assistant_enabled) {
        return { allowed: false, reason: 'The WhatsApp assistant is turned off. Turn it on in Settings → WhatsApp Assistant.', ownerOnly: false };
    }
    return { allowed: true };
}

// ── What the assistant may read ─────────────────────────────────────────────

/**
 * The read areas a tool can belong to. 'own_*' areas are the person's own
 * records; the rest are the business's.
 */
export type AssistantArea =
    | 'own_shifts'
    | 'own_leave'
    | 'own_tasks'
    | 'team_roster'
    | 'team_attendance'
    | 'team_leave'
    | 'team_approvals'
    | 'team_tasks'
    | 'team_orders'
    | 'sales';

/**
 * Mirrors the allow-lists the API routes pass to requirePermission(), so the
 * assistant can never show what the matching screen would refuse:
 *
 *   roster      owner, manager, supervisor, or Roster read  (authoriseShiftRead 'all')
 *   attendance  owner, manager, supervisor, or Attendance read
 *   leave       owner, manager, or Leave read
 *   approvals   owner, manager, or Approvals read
 *   tasks       owner, manager, supervisor, or Task Management read (canManageShiftTasks)
 *   orders      owner, manager, or Orders read
 *   sales       owner, or Sales read
 *
 * Custom roles and add-on roles answer through the matrix, with the same
 * implied reads the app grants (hasApiAccess).
 */
export function canReadArea(
    user: Pick<AuthUser, 'role' | 'base_role' | 'permissions' | 'employee_id'>,
    area: AssistantArea
): boolean {
    const role = user.role;
    const perms = user.permissions;
    const is = (...roles: string[]) => roles.includes(role);

    switch (area) {
        case 'own_shifts':
        case 'own_leave':
        case 'own_tasks':
            return !!user.employee_id;
        case 'team_roster':
            return is('owner', 'manager', 'supervisor') || hasApiAccess(perms, 'roster', 'read');
        case 'team_attendance':
            return is('owner', 'manager', 'supervisor') || hasApiAccess(perms, 'attendance', 'read');
        case 'team_leave':
            return is('owner', 'manager') || hasApiAccess(perms, 'leave', 'read');
        case 'team_approvals':
            return is('owner', 'manager') || hasApiAccess(perms, 'approvals', 'read');
        case 'team_tasks':
            return is('owner', 'manager', 'supervisor') || hasApiAccess(perms, 'checklists', 'read');
        case 'team_orders':
            return is('owner', 'manager') || hasApiAccess(perms, 'orders', 'read');
        case 'sales':
            return is('owner') || hasApiAccess(perms, 'sales', 'read');
    }
}

/** Which owner module switch governs each tool area. */
export const AREA_MODULE: Record<AssistantArea, AssistantModuleKey> = {
    own_shifts: 'roster',
    team_roster: 'roster',
    team_attendance: 'attendance',
    own_leave: 'leave',
    team_leave: 'leave',
    team_approvals: 'approvals',
    own_tasks: 'tasks',
    team_tasks: 'tasks',
    team_orders: 'orders',
    sales: 'sales',
};

/**
 * The full check a tool goes through: the person's own access, AND the
 * owner's level for the module covering it. `need` is 'read' for lookups,
 * 'write' for add/change actions, 'delete' for deletions.
 */
export function canUseArea(
    user: Pick<AuthUser, 'role' | 'base_role' | 'permissions' | 'employee_id'>,
    area: AssistantArea,
    modules: AssistantModules,
    need: AccessNeed = 'read'
): boolean {
    return canReadArea(user, area) && levelAllows(modules[AREA_MODULE[area]] ?? 'none', need);
}

/** Labels of modules set to No access, for the system prompt. */
export function disabledModuleLabels(modules: AssistantModules): string[] {
    return ASSISTANT_MODULES.filter((m) => modules[m.key] === 'none').map((m) => m.label);
}

/** "Roster: Full access; Sales: View only; ...", for the system prompt. */
export function describeModuleLevels(modules: AssistantModules): string {
    return ASSISTANT_MODULES.map((m) => `${m.label}: ${ACCESS_LEVEL_LABELS[modules[m.key]]}`).join('; ');
}

/** A short role label for the system prompt. */
export function roleLabel(user: Pick<AuthUser, 'role' | 'base_role' | 'role_name'>): string {
    const role = baseRole(user);
    if (role === 'custom') return user.role_name || 'staff (custom role)';
    if (role === 'employee') return 'staff';
    return role;
}
