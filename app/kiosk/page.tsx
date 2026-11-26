"use client";

import React, { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Clock, ArrowLeft, LogOut, CheckCircle2, ClipboardList, Receipt } from "lucide-react";
import { apiGet, apiPost } from "@/lib/api-client";
import { toast } from "sonner";
import { EventType } from "@/types/database";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";

type KioskAction = {
    type: EventType;
    label: string;
    variant: 'default' | 'outline' | 'destructive';
};

export default function KioskPage() {
    const [currentTime, setCurrentTime] = useState(new Date());
    const [kioskTimezone, setKioskTimezone] = useState("Australia/Sydney");
    const [step, setStep] = useState<'id' | 'board' | 'success'>('id');
    const [employeeId, setEmployeeId] = useState("");
    const [employeeData, setEmployeeData] = useState<{ name: string; available_actions: KioskAction[] } | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [lastAction, setLastAction] = useState<string>("");
    const [checklistError, setChecklistError] = useState<{ tasks: string[], message: string } | null>(null);
    // Sales Entry task not submitted (lib/sales-entry-server.ts). Its own pop-up: there is no skip.
    const [salesRequired, setSalesRequired] = useState(false);
    /** Set when the owner sent the sales back: the pop-up says so, with their reason. */
    const [salesRejection, setSalesRejection] = useState<{ reason: string | null } | null>(null);

    // Timers for auto-reset
    const resetTimerRef = useRef<NodeJS.Timeout | null>(null);

    // Live clock & Timezone fetch
    useEffect(() => {
        // Fetch the kiosk's business timezone once on mount
        apiGet('/kiosk/settings')
            .then((res: any) => {
                if (res.timezone) setKioskTimezone(res.timezone);
            })
            .catch(console.error);

        const timer = setInterval(() => setCurrentTime(new Date()), 1000);
        return () => clearInterval(timer);
    }, []);

    const resetToHome = () => {
        if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
        setStep('id');
        setEmployeeId("");
        setEmployeeData(null);
        setLastAction("");
        setChecklistError(null);
        setSalesRequired(false);
        setSalesRejection(null);
        setIsLoading(false);
    };

    const handleIdentify = async (val?: string) => {
        const idToSubmit = val || employeeId;
        if (idToSubmit.length !== 4) return;

        setIsLoading(true);
        try {
            const res: any = await apiGet(`/attendance/kiosk/status?employee_id=${idToSubmit}`);
            setEmployeeData({
                name: res.employee_name,
                available_actions: res.available_actions
            });
            setStep('board');

            // Auto reset if inactive on board for 15 seconds
            startAutoReset(15000);
        } catch (err: any) {
            toast.error(err.message || "Invalid Employee ID");
            setEmployeeId("");
        } finally {
            setIsLoading(false);
        }
    };

    const handleKeypadPress = (digit: string) => {
        if (employeeId.length < 4) {
            const newId = employeeId + digit;
            setEmployeeId(newId);
            if (newId.length === 4) {
                handleIdentify(newId);
            }
        }
    };

    const handleBackspace = () => {
        setEmployeeId(employeeId.slice(0, -1));
    };

    const handleAction = async (action: KioskAction) => {
        setIsLoading(true);
        try {
            const res: any = await apiPost("/attendance/kiosk", {
                employee_id: employeeId.toUpperCase(),
                event_type: action.type
            });

            setLastAction(action.label);
            setStep('success');

            // Reset to home after 3 seconds
            startAutoReset(3000);
        } catch (err: any) {
            // Handle checklist validation error gracefully without throwing console red flags
            if (err.message?.startsWith('Sales Entry Required')) {
                const details = (err as { details?: { sales_rejected?: boolean; rejection_reason?: string | null } }).details;
                const rejected = details?.sales_rejected || err.message.includes('sent your sales back');
                // The reason rides in the message too (the API client drops object details).
                const quoted = /sent your sales back\. "([\s\S]*)" Fix it/.exec(err.message)?.[1] ?? null;
                setSalesRejection(rejected ? { reason: details?.rejection_reason ?? quoted } : null);
                setSalesRequired(true);
                // The PIN screen's 15 s reset was still running behind this
                // pop-up and could close it before it was read.
                startAutoReset(30000);
            } else if (err.message?.includes('Incomplete Checklist')) {
                // The tasks still to do, by name (the route sends them as details).
                const tasks = Array.isArray(err.details) ? err.details.filter((t: unknown): t is string => typeof t === 'string' && t.trim() !== '') : [];
                setChecklistError({
                    tasks,
                    message: tasks.length > 0
                        ? `You can't clock out yet. ${tasks.length === 1 ? 'This required task is' : 'These required tasks are'} still to do:`
                        : err.message.replace(/^Incomplete Checklist:\s*/, ''),
                });
                // Long enough to read the list before the kiosk resets.
                startAutoReset(30000);
            } else {
                console.error('[Kiosk Action Error]', err);
                toast.error(err.message || "Action failed");
            }
        } finally {
            setIsLoading(false);
        }
    };

    const startAutoReset = (ms: number) => {
        if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
        resetTimerRef.current = setTimeout(resetToHome, ms);
    };

    return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[hsl(var(--background))] p-4 overflow-hidden">

            {/* Minimalist Clock Header */}
            <div className="mb-12 flex flex-col items-center animate-in fade-in slide-in-from-top-4 duration-700">
                <Clock className="mb-4 text-[hsl(var(--brand))]" size={48} />
                <h1 className="text-6xl sm:text-7xl font-bold tracking-tight text-[hsl(var(--foreground))] tabular-nums">
                    {currentTime.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: kioskTimezone })}
                </h1>
                <p className="mt-2 text-lg text-[hsl(var(--muted-foreground))]">
                    {currentTime.toLocaleDateString("en-AU", { weekday: "long", month: "long", day: "numeric", timeZone: kioskTimezone })}
                </p>
            </div>

            {/* Kiosk Terminal Box */}
            <div className={`w-full max-w-lg rounded-3xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 md:p-12 shadow-2xl transition-all duration-500`}>

                {step === 'id' && (
                    <div className="animate-in fade-in zoom-in-95 duration-300">
                        <div className="mb-10 text-center">
                            <h2 className="text-3xl font-bold">Welcome</h2>
                            <p className="text-[hsl(var(--muted-foreground))]">Enter your 4-digit ID to begin</p>
                        </div>

                        <div className="flex justify-center gap-3 mb-10">
                            {[0, 1, 2, 3].map((i) => (
                                <div
                                    key={i}
                                    className={`h-16 w-16 rounded-2xl border-2 flex items-center justify-center text-3xl font-black transition-all ${employeeId.length > i
                                        ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))]/5 text-[hsl(var(--brand))]"
                                        : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]"
                                        }`}
                                >
                                    {employeeId[i] || ""}
                                </div>
                            ))}
                        </div>

                        <div className="grid grid-cols-3 gap-3 max-w-[320px] mx-auto">
                            {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((key) => (
                                <Button
                                    key={key}
                                    variant="ghost"
                                    className={`h-16 text-2xl font-bold rounded-2xl transition-all ${!key ? "invisible" : "hover:bg-[hsl(var(--muted))] active:scale-90"
                                        } ${key === "⌫" ? "text-[hsl(var(--danger))]" : ""}`}
                                    onClick={() => key === "⌫" ? handleBackspace() : key && handleKeypadPress(key)}
                                    disabled={isLoading}
                                >
                                    {key}
                                </Button>
                            ))}
                        </div>
                    </div>
                )}

                {step === 'board' && employeeData && (
                    <div className="animate-in fade-in slide-in-from-right-8 duration-500">
                        <div className="mb-10 flex items-center justify-between">
                            <div>
                                <h2 className="text-sm font-medium uppercase tracking-widest text-[hsl(var(--muted-foreground))]">Identified Employee</h2>
                                <h3 className="text-3xl font-black text-[hsl(var(--brand))]">{employeeData.name}</h3>
                            </div>
                            <Button
                                variant="ghost"
                                size="icon"
                                onClick={resetToHome}
                                className="h-12 w-12 rounded-full hover:bg-[hsl(var(--danger))]/10 hover:text-[hsl(var(--danger))]"
                            >
                                <LogOut size={24} />
                            </Button>
                        </div>

                        <div className="grid grid-cols-1 gap-4">
                            {employeeData.available_actions.map((action) => (
                                <Button
                                    key={action.type}
                                    variant={action.variant === 'destructive' ? 'danger' : 'default'}
                                    className={`h-24 text-2xl font-bold rounded-2xl shadow-lg border-b-4 active:border-b-0 active:translate-y-1 transition-all
                                        ${action.variant === 'outline' ? 'bg-white text-black border-2 border-black hover:bg-black hover:text-white dark:invert' : ''}
                                    `}
                                    onClick={() => handleAction(action)}
                                    disabled={isLoading}
                                >
                                    {action.label}
                                </Button>
                            ))}
                        </div>

                        <div className="mt-8 flex justify-center">
                            <Button variant="ghost" onClick={resetToHome} className="text-[hsl(var(--muted-foreground))]">
                                <ArrowLeft className="mr-2" size={18} />
                                Back to Start
                            </Button>
                        </div>
                    </div>
                )}

            {/* Sales Entry Required Modal — clock-out is refused until the docket is submitted */}
            <Dialog open={salesRequired} onOpenChange={(open) => { if (!open) setSalesRequired(false); }}>
                <DialogContent className="sm:max-w-md text-center">
                    <DialogHeader>
                        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]">
                            <Receipt size={32} />
                        </div>
                        <DialogTitle className="text-2xl font-bold text-[hsl(var(--foreground))]">
                            {salesRejection ? "Sales sent back" : "Sales entry required"}
                        </DialogTitle>
                        <DialogDescription className="text-base mt-2 text-[hsl(var(--foreground))]">
                            {salesRejection
                                ? <>The owner sent your sales back{salesRejection.reason ? <>: “{salesRejection.reason}”</> : "."} Fix them before you clock out.</>
                                : "You have not submitted your sales for this shift yet."}
                        </DialogDescription>
                    </DialogHeader>

                    <ol className="space-y-2 py-4 text-left text-sm text-[hsl(var(--muted-foreground))]">
                        <li><span className="font-bold text-[hsl(var(--brand))]">1.</span> Open <strong>My Shifts</strong> in the app — we have sent you a notification.</li>
                        {salesRejection ? (
                            <li><span className="font-bold text-[hsl(var(--brand))]">2.</span> Open the sales entry, fix it, and tap <strong>Resubmit for approval</strong>, then clock out here.</li>
                        ) : (
                            <>
                                <li><span className="font-bold text-[hsl(var(--brand))]">2.</span> Photograph the end-of-shift report and the safe-drop slip.</li>
                                <li><span className="font-bold text-[hsl(var(--brand))]">3.</span> Check the figures, submit, then clock out here.</li>
                            </>
                        )}
                    </ol>

                    <DialogFooter className="flex-col sm:flex-col gap-2 w-full mt-2">
                        <Button
                            className="w-full h-12 text-lg font-bold"
                            onClick={() => setSalesRequired(false)}
                        >
                            I Understand
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Checklist Error Modal */}
            <Dialog open={!!checklistError} onOpenChange={(open) => { if (!open) setChecklistError(null); }}>
                <DialogContent className="sm:max-w-md text-center border-[hsl(var(--danger))]/20">
                    <DialogHeader>
                        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[hsl(var(--danger))]/10 text-[hsl(var(--danger))]">
                            <ClipboardList size={32} />
                        </div>
                        <DialogTitle className="text-2xl font-bold text-[hsl(var(--danger))]">Checklist Incomplete</DialogTitle>
                        <DialogDescription className="text-base mt-2 text-[hsl(var(--foreground))]">
                            {checklistError?.message}
                        </DialogDescription>
                    </DialogHeader>
                    
                    {checklistError && checklistError.tasks.length > 0 && (
                        <ul className="space-y-2 text-left">
                            {checklistError.tasks.map((task, i) => (
                                <li key={`${task}-${i}`} className="flex items-start gap-2.5 rounded-lg border border-[hsl(var(--danger))]/25 bg-[hsl(var(--danger))]/5 px-3.5 py-2.5 text-base font-semibold text-[hsl(var(--foreground))]">
                                    <ClipboardList size={18} className="mt-0.5 shrink-0 text-[hsl(var(--danger))]" aria-hidden="true" />
                                    <span>{task}</span>
                                </li>
                            ))}
                        </ul>
                    )}

                    <div className="py-4">
                        <p className="text-sm text-[hsl(var(--muted-foreground))]">
                            Open My Shifts in the app, finish {checklistError?.tasks.length === 1 ? 'it' : 'them'} or mark {checklistError?.tasks.length === 1 ? 'it' : 'them'} N/A, then clock out again.
                        </p>
                    </div>

                    <DialogFooter className="flex-col sm:flex-col gap-2 w-full mt-2">
                        <Button
                            className="w-full h-12 text-lg font-bold bg-[hsl(var(--foreground))] text-[hsl(var(--background))] hover:bg-[hsl(var(--foreground))]/90"
                            onClick={() => setChecklistError(null)}
                        >
                            I Understand
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

                {step === 'success' && (
                    <div className="flex flex-col items-center justify-center py-12 animate-in fade-in zoom-in duration-500">
                        <div className="mb-6 flex h-24 w-24 items-center justify-center rounded-full bg-[hsl(var(--success))]/20 text-[hsl(var(--success))]">
                            <CheckCircle2 size={64} />
                        </div>
                        <h2 className="text-4xl font-black mb-2">Success!</h2>
                        <p className="text-xl text-[hsl(var(--muted-foreground))] text-center">
                            {employeeData?.name} - {lastAction} successful.
                        </p>

                        <p className="mt-8 text-sm text-[hsl(var(--muted-foreground))] animate-pulse">
                            Resetting for next employee...
                        </p>
                    </div>
                )}
            </div>

            <p className="mt-8 text-sm text-[hsl(var(--muted-foreground))] opacity-50">
                Shared Kiosk Mode • Authorized Device
            </p>
        </div>
    );
}
