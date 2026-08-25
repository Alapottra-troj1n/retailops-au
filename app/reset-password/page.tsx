"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui";
import { isValidPassword, PASSWORD_TOO_SHORT, PASSWORD_RULE_TEXT } from "@/lib/utils/password";
import { toast } from "sonner";
import { CheckCircle2, Loader2, AlertTriangle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

type Status = "verifying" | "ready" | "invalid";

export default function ResetPasswordPage() {
    const router = useRouter();
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [loading, setLoading] = useState(false);
    const [success, setSuccess] = useState(false);

    const [status, setStatus] = useState<Status>("verifying");
    const [accountEmail, setAccountEmail] = useState<string | null>(null);
    const [linkError, setLinkError] = useState<string | null>(null);

    const initialized = React.useRef(false);

    // Establish the recovery session before showing the form.
    //
    // `createBrowserClient` uses the PKCE flow, so Supabase sends the user back
    // here as `/reset-password?code=...` (or `?token_hash=...&type=recovery`,
    // or a legacy `#access_token=...` fragment). Nothing happens automatically
    // unless the code verifier cookie from this browser is still present, so we
    // handle every shape explicitly and fail loudly when we cannot.
    useEffect(() => {
        if (initialized.current) return;
        initialized.current = true;

        const supabase = createClient();

        const clearUrl = () =>
            window.history.replaceState({}, document.title, window.location.pathname);

        const markReady = async () => {
            const { data: { user } } = await supabase.auth.getUser();
            setAccountEmail(user?.email ?? null);
            setStatus("ready");
            clearUrl();
        };

        const markInvalid = (message: string) => {
            setLinkError(message);
            setStatus("invalid");
            clearUrl();
        };

        // If supabase-js finishes its own detectSessionInUrl exchange while we
        // are still working, take that as success.
        const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
            if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") {
                setStatus((prev) => (prev === "verifying" ? "ready" : prev));
            }
        });

        async function verifyLink() {
            try {
                const params = new URLSearchParams(window.location.search);
                const code = params.get("code");
                const token_hash = params.get("token_hash");
                const type = params.get("type");
                const hashParams = new URLSearchParams(window.location.hash.substring(1));

                // 1. Supabase reported an error on the link itself (expired, already used).
                if (hashParams.get("error") || params.get("error")) {
                    const desc =
                        hashParams.get("error_description") ||
                        params.get("error_description") ||
                        hashParams.get("error") ||
                        params.get("error") ||
                        "This password reset link is no longer valid.";
                    markInvalid(desc.replace(/\+/g, " "));
                    return;
                }

                // 2. PKCE code flow — the default for resetPasswordForEmail.
                if (code) {
                    const { error } = await supabase.auth.exchangeCodeForSession(code);
                    if (error) {
                        // detectSessionInUrl may have already consumed the code.
                        const { data: { session } } = await supabase.auth.getSession();
                        if (session) {
                            await markReady();
                            return;
                        }
                        markInvalid(
                            "This reset link could not be verified. Password reset links must be " +
                            "opened in the same browser that requested them. Please request a new one."
                        );
                        return;
                    }
                    await markReady();
                    return;
                }

                // 3. Token hash flow — used when the email template sends {{ .TokenHash }}.
                if (token_hash) {
                    if (type && type !== "recovery") {
                        markInvalid("This link is not a password reset link.");
                        return;
                    }
                    const { error } = await supabase.auth.verifyOtp({ token_hash, type: "recovery" });
                    if (error) {
                        const { data: { session } } = await supabase.auth.getSession();
                        if (session) {
                            await markReady();
                            return;
                        }
                        markInvalid(error.message || "This password reset link is invalid or has expired.");
                        return;
                    }
                    await markReady();
                    return;
                }

                // 4. Legacy implicit flow — tokens in the URL fragment.
                const access_token = hashParams.get("access_token");
                const refresh_token = hashParams.get("refresh_token");
                if (access_token && refresh_token) {
                    const { error } = await supabase.auth.setSession({ access_token, refresh_token });
                    if (error) {
                        markInvalid(error.message || "This password reset link is invalid or has expired.");
                        return;
                    }
                    await markReady();
                    return;
                }

                // 5. No link params at all. Only allow this if a session already
                //    exists (e.g. the page was refreshed after a successful exchange).
                const { data: { session } } = await supabase.auth.getSession();
                if (session) {
                    await markReady();
                    return;
                }

                markInvalid("Open the password reset link from your email to set a new password.");
            } catch (err: any) {
                markInvalid(err?.message || "Something went wrong verifying your reset link.");
            }
        }

        verifyLink();

        return () => authListener.subscription.unsubscribe();
    }, []);

    // Fill in the account label if the listener won the race above.
    useEffect(() => {
        if (status !== "ready" || accountEmail) return;
        createClient()
            .auth.getUser()
            .then(({ data: { user } }) => setAccountEmail(user?.email ?? null));
    }, [status, accountEmail]);

    const handleUpdatePassword = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!password || !confirmPassword) {
            toast.error("Please fill in all fields");
            return;
        }

        if (password !== confirmPassword) {
            toast.error("Passwords do not match");
            return;
        }

        if (!isValidPassword(password)) {
            toast.error(PASSWORD_TOO_SHORT);
            return;
        }

        setLoading(true);
        try {
            const supabase = createClient();

            // Guard against updating whoever happens to be signed in on this
            // browser if the recovery session was never established.
            const { data: { session } } = await supabase.auth.getSession();
            if (!session) {
                setStatus("invalid");
                setLinkError(
                    "Your reset link is no longer active. Please request a new password reset email."
                );
                return;
            }

            const { error } = await supabase.auth.updateUser({ password });

            if (error) {
                toast.error(error.message);
                return;
            }

            setSuccess(true);
            toast.success("Password updated successfully");

            // End the recovery session so the new password is actually used to log in.
            await supabase.auth.signOut();

            setTimeout(() => {
                router.push("/login");
            }, 2000);
        } catch {
            toast.error("Something went wrong. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    if (success) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-[hsl(var(--background))] p-6">
                <motion.div
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="w-full max-w-md text-center p-8 bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-2xl shadow-xl space-y-4"
                >
                    <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[hsl(var(--success))]/20 mb-6">
                        <CheckCircle2 className="h-8 w-8 text-[hsl(var(--success))]" />
                    </div>
                    <h2 className="text-2xl font-bold">Password Updated</h2>
                    <p className="text-[hsl(var(--muted-foreground))] mb-8">
                        Your password has been successfully reset.
                    </p>
                    <Button className="w-full" onClick={() => router.push("/login")}>
                        Go to Login
                    </Button>
                </motion.div>
            </div>
        );
    }

    return (
        <div className="flex min-h-screen">
            {/* Left Panel — Branding */}
            <motion.div
                initial={{ opacity: 0, x: -30 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.5 }}
                className="hidden lg:flex lg:w-1/2 flex-col justify-between bg-[hsl(var(--sidebar))] text-white p-12"
            >
                <div>
                    <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[hsl(var(--sidebar-accent))] font-bold text-lg">
                            AP
                        </div>
                        <span className="text-xl font-bold">AU Payroll</span>
                    </div>
                </div>

                <div className="space-y-6">
                    <h2 className="text-4xl font-bold leading-tight">
                        Secure your account
                    </h2>
                    <p className="text-lg text-white/60 max-w-md">
                        Please choose a strong password that you haven&apos;t used before.
                    </p>
                </div>

                <p className="text-sm text-white/40">
                    © {new Date().getFullYear()} AU Payroll. All rights reserved.
                </p>
            </motion.div>

            {/* Right Panel — Form */}
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.1 }}
                className="flex flex-1 items-center justify-center p-6 sm:p-12"
            >
                <div className="w-full max-w-md space-y-8">
                    {/* Mobile Logo */}
                    <div className="flex lg:hidden items-center gap-3 mb-8">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[hsl(var(--brand))] text-white font-bold text-lg">
                            AP
                        </div>
                        <span className="text-xl font-bold">AU Payroll</span>
                    </div>

                    {status === "verifying" && (
                        <div className="flex flex-col items-center justify-center gap-4 py-16 text-center">
                            <Loader2 className="h-8 w-8 animate-spin text-[hsl(var(--brand))]" />
                            <p className="text-[hsl(var(--muted-foreground))]">
                                Verifying your reset link…
                            </p>
                        </div>
                    )}

                    {status === "invalid" && (
                        <div className="space-y-6">
                            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--destructive))]/10 p-6 text-center">
                                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[hsl(var(--destructive))]/20 mb-4">
                                    <AlertTriangle className="h-6 w-6 text-[hsl(var(--destructive))]" />
                                </div>
                                <h3 className="text-lg font-semibold mb-2">Reset link not valid</h3>
                                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                    {linkError}
                                </p>
                            </div>
                            <Button className="w-full" onClick={() => router.push("/forgot-password")}>
                                Request a new reset link
                            </Button>
                            <Button variant="outline" className="w-full" onClick={() => router.push("/login")}>
                                Back to log in
                            </Button>
                        </div>
                    )}

                    {status === "ready" && (
                        <>
                            <div className="space-y-2">
                                <h1 className="text-3xl font-bold tracking-tight">Set new password</h1>
                                <p className="text-[hsl(var(--muted-foreground))]">
                                    Your new password must be {PASSWORD_RULE_TEXT}.
                                </p>
                                {accountEmail && (
                                    <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                        Resetting the password for{" "}
                                        <span className="font-medium text-[hsl(var(--foreground))]">
                                            {accountEmail}
                                        </span>
                                    </p>
                                )}
                            </div>

                            <form onSubmit={handleUpdatePassword} className="space-y-5">
                                <PasswordInput
                                    label="New Password"
                                    placeholder="Enter your new password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    required
                                />

                                <PasswordInput
                                    label="Confirm New Password"
                                    placeholder="Confirm your new password"
                                    value={confirmPassword}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    required
                                />

                                <Button type="submit" className="w-full mt-4" size="lg" loading={loading}>
                                    Reset Password
                                </Button>
                            </form>
                        </>
                    )}
                </div>
            </motion.div>
        </div>
    );
}
