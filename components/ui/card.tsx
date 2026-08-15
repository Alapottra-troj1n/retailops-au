import * as React from "react";
import { cn } from "@/lib/utils";

/* ============================================
   Card — The primary surface container
   ============================================ */

const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ className, ...props }, ref) => (
        <div
            ref={ref}
            className={cn(
                "rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--card-foreground))]",
                className
            )}

            {...props}
        />
    )
);
Card.displayName = "Card";

const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ className, ...props }, ref) => (
        <div ref={ref} className={cn("flex flex-col space-y-1.5 p-6", className)} {...props} />
    )
);
CardHeader.displayName = "CardHeader";

const CardTitle = React.forwardRef<HTMLHeadingElement, React.HTMLAttributes<HTMLHeadingElement>>(
    ({ className, ...props }, ref) => (
        <h3 ref={ref} className={cn("text-lg font-semibold leading-none tracking-tight", className)} {...props} />
    )
);
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<HTMLParagraphElement, React.HTMLAttributes<HTMLParagraphElement>>(
    ({ className, ...props }, ref) => (
        <p ref={ref} className={cn("text-sm text-[hsl(var(--muted-foreground))]", className)} {...props} />
    )
);
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ className, ...props }, ref) => (
        <div ref={ref} className={cn("p-6 pt-0", className)} {...props} />
    )
);
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ className, ...props }, ref) => (
        <div ref={ref} className={cn("flex items-center p-6 pt-0", className)} {...props} />
    )
);
CardFooter.displayName = "CardFooter";

import { useIsMobile } from "@/hooks/use-mobile";

interface MetricCardProps {
    title: string;
    value: string | number;
    description?: string;
    icon?: React.ReactNode;
    trend?: { value: number; label: string };
    className?: string;
    /**
     * Tighter phone layout for screens where the cards are a summary above the
     * real content, not the content itself.
     *
     * At the default size four cards cost roughly half a phone screen before a
     * single record is visible. Opt-in rather than the default, because on a
     * dashboard the cards ARE the page and the larger figure is right there.
     * Desktop is unaffected either way.
     */
    compact?: boolean;
}

function MetricCard({ title, value, description, icon, trend, className, compact }: MetricCardProps) {
    const isMobile = useIsMobile();
    const dense = isMobile && compact;

    return (
        <Card className={cn("animate-slide-up overflow-hidden", className)} title={dense ? title : undefined}>
            <CardContent className={cn("p-6", isMobile && "p-4", dense && "p-2.5")}>
                <div className={cn(
                    "flex items-start justify-between gap-3",
                    dense && "flex-row-reverse items-center justify-end gap-2"
                )}>
                    <div className={cn("space-y-1", dense && "min-w-0 space-y-0")}>
                        <p className={cn(
                            "text-sm font-medium text-[hsl(var(--muted-foreground))]",
                            isMobile && "text-xs",
                            // Dense drops the visible label — the icon carries it —
                            // but keeps it in the accessibility tree. A bare "8"
                            // with no name is meaningless to a screen reader, and
                            // the icon beside it is aria-hidden decoration. The
                            // card also gets a `title` so the label is recoverable
                            // by hover or long-press.
                            dense && "sr-only"
                        )}>
                            {title}
                        </p>
                        <p className={cn(
                            "text-3xl font-bold tracking-tight",
                            isMobile && "text-2xl",
                            dense && "truncate text-xl leading-tight"
                        )}>
                            {value}
                        </p>
                        {description && (
                            <p className="text-xs text-[hsl(var(--muted-foreground))]">{description}</p>
                        )}
                        {trend && (
                            <div className="flex items-center gap-1 mt-1">
                                <span
                                    className={cn(
                                        "text-xs font-medium",
                                        trend.value >= 0 ? "text-[hsl(var(--success))]" : "text-[hsl(var(--danger))]"
                                    )}
                                >
                                    {trend.value >= 0 ? "↑" : "↓"} {Math.abs(trend.value)}%
                                </span>
                                <span className="text-xs text-[hsl(var(--muted-foreground))]">{trend.label}</span>
                            </div>
                        )}
                    </div>
                    {icon && (
                        <div className={cn(
                            "flex shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]",
                            isMobile ? "h-10 w-10" : "h-12 w-12",
                            dense && "h-9 w-9 rounded-lg"
                        )}>
                            {React.isValidElement(icon)
                                ? React.cloneElement(icon as React.ReactElement<any>, { size: dense ? 18 : isMobile ? 20 : 24 })
                                : icon
                            }
                        </div>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}

export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter, MetricCard };
