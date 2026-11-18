import { redirect } from "next/navigation";
import Link from "next/link";
import { ShieldCheck, Eye, EyeOff, Lock, PencilLine } from "lucide-react";
import { getAuthUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadClient, validateAuthorizeRequest, withParams } from "@/lib/mcp/oauth";
import { OWNER_ONLY_REASON } from "@/lib/mcp/server";
import { ASSISTANT_MODULES, levelAllows, normaliseWhatsAppSettings } from "@/lib/whatsapp/access";

/**
 * /oauth/authorize: where ChatGPT sends the owner to approve a connection.
 *
 *   not signed in   → /login?next=<this page>, then back here
 *   not the owner   → told so; nothing is issued
 *   owner           → sees what ChatGPT will be able to look up (the shared
 *                     AI-assistant module levels) and presses Allow or Cancel.
 *                     The form posts to /api/oauth/authorize, which issues the
 *                     code and sends the browser back to ChatGPT.
 */

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect ChatGPT · AU Payroll" };

type Search = Record<string, string | string[] | undefined>;

function flat(search: Search): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(search)) out[k] = Array.isArray(v) ? v[0] : v;
    return out;
}

function Shell({ children }: { children: React.ReactNode }) {
    return (
        <main className="flex min-h-screen items-center justify-center bg-[hsl(var(--background))] px-4 py-10">
            <div className="w-full max-w-md rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-sm sm:p-8">
                <div className="mb-6 flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[hsl(var(--brand))] text-sm font-bold text-white">AP</div>
                    <span className="text-lg font-bold">AU Payroll</span>
                </div>
                {children}
            </div>
        </main>
    );
}

function Problem({ title, message, settingsLink }: { title: string; message: string; settingsLink?: boolean }) {
    return (
        <Shell>
            <h1 className="text-xl font-bold">{title}</h1>
            <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">{message}</p>
            {settingsLink && (
                <Link href="/app" className="mt-6 inline-block text-sm font-semibold text-[hsl(var(--brand))] underline-offset-4 hover:underline">
                    Go to the app
                </Link>
            )}
        </Shell>
    );
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Search> }) {
    const params = flat(await searchParams);
    const admin = createAdminClient();
    const client = await loadClient(admin, params.client_id);
    const check = validateAuthorizeRequest(params, client);

    if (!check.ok) {
        if (check.redirect) {
            redirect(withParams(check.redirect_uri, { error: check.error, error_description: check.description, state: check.state }));
        }
        return <Problem title="Can't connect" message={check.message} />;
    }

    const user = await getAuthUser();
    if (!user) {
        const here = `/oauth/authorize?${new URLSearchParams(params as Record<string, string>).toString()}`;
        redirect(`/login?next=${encodeURIComponent(here)}`);
    }

    if ((user.base_role ?? user.role) !== "owner") {
        return <Problem title="Owners only" message={`${OWNER_ONLY_REASON} You're signed in as ${user.email}.`} settingsLink />;
    }

    const { data: business } = await admin.from("Business").select("*").eq("business_id", user.business_id).maybeSingle();
    const row = (business as Record<string, unknown> | null) ?? null;
    if (row && !("chatgpt_enabled" in row)) {
        return <Problem title="Not ready yet" message="ChatGPT needs a database update (migration 063) before it can be connected." settingsLink />;
    }
    const modules = normaliseWhatsAppSettings(row).whatsapp_modules;
    const canSee = ASSISTANT_MODULES.filter((m) => modules[m.key] !== "none");
    const cannotSee = ASSISTANT_MODULES.filter((m) => modules[m.key] === "none");
    const canChange = ASSISTANT_MODULES.filter((m) => levelAllows(modules[m.key], "write"));
    const req = check.request;
    const clientName = client!.client_name;

    return (
        <Shell>
            <h1 className="text-xl font-bold">Connect {clientName}?</h1>
            <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
                {clientName} wants to work with <strong className="text-[hsl(var(--foreground))]">{String(row?.business_name || "your business")}</strong> for you, {user.first_name || user.email}.
            </p>

            <section className="mt-6 space-y-3">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                    <Eye size={16} aria-hidden="true" /> It will be able to view
                </h2>
                {canSee.length ? (
                    <ul className="flex flex-wrap gap-2">
                        {canSee.map((m) => (
                            <li key={m.key} className="rounded-full bg-[hsl(var(--muted))] px-3 py-1 text-xs font-medium">{m.label}</li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">Nothing yet. Every area is set to No access.</p>
                )}
                {cannotSee.length > 0 && (
                    <p className="flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                        <EyeOff size={14} className="mt-px shrink-0" aria-hidden="true" />
                        Not: {cannotSee.map((m) => m.label).join(", ")}. You set these to No access.
                    </p>
                )}
                <h2 className="flex items-center gap-2 pt-2 text-sm font-semibold">
                    <PencilLine size={16} aria-hidden="true" /> It will be able to change
                </h2>
                {canChange.length ? (
                    <>
                        <ul className="flex flex-wrap gap-2">
                            {canChange.map((m) => (
                                <li key={m.key} className="rounded-full bg-[hsl(var(--muted))] px-3 py-1 text-xs font-medium">{m.label}</li>
                            ))}
                        </ul>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Every change is shown to you first and only made after you confirm it in ChatGPT. Each one is recorded in your audit log.
                        </p>
                    </>
                ) : (
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">Nothing. Every area is View only or No access.</p>
                )}
                <p className="flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                    <Lock size={14} className="mt-px shrink-0" aria-hidden="true" />
                    It never sees payroll, pay rates, tax file numbers, bank details or settings.
                </p>
                <p className="flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                    <ShieldCheck size={14} className="mt-px shrink-0" aria-hidden="true" />
                    These are the same AI access levels as your WhatsApp assistant. Change them or disconnect any time in Settings → ChatGPT.
                    {!row?.chatgpt_enabled && " Allowing also turns ChatGPT access on."}
                </p>
            </section>

            <form method="post" action="/api/oauth/authorize" className="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <input type="hidden" name="client_id" value={req.client_id} />
                <input type="hidden" name="redirect_uri" value={req.redirect_uri} />
                <input type="hidden" name="code_challenge" value={req.code_challenge} />
                <input type="hidden" name="code_challenge_method" value="S256" />
                <input type="hidden" name="response_type" value="code" />
                <input type="hidden" name="scope" value={req.scope} />
                {req.state !== null && <input type="hidden" name="state" value={req.state} />}
                {req.resource && <input type="hidden" name="resource" value={req.resource} />}
                <button
                    type="submit"
                    name="decision"
                    value="deny"
                    className="h-10 rounded-lg border border-[hsl(var(--border))] px-5 text-sm font-semibold hover:bg-[hsl(var(--muted))]"
                >
                    Cancel
                </button>
                <button
                    type="submit"
                    name="decision"
                    value="allow"
                    className="h-10 rounded-lg bg-[hsl(var(--brand))] px-5 text-sm font-semibold text-white hover:opacity-90"
                >
                    Allow
                </button>
            </form>
        </Shell>
    );
}
