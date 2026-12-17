"use client";

import * as React from "react";
import { Check, Copy, Mail, Phone, Send } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

/* ============================================
   A supplier's phone or email on its card, with the actions people reach
   for when placing an order (2026-12-17):

     Phone  →  Call (opens the dialler)   ·  Copy
     Email  →  Email (opens the mail app) ·  Copy

   The number or address itself is also the link, so a tap on it does the
   obvious thing. Missing details stay a quiet "No phone" / "No email".
   ============================================ */

const KEYPAD: Record<string, string> = {
    a: "2", b: "2", c: "2", d: "3", e: "3", f: "3", g: "4", h: "4", i: "4", j: "5", k: "5", l: "5",
    m: "6", n: "6", o: "6", p: "7", q: "7", r: "7", s: "7", t: "8", u: "8", v: "8", w: "9", x: "9", y: "9", z: "9",
};

/**
 * tel: wants digits and a leading +; spaces, dashes and brackets are dropped.
 * Letters become their keypad digit, so a word number like "1300 FRESH 1"
 * dials 1300 37374 1 rather than a wrong, shorter number.
 */
export function telHref(phone: string): string {
    const trimmed = phone.trim();
    const digits = trimmed.toLowerCase().replace(/[a-z]/g, (c) => KEYPAD[c]).replace(/[^\d]/g, "");
    return `tel:${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

/** Copies, falling back to a hidden textarea where the Clipboard API is blocked (http, older Safari). */
async function copyText(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        /* fall through to the fallback */
    }
    try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(area);
        return ok;
    } catch {
        return false;
    }
}

const ACTION =
    "inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-semibold text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/40 sm:h-8";

export function SupplierContactRow({
    kind,
    value,
    supplierName,
}: {
    kind: "phone" | "email";
    value: string | null | undefined;
    supplierName: string;
}) {
    const [copied, setCopied] = React.useState(false);
    const text = (value ?? "").trim();
    const isPhone = kind === "phone";
    const Icon = isPhone ? Phone : Mail;
    const what = isPhone ? "phone number" : "email address";

    if (!text) {
        return (
            <div className="flex min-h-10 items-center gap-2 text-[hsl(var(--muted-foreground))]">
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="italic">{isPhone ? "No phone" : "No email"}</span>
            </div>
        );
    }

    const href = isPhone ? telHref(text) : `mailto:${text}`;

    const onCopy = async () => {
        if (await copyText(text)) {
            setCopied(true);
            toast.success(`${isPhone ? "Phone number" : "Email address"} copied`);
            window.setTimeout(() => setCopied(false), 1500);
        } else {
            toast.error(`Couldn't copy. Press and hold the ${what} to copy it.`);
        }
    };

    return (
        <div className="flex min-w-0 items-center gap-2">
            <Icon className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
            <a
                href={href}
                className="min-w-0 flex-1 truncate text-[hsl(var(--foreground))] underline-offset-2 hover:underline"
                title={text}
            >
                {text}
            </a>
            <a href={href} className={ACTION} aria-label={`${isPhone ? "Call" : "Email"} ${supplierName}`}>
                {isPhone ? <Phone className="h-3.5 w-3.5" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>{isPhone ? "Call" : "Email"}</span>
            </a>
            <button
                type="button"
                onClick={() => void onCopy()}
                className={cn(ACTION, "w-10 px-0 sm:w-8")}
                aria-label={`Copy ${supplierName}'s ${what}`}
                title={`Copy ${what}`}
            >
                {copied ? <Check className="h-3.5 w-3.5 text-[hsl(var(--success))]" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
        </div>
    );
}
