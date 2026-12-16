import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import type { AuthUser } from '@/lib/auth';
import {
    clampText,
    graphUrl,
    maskPhone,
    normalisePhone,
    parseInbound,
    verifySignature,
    verifySubscription,
} from '@/lib/whatsapp/cloud-api';
import {
    assistantAllowed,
    canReadArea,
    canUseArea,
    describeModuleLevels,
    disabledModuleLabels,
    levelAllows,
    normaliseAssistantModules,
    normaliseWhatsAppSettings,
    validateWhatsAppSettings,
    WHATSAPP_SETTINGS_DEFAULTS,
} from '@/lib/whatsapp/access';
import { generateLinkCode, hashLinkCode, parseBotCommand, parseLinkCommand, waMeLink } from '@/lib/whatsapp/linking';
import { toolNamesFor } from '@/lib/whatsapp/tools';
import { isNo, isYes } from '@/lib/whatsapp/pending';
import { ACTIONS, describeShiftTime, hhmmArg, shiftTypeFor } from '@/lib/whatsapp/actions';

const user = (over: Partial<AuthUser>): AuthUser => ({
    user_id: 'u1',
    email: '',
    role: 'employee',
    business_id: 'b1',
    first_name: 'Sam',
    last_name: 'Lee',
    employee_id: 'e1',
    can_order_liquor: false,
    ...over,
});

const ON = { ...WHATSAPP_SETTINGS_DEFAULTS, whatsapp_assistant_enabled: true };

describe('webhook signature', () => {
    const secret = 'app-secret';
    const body = '{"object":"whatsapp_business_account"}';
    const sign = (b: string) => 'sha256=' + createHmac('sha256', secret).update(b).digest('hex');

    it('accepts the exact body Meta signed', () => {
        expect(verifySignature(body, sign(body), secret)).toBe(true);
    });
    it('rejects a body changed after signing', () => {
        expect(verifySignature(body + ' ', sign(body), secret)).toBe(false);
    });
    it('fails closed without a secret or header', () => {
        expect(verifySignature(body, sign(body), undefined)).toBe(false);
        expect(verifySignature(body, null, secret)).toBe(false);
        expect(verifySignature(body, 'sha1=abc', secret)).toBe(false);
    });
});

describe('graphUrl', () => {
    it('adds appsecret_proof as HMAC-SHA256 of the token', () => {
        const url = new URL(graphUrl('123/messages', 'tok', 'sec'));
        expect(url.pathname.endsWith('/123/messages')).toBe(true);
        expect(url.searchParams.get('appsecret_proof')).toBe(createHmac('sha256', 'sec').update('tok').digest('hex'));
    });
    it('keeps an existing query string', () => {
        const url = new URL(graphUrl('123?fields=display_phone_number', 'tok', 'sec'));
        expect(url.searchParams.get('fields')).toBe('display_phone_number');
        expect(url.searchParams.has('appsecret_proof')).toBe(true);
    });
});

describe('subscription handshake', () => {
    const params = (o: Record<string, string>) => new URLSearchParams(o);
    it('echoes the challenge for the right token', () => {
        expect(verifySubscription(params({ 'hub.mode': 'subscribe', 'hub.verify_token': 't', 'hub.challenge': '42' }), 't')).toBe('42');
    });
    it('refuses a wrong or missing token', () => {
        expect(verifySubscription(params({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '42' }), 't')).toBeNull();
        expect(verifySubscription(params({ 'hub.mode': 'subscribe', 'hub.verify_token': 't', 'hub.challenge': '42' }), undefined)).toBeNull();
    });
});

describe('parseInbound', () => {
    const payload = (phoneNumberId: string, messages: unknown[]) => ({
        object: 'whatsapp_business_account',
        entry: [{
            changes: [{
                field: 'messages',
                value: {
                    metadata: { phone_number_id: phoneNumberId },
                    contacts: [{ wa_id: '61412345678', profile: { name: 'Sam' } }],
                    messages,
                },
            }],
        }],
    });

    it('reads text messages with the sender and profile name', () => {
        const out = parseInbound(payload('pn1', [{ id: 'm1', from: '61412345678', type: 'text', timestamp: '1700000000', text: { body: 'hi' } }]), 'pn1');
        expect(out).toEqual([{ id: 'm1', from: '61412345678', profileName: 'Sam', type: 'text', text: 'hi', timestamp: 1700000000 }]);
    });
    it('ignores messages for a different bot number', () => {
        expect(parseInbound(payload('other', [{ id: 'm1', from: '614', type: 'text', text: { body: 'hi' } }]), 'pn1')).toEqual([]);
    });
    it('ignores status-only payloads', () => {
        expect(parseInbound({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { statuses: [{}] } }] }] }, 'pn1')).toEqual([]);
    });
    it('gives media a null text', () => {
        const [m] = parseInbound(payload('pn1', [{ id: 'm2', from: '61412345678', type: 'image', image: {} }]), 'pn1');
        expect(m.text).toBeNull();
        expect(m.type).toBe('image');
    });
});

describe('phone helpers', () => {
    it('normalises to digits', () => {
        expect(normalisePhone('+61 412-345 678')).toBe('61412345678');
    });
    it('masks all but the country code and last three', () => {
        expect(maskPhone('61412345678')).toBe('+61 ••• ••• 678');
    });
});

describe('clampText', () => {
    it('leaves short text alone', () => {
        expect(clampText('hello', 100)).toBe('hello');
    });
    it('cuts long text on a line break within the limit', () => {
        const text = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
        const out = clampText(text, 100);
        expect(out.length).toBeLessThanOrEqual(100);
        expect(out.endsWith('\n…')).toBe(true);
    });
});

describe('link codes', () => {
    it('are six digits', () => {
        for (let i = 0; i < 50; i++) expect(generateLinkCode()).toMatch(/^\d{6}$/);
    });
    it('hash deterministically and never equal the code', () => {
        expect(hashLinkCode('123456')).toBe(hashLinkCode('123456'));
        expect(hashLinkCode('123456')).not.toContain('123456');
    });
    it.each([
        ['LINK 123456', '123456'],
        ['link 123 456', '123456'],
        ['Link: 012345', '012345'],
        ['  LINK 123-456  ', '123456'],
    ])('parses %j', (text, code) => {
        expect(parseLinkCommand(text)).toBe(code);
    });
    it.each(['LINK 12345', 'LINK 1234567', 'please link 123456', 'hello', ''])('rejects %j', (text) => {
        expect(parseLinkCommand(text)).toBeNull();
    });
    it('builds a wa.me link with the prefilled message', () => {
        expect(waMeLink('15551234567', '123456')).toBe('https://wa.me/15551234567?text=LINK%20123456');
        expect(waMeLink(null, '123456')).toBeNull();
    });
    it('recognises the keyword commands', () => {
        expect(parseBotCommand('UNLINK')).toBe('unlink');
        expect(parseBotCommand(' help ')).toBe('help');
        expect(parseBotCommand('when do I work')).toBeNull();
    });
});

describe('owners only', () => {
    it('defaults to off', () => {
        expect(normaliseWhatsAppSettings(null).whatsapp_assistant_enabled).toBe(false);
    });
    it('refuses the owner while the switch is off, without dropping the link', () => {
        const r = assistantAllowed(user({ role: 'owner' }), WHATSAPP_SETTINGS_DEFAULTS);
        expect(r).toMatchObject({ allowed: false, ownerOnly: false });
    });
    it('lets the owner in once it is on', () => {
        expect(assistantAllowed(user({ role: 'owner' }), ON).allowed).toBe(true);
    });
    it.each(['manager', 'supervisor', 'employee', 'custom'] as const)('refuses a %s even when it is on', (role) => {
        expect(assistantAllowed(user({ role }), ON)).toMatchObject({ allowed: false, ownerOnly: true });
    });
    it('refuses a staff member served through an add-on role', () => {
        expect(assistantAllowed(user({ role: 'custom', base_role: 'employee' }), ON)).toMatchObject({ allowed: false, ownerOnly: true });
    });
    it('ignores the retired role switches in a PATCH body', () => {
        expect(validateWhatsAppSettings({ whatsapp_assistant_enabled: true, whatsapp_allow_staff: true }))
            .toEqual({ updates: { whatsapp_assistant_enabled: true } });
        expect('error' in validateWhatsAppSettings({ whatsapp_allow_staff: false })).toBe(true);
        expect('error' in validateWhatsAppSettings({ whatsapp_assistant_enabled: 'yes' })).toBe(true);
    });
});

describe('what each role can look up', () => {
    it('staff get their own records only', () => {
        expect(toolNamesFor(user({ role: 'employee' }))).toEqual([
            'get_my_shifts', 'get_shift_coworkers', 'get_my_leave', 'get_my_tasks',
        ]);
    });
    it('supervisors add the roster, attendance and task progress, not leave or sales', () => {
        const names = toolNamesFor(user({ role: 'supervisor' }));
        expect(names).toEqual(expect.arrayContaining(['get_roster', 'get_attendance', 'get_task_progress']));
        expect(names).not.toContain('get_team_leave');
        expect(names).not.toContain('get_sales_summary');
    });
    it('managers get the team, but not sales', () => {
        const names = toolNamesFor(user({ role: 'manager' }));
        expect(names).toEqual(expect.arrayContaining([
            'get_roster', 'get_attendance', 'get_team_leave', 'get_pending_approvals', 'get_task_progress', 'get_orders',
        ]));
        expect(names).not.toContain('get_sales_summary');
    });
    it('the owner gets everything, and own-record tools only with an Employee row', () => {
        const owner = toolNamesFor(user({ role: 'owner', employee_id: undefined }));
        expect(owner).toContain('get_sales_summary');
        expect(owner).not.toContain('get_my_shifts');
    });
    it('a custom role gets exactly what its matrix grants', () => {
        const chef = user({ role: 'custom', permissions: { roster: 'read', sales: 'none' } });
        expect(canReadArea(chef, 'team_roster')).toBe(true);
        expect(canReadArea(chef, 'sales')).toBe(false);
        expect(canReadArea(chef, 'team_leave')).toBe(false);
    });
    it('an add-on widens a staff member only by its grant', () => {
        const staffPlusSales = user({ role: 'employee', permissions: { sales: 'read' } });
        expect(canReadArea(staffPlusSales, 'sales')).toBe(true);
        expect(canReadArea(staffPlusSales, 'team_leave')).toBe(false);
    });
});

describe('owner module access levels', () => {
    const owner = user({ role: 'owner', employee_id: undefined });
    const levels = (raw: Record<string, unknown>) => normaliseAssistantModules(raw);

    it('reads a missing or empty map as View only everywhere', () => {
        expect(Object.values(normaliseAssistantModules(undefined)).every((l) => l === 'read')).toBe(true);
        expect(normaliseWhatsAppSettings({ whatsapp_assistant_enabled: true }).whatsapp_modules.sales).toBe('read');
    });
    it("reads 059's switches: false is No access, true is View only", () => {
        const m = levels({ sales: false, roster: true });
        expect(m.sales).toBe('none');
        expect(m.roster).toBe('read');
    });
    it('lets every module go to Full access (owner decides) and ignores nonsense', () => {
        const m = levels({ sales: 'write', approvals: 'write', roster: 'nonsense' });
        expect(m.sales).toBe('write');
        expect(m.approvals).toBe('write');
        expect(m.roster).toBe('read');
    });
    it('uses the same scale as roles: edit adds and changes, only write deletes', () => {
        expect(levelAllows('read', 'read')).toBe(true);
        expect(levelAllows('read', 'write')).toBe(false);
        expect(levelAllows('edit', 'write')).toBe(true);
        expect(levelAllows('edit', 'delete')).toBe(false);
        expect(levelAllows('write', 'delete')).toBe(true);
        expect(levelAllows('none', 'read')).toBe(false);
    });
    it('No access removes the module\'s look-ups', () => {
        expect(toolNamesFor(owner)).toContain('get_sales_summary');
        const noSales = toolNamesFor(owner, levels({ sales: 'none' }));
        expect(noSales).not.toContain('get_sales_summary');
        expect(noSales).toContain('get_roster');
    });
    it('roster covers the own-shift tools too', () => {
        const withEmployee = user({ role: 'owner', employee_id: 'e1' });
        const names = toolNamesFor(withEmployee, levels({ roster: 'none' }));
        for (const t of ['get_roster', 'get_my_shifts', 'get_shift_coworkers']) expect(names).not.toContain(t);
        expect(canUseArea(withEmployee, 'own_shifts', levels({ roster: 'none' }))).toBe(false);
    });
    it('offers no change tools at View only', () => {
        expect(toolNamesFor(owner)).not.toContain('decide_leave_request');
    });
    it('offers the approval changes at Add & edit', () => {
        const names = toolNamesFor(owner, levels({ approvals: 'edit' }));
        for (const t of ['decide_leave_request', 'decide_shift_swap', 'decide_attendance_correction']) expect(names).toContain(t);
    });
    it('a level never widens what the person may do', () => {
        expect(canUseArea(user({ role: 'employee' }), 'sales', levels({}))).toBe(false);
        expect(toolNamesFor(user({ role: 'employee' }), levels({ approvals: 'edit' }))).not.toContain('decide_leave_request');
    });
    it('lists No access modules by label, and describes every level', () => {
        expect(disabledModuleLabels(levels({ sales: 'none', orders: 'none' }))).toEqual(['Orders', 'Sales']);
        expect(describeModuleLevels(levels({ roster: 'write' }))).toContain('Roster: Full access');
    });
    it('validates level PATCH bodies against each ceiling', () => {
        expect(validateWhatsAppSettings({ whatsapp_modules: { roster: 'write' } })).toEqual({ updates: { whatsapp_modules: { roster: 'write' } } });
        expect(validateWhatsAppSettings({ whatsapp_modules: { sales: 'write' } })).toEqual({ updates: { whatsapp_modules: { sales: 'write' } } });
        expect(validateWhatsAppSettings({ whatsapp_modules: { approvals: 'write' } })).toEqual({ updates: { whatsapp_modules: { approvals: 'write' } } });
        expect('error' in validateWhatsAppSettings({ whatsapp_modules: { sales: 'admin' } })).toBe(true);
        expect('error' in validateWhatsAppSettings({ whatsapp_modules: { payroll: 'read' } })).toBe(true);
        expect('error' in validateWhatsAppSettings({ whatsapp_modules: { roster: true } })).toBe(true);
        expect('error' in validateWhatsAppSettings({ whatsapp_modules: [] })).toBe(true);
    });
});

describe('confirming a change', () => {
    it.each(['YES', 'yes', 'Yes!', 'y', 'yes please', 'ok', 'Confirm', 'go ahead', 'yes 👍'])('reads %j as yes', (t) => {
        expect(isYes(t)).toBe(true);
    });
    it.each(['yes but change the date', 'no', 'yesterday', 'approve it', ''])('does not read %j as yes', (t) => {
        expect(isYes(t)).toBe(false);
    });
    it.each(['no', 'No.', 'cancel', "don't", 'nope', 'never mind'])('reads %j as no', (t) => {
        expect(isNo(t)).toBe(true);
    });
    it.each(['not now, show me the roster', 'nobody', 'yes'])('does not read %j as no', (t) => {
        expect(isNo(t)).toBe(false);
    });
});

describe('describeShiftTime', () => {
    it('formats a business-local shift', () => {
        expect(describeShiftTime('2026-11-14T09:00:00', '2026-11-14T17:30:00')).toMatch(/14 Nov, 9:00am–5:30pm$/);
        expect(describeShiftTime('2026-11-14 00:15:00', null)).toMatch(/12:15am$/);
    });
});

describe('which changes each level unlocks', () => {
    const owner = user({ role: 'owner', employee_id: undefined });
    const at = (mod: string, level: string) => toolNamesFor(owner, normaliseAssistantModules({ [mod]: level }));
    const CASES: Array<[string, string[], string[]]> = [
        ['roster', ['add_shift', 'change_shift', 'publish_shifts', 'copy_shifts'], ['delete_shift']],
        ['attendance', ['correct_clock_time'], ['delete_clock_entry']],
        ['leave', ['record_leave', 'cancel_leave_request'], ['delete_leave_request']],
        ['approvals', ['decide_leave_request', 'decide_shift_swap', 'decide_attendance_correction'], ['remove_leave_request']],
        ['sales', ['add_sales_entry', 'decide_sales_entry', 'correct_sales_entry'], ['delete_sales_entry']],
        ['tasks', ['set_task_status'], ['remove_shift_task']],
        ['orders', ['update_order_line'], ['remove_order_line']],
    ];
    it.each(CASES)('%s: Add & edit unlocks changes, only Full access unlocks deletes', (mod, edits, deletes) => {
        const view = at(mod, 'read');
        const edit = at(mod, 'edit');
        const full = at(mod, 'write');
        for (const t of [...edits, ...deletes]) expect(view).not.toContain(t);
        for (const t of edits) expect(edit).toContain(t);
        for (const t of deletes) expect(edit).not.toContain(t);
        for (const t of [...edits, ...deletes]) expect(full).toContain(t);
    });
    it('every change tool belongs to exactly one case above, with a matching need', () => {
        const listed = CASES.flatMap(([, e, d]) => [...e, ...d]);
        expect(ACTIONS.map((a) => a.name).sort()).toEqual([...listed].sort());
        const deletes = new Set(CASES.flatMap(([, , d]) => d));
        for (const a of ACTIONS) expect(a.need).toBe(deletes.has(a.name) ? 'delete' : 'write');
    });
    it('Sales changes need Add & edit; View only stays look-up only', () => {
        expect(at('sales', 'read')).toContain('get_sales_entries');
        expect(at('sales', 'read')).not.toContain('decide_sales_entry');
    });
});

describe('roster helpers', () => {
    it.each([['9:00', '09:00'], ['09:05', '09:05'], ['21:30', '21:30'], ['24:00', null], ['9am', null], ['', null]])('hhmmArg(%j)', (raw, out) => {
        expect(hhmmArg(raw)).toBe(out);
    });
    it('names the shift type from the start time', () => {
        expect(shiftTypeFor('06:00')).toBe('morning');
        expect(shiftTypeFor('12:00')).toBe('day');
        expect(shiftTypeFor('15:00')).toBe('afternoon');
        expect(shiftTypeFor('18:00')).toBe('evening');
        expect(shiftTypeFor('22:00')).toBe('night');
        expect(shiftTypeFor('02:00')).toBe('night');
    });
});
