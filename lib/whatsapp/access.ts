/**
 * Who may use the WhatsApp assistant, and what it may show them.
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
import { hasApiAccess } from '@/lib/permissions/modules';

// ── Owner settings (migration 053) ──────────────────────────────────────────

export interface WhatsAppSettings {
    whatsapp_assistant_enabled: boolean;
    whatsapp_allow_managers: boolean;
    whatsapp_allow_staff: boolean;
}

export const WHATSAPP_SETTINGS_DEFAULTS: WhatsAppSettings = {
    whatsapp_assistant_enabled: false,
    whatsapp_allow_managers: true,
    whatsapp_allow_staff: true,
};

export const WHATSAPP_SETTINGS_COLUMNS =
    'whatsapp_assistant_enabled, whatsapp_allow_managers, whatsapp_allow_staff';

/** A stored row (or nothing, before migration 053) as settings with defaults. */
export function normaliseWhatsAppSettings(row: Partial<WhatsAppSettings> | null | undefined): WhatsAppSettings {
    return {
        whatsapp_assistant_enabled: row?.whatsapp_assistant_enabled ?? WHATSAPP_SETTINGS_DEFAULTS.whatsapp_assistant_enabled,
        whatsapp_allow_managers: row?.whatsapp_allow_managers ?? WHATSAPP_SETTINGS_DEFAULTS.whatsapp_allow_managers,
        whatsapp_allow_staff: row?.whatsapp_allow_staff ?? WHATSAPP_SETTINGS_DEFAULTS.whatsapp_allow_staff,
    };
}

/** Validate a PATCH body. Only the keys present are returned. */
export function validateWhatsAppSettings(
    body: Record<string, unknown>
): { updates: Partial<WhatsAppSettings> } | { error: string } {
    const updates: Partial<WhatsAppSettings> = {};
    for (const key of Object.keys(WHATSAPP_SETTINGS_DEFAULTS) as (keyof WhatsAppSettings)[]) {
        if (!(key in body)) continue;
        if (typeof body[key] !== 'boolean') return { error: `${key} must be true or false.` };
        updates[key] = body[key] as boolean;
    }
    if (Object.keys(updates).length === 0) return { error: 'Nothing to update.' };
    return { updates };
}

/** The base role that decides which owner switch applies. */
function baseRole(user: Pick<AuthUser, 'role' | 'base_role'>): string {
    return user.base_role ?? user.role;
}

/**
 * May this person use the assistant at all, given the owner's switches?
 * Returns the reason when not, worded for the person asking.
 */
export function assistantAllowed(
    user: Pick<AuthUser, 'role' | 'base_role'>,
    settings: WhatsAppSettings
): { allowed: true } | { allowed: false; reason: string } {
    if (!settings.whatsapp_assistant_enabled) {
        return { allowed: false, reason: 'The WhatsApp assistant is turned off for your business. Ask the owner to turn it on in Settings.' };
    }
    const role = baseRole(user);
    if (role === 'owner') return { allowed: true };
    if (role === 'manager' || role === 'custom') {
        return settings.whatsapp_allow_managers
            ? { allowed: true }
            : { allowed: false, reason: 'The owner has not turned the WhatsApp assistant on for managers.' };
    }
    return settings.whatsapp_allow_staff
        ? { allowed: true }
        : { allowed: false, reason: 'The owner has not turned the WhatsApp assistant on for staff.' };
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

/** A short role label for the system prompt. */
export function roleLabel(user: Pick<AuthUser, 'role' | 'base_role' | 'role_name'>): string {
    const role = baseRole(user);
    if (role === 'custom') return user.role_name || 'staff (custom role)';
    if (role === 'employee') return 'staff';
    return role;
}
