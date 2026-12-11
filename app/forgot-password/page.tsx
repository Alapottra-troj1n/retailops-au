"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { ArrowLeft, Mail } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getPublicSiteUrl } from "@/lib/utils/url";
import { AuthBrandPanel } from "@/components/brand/auth-panel";
import { BrandLockup } from "@/components/brand/logo";

export default function ForgotPasswordPage() {
    const router = useRouter();
    const [email, setEmail] = useState("");
    const [loading, setLoading] = useState(false);
    const [sent, setSent] = useState(false);

    const handleReset = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!email) {
            toast.error("Please enter your email address");
            return;
        }

        setLoading(true);
        try {
            const supabase = createClient();
            // Must be a single fixed origin that is present in Supabase's
            // Redirect URL allow-list — an unlisted redirect_to is silently
            // replaced with the dashboard Site URL, which drops the user on the
            // wrong page (or the wrong deployment) instead of /reset-password.
            const { error } = await supabase.auth.resetPasswordForEmail(email, {
                redirectTo: `${getPublicSiteUrl()}/reset-password`,
            });

            if (error) {
                toast.error(error.message);
                return;
            }

            setSent(true);
        } catch (err) {
            toast.error("Something went wrong. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="flex min-h-screen">
            {/* Left Panel — Branding (Same as Login) */}
            <AuthBrandPanel
                title={
                    <>
                        Secure access to your
                        <br />
                        account.
                    </>
                }
                description="Reset your password to regain access to your dashboard, rosters, and timesheets."
            />

            {/* Right Panel — Form */}
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.1 }}
                className="flex flex-1 items-center justify-center p-6 sm:p-12"
            >
                <div className="w-full max-w-md space-y-8">
                    {/* Mobile Logo */}
                    <BrandLockup className="lg:hidden" />

                    <div className="space-y-2">
                        <h1 className="text-3xl font-bold tracking-tight">Forgot password?</h1>
                        <p className="text-[hsl(var(--muted-foreground))]">
                            No worries, we'll send you reset instructions.
                        </p>
                    </div>

                    {sent ? (
                        <div className="space-y-6">
                            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--success))]/10 p-6 text-center">
                                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[hsl(var(--success))]/20 mb-4">
                                    <Mail className="h-6 w-6 text-[hsl(var(--success))]" />
                                </div>
                                <h3 className="text-lg font-semibold mb-2">Check your email</h3>
                                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                    We sent a password reset link to <br /><span className="font-medium text-[hsl(var(--foreground))]">{email}</span>
                                </p>
                            </div>
                            <Button variant="outline" className="w-full" onClick={() => router.push("/login")}>
                                <ArrowLeft size={16} className="mr-2" /> Back to log in
                            </Button>
                        </div>
                    ) : (
                        <form onSubmit={handleReset} className="space-y-5">
                            <Input
                                label="Email address"
                                type="email"
                                placeholder="name@company.com"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                autoComplete="email"
                                required
                            />

                            <Button type="submit" className="w-full" size="lg" loading={loading}>
                                Reset password
                            </Button>

                            <div className="text-center pt-4">
                                <Link
                                    href="/login"
                                    className="text-sm text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors inline-flex items-center gap-2"
                                >
                                    <ArrowLeft size={14} /> Back to log in
                                </Link>
                            </div>
                        </form>
                    )}
                </div>
            </motion.div>
        </div>
    );
}
