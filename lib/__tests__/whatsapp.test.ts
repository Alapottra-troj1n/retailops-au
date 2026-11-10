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
    normaliseWhatsAppSettings,
    validateWhatsAppSettings,
    WHATSAPP_SETTINGS_DEFAULTS,
} from '@/lib/whatsapp/access';
import { generateLinkCode, hashLinkCode, parseBotCommand, parseLinkCommand, waMeLink } from '@/lib/whatsapp/linking';
import { toolNamesFor } from '@/lib/whatsapp/tools';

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

describe('owner switches', () => {
    it('defaults to off', () => {
        expect(normaliseWhatsAppSettings(null).whatsapp_assistant_enabled).toBe(false);
    });
    it('refuses everyone, owner included, while off', () => {
        expect(assistantAllowed(user({ role: 'owner' }), WHATSAPP_SETTINGS_DEFAULTS).allowed).toBe(false);
    });
    it('lets the owner in whatever the role switches say', () => {
        const s = { ...ON, whatsapp_allow_managers: false, whatsapp_allow_staff: false };
        expect(assistantAllowed(user({ role: 'owner' }), s).allowed).toBe(true);
    });
    it('applies the managers switch to managers and custom roles', () => {
        const s = { ...ON, whatsapp_allow_managers: false };
        expect(assistantAllowed(user({ role: 'manager' }), s).allowed).toBe(false);
        expect(assistantAllowed(user({ role: 'custom' }), s).allowed).toBe(false);
        expect(assistantAllowed(user({ role: 'employee' }), s).allowed).toBe(true);
    });
    it('applies the staff switch to staff and supervisors, by base role', () => {
        const s = { ...ON, whatsapp_allow_staff: false };
        expect(assistantAllowed(user({ role: 'employee' }), s).allowed).toBe(false);
        expect(assistantAllowed(user({ role: 'supervisor' }), s).allowed).toBe(false);
        // An employee served through an add-on keeps the staff switch.
        expect(assistantAllowed(user({ role: 'custom', base_role: 'employee' }), s).allowed).toBe(false);
    });
    it('validates PATCH bodies', () => {
        expect(validateWhatsAppSettings({ whatsapp_assistant_enabled: true })).toEqual({ updates: { whatsapp_assistant_enabled: true } });
        expect('error' in validateWhatsAppSettings({ whatsapp_assistant_enabled: 'yes' })).toBe(true);
        expect('error' in validateWhatsAppSettings({})).toBe(true);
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
