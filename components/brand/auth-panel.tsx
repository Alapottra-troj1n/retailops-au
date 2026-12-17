"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { BrandLockup } from "@/components/brand/logo";
import { APP_NAME } from "@/lib/brand";

/**
 * The left half of the sign-in, forgot-password and reset-password screens on
 * a desktop (hidden below 1024px, where each page shows its own small lockup).
 *
 * One component so the three screens cannot drift apart again. Before this the
 * panels were three copies: one put an indigo logo tile and an indigo word on
 * an indigo ground, and two set white text on the near-white sidebar token, so
 * part of each was invisible.
 *
 * The ground is --brand-deep with a faint ruled grid — the roster sheet — fading
 * out toward the bottom. White text on it measures over 13:1.
 */
export function AuthBrandPanel({
    title,
    description,
    children,
}: {
    title: React.ReactNode;
    description: React.ReactNode;
    /** Optional extra row under the description. */
    children?: React.ReactNode;
}) {
    return (
        <motion.div
            initial={{ opacity: 0, x: -30 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.5 }}
            className="relative hidden overflow-hidden bg-[hsl(var(--brand-deep))] p-12 text-white lg:flex lg:w-1/2 lg:flex-col lg:justify-between"
        >
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(to_right,#fff_1px,transparent_1px),linear-gradient(to_bottom,#fff_1px,transparent_1px)] [background-size:56px_56px] [mask-image:linear-gradient(to_bottom,#000,transparent_85%)]"
            />

            <div className="relative">
                <BrandLockup tone="inverse" />
            </div>

            <div className="relative space-y-6">
                <h2 className="text-4xl font-bold leading-tight tracking-tight">{title}</h2>
                <p className="max-w-md text-lg text-white/75">{description}</p>
                {children}
            </div>

            <p className="relative text-sm text-white/60">
                © {new Date().getFullYear()} {APP_NAME}. All rights reserved.
            </p>
        </motion.div>
    );
}
