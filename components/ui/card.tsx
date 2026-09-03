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
        <Card className={cn("animate-slide-up overflow-hidden", className)} title={title}>
            <CardContent className={cn("p-3.5 sm:p-5 lg:p-6", dense && "p-2.5 sm:p-3.5")}>
                <div className={cn(
                    "flex items-start justify-between gap-2 sm:gap-3",
                    dense && "items-center justify-between gap-2"
                )}>
                    <div className={cn("min-w-0 flex-1 space-y-0.5 sm:space-y-1", dense && "space-y-0")}>
                        <p className={cn(
                            "text-xs sm:text-sm font-medium text-[hsl(var(--muted-foreground))] truncate",
                            dense && "text-[11px] leading-tight"
                        )}>
                            {title}
                        </p>
                        <p className={cn(
                            "text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight truncate",
                            dense && "text-base sm:text-lg lg:text-2xl leading-tight"
                        )}>
                            {value}
                        </p>
                        {description && !dense && (
                            <p className="text-[11px] sm:text-xs text-[hsl(var(--muted-foreground))] line-clamp-1">{description}</p>
                        )}
                        {trend && (
                            <div className="flex items-center gap-1 mt-0.5 sm:mt-1">
                                <span
                                    className={cn(
                                        "text-[10px] sm:text-xs font-medium",
                                        trend.value >= 0 ? "text-[hsl(var(--success))]" : "text-[hsl(var(--danger))]"
                                    )}
                                >
                                    {trend.value >= 0 ? "↑" : "↓"} {Math.abs(trend.value)}%
                                </span>
                                <span className="text-[10px] sm:text-xs text-[hsl(var(--muted-foreground))] truncate">{trend.label}</span>
                            </div>
                        )}
                    </div>
                    {icon && (
                        <div className={cn(
                            "flex shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]",
                            "h-9 w-9 sm:h-10 sm:w-10 lg:h-12 lg:w-12",
                            dense && "h-7.5 w-7.5 sm:h-9 sm:w-9 rounded-md sm:rounded-lg"
                        )}>
                            {React.isValidElement(icon)
                                ? React.cloneElement(icon as React.ReactElement<any>, { size: dense ? 15 : isMobile ? 18 : 24 })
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
