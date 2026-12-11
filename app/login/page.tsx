"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input, PasswordInput } from "@/components/ui";
import { toast } from "sonner";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Zap, CheckCircle } from "lucide-react";
import { AuthBrandPanel } from "@/components/brand/auth-panel";
import { BrandLockup } from "@/components/brand/logo";

export default function LoginPage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [loading, setLoading] = useState(false);

    React.useEffect(() => {
        if (searchParams.get("confirmed") === "true") {
            toast.success("Email verified successfully! You can now sign in.", {
                icon: <CheckCircle className="text-[hsl(var(--success))]" size={18} />,
                duration: 5000,
            });
        }
    }, [searchParams]);

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!email || !password) {
            toast.error("Please fill in all fields");
            return;
        }

        setLoading(true);
        try {
            const res = await fetch("/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password }),
            });
            const data = await res.json();

            if (!data.success) {
                toast.error(data.error || "Login failed");
                return;
            }

            toast.success("Welcome back!");

            // Session cookie is now set — trigger push subscription sync so any
            // previously-granted permission gets saved to push_subscriptions DB.
            if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                window.dispatchEvent(new CustomEvent('trigger-push-subscribe'));
            }

            // Where to go is decided by the server (app/api/auth/login), which
            // is the only place that knows a custom role's permission matrix and
            // therefore which page that person can actually open. Re-deriving it
            // here from `role` alone cannot work: a custom role has no fixed
            // landing page, and the previous version pushed /manager/dashboard
            // and relied on the middleware bouncing onward — so a successful
            // login navigated to a forbidden page and hoped for a redirect.
            const role = data.data?.role || data.data?.user?.role;
            // ?next= sends a person back to where sign-in interrupted them,
            // e.g. the ChatGPT consent page (/oauth/authorize). Same-site
            // paths only: "//evil.com" or a full URL would be an open redirect.
            const next = searchParams.get("next");
            const safeNext = next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : null;
            const destination =
                safeNext ??
                data.data?.redirect ??
                (role === "owner" ? "/owner/dashboard"
                    : role === "manager" ? "/manager/dashboard"
                        : role === "supervisor" ? "/supervisor/dashboard"
                            : "/employee/dashboard");

            // replace(), not push(): the login form should not sit in the back
            // stack for a signed-in user to reach with the Back button.
            router.replace(destination);
        } catch {
            toast.error("Something went wrong. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="flex min-h-screen">
            {/* Left Panel — Branding */}
            <AuthBrandPanel
                title={
                    <>
                        Workforce management,
                        <br />
                        <span className="text-white/70">simplified.</span>
                    </>
                }
                description={
                    <>
                        Rosters, timesheets, leave, payroll — all in one platform.
                        Built for Australian businesses.
                    </>
                }
            >
                <div className="flex gap-6 pt-4">
                    {[
                        { label: "Businesses", value: "500+" },
                        { label: "Employees", value: "10k+" },
                        { label: "Payrolls Run", value: "50k+" },
                    ].map((stat) => (
                        <div key={stat.label}>
                            <p className="text-2xl font-bold">{stat.value}</p>
                            <p className="text-sm text-white/60">{stat.label}</p>
                        </div>
                    ))}
                </div>
            </AuthBrandPanel>

            {/* Right Panel — Login Form */}
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.1 }}
                className="flex flex-1 items-center justify-center p-6 sm:p-12"
            >
                <div className="w-full max-w-md space-y-8">
                    {/* Mobile Logo */}
                    <BrandLockup className="mb-8 lg:hidden" />

                    <div className="space-y-2">
                        <h1 className="text-3xl font-bold tracking-tight">
                            Welcome back
                        </h1>
                        <p className="text-[hsl(var(--muted-foreground))]">
                            Sign in to your account to continue
                        </p>
                    </div>

                    <form onSubmit={handleLogin} className="space-y-5">
                        <Input
                            label="Email address"
                            type="email"
                            name="email"
                            placeholder="you@company.com"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            autoComplete="email"
                        />

                        <PasswordInput
                            label="Password"
                            name="password"
                            placeholder="Enter your password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            autoComplete="current-password"
                        />

                        <div className="flex items-center justify-between">
                            <label className="flex items-center gap-2 text-sm">
                                <input type="checkbox" className="rounded border-[hsl(var(--input))]" />
                                <span className="text-[hsl(var(--muted-foreground))]">Remember me</span>
                            </label>
                            <Link
                                href="/forgot-password"
                                className="text-sm text-[hsl(var(--brand))] hover:underline"
                            >
                                Forgot password?
                            </Link>
                        </div>

                        <Button type="submit" className="w-full" size="lg" loading={loading}>
                            Sign in
                            <ArrowRight size={18} />
                        </Button>
                    </form>

                    <div className="relative">
                        <div className="absolute inset-0 flex items-center">
                            <span className="w-full border-t border-[hsl(var(--border))]" />
                        </div>
                        <div className="relative flex justify-center text-xs uppercase">
                            <span className="bg-[hsl(var(--background))] px-2 text-[hsl(var(--muted-foreground))]">
                                New to RetailOps AU?
                            </span>
                        </div>
                    </div>

                    <Link href="/register">
                        <Button variant="outline" className="w-full" size="lg">
                            <Zap size={18} />
                            Create your business account
                        </Button>
                    </Link>
                </div>
            </motion.div>
        </div>
    );
}