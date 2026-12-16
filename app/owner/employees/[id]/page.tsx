"use client";

import React, { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet, apiPut, apiPost, apiDelete, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { useModulePermissions } from "@/hooks/use-permissions";
import {
    MoveLeft, Save, Trash2, Shield, Plus, Edit3, AlertTriangle, ChevronDown,
    Phone, Mail, MoreHorizontal, KeyRound,
} from "lucide-react";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { EmployeeShifts } from "./components/employee-shifts";
import { EmployeeTimesheets } from "./components/employee-timesheets";
import { EmployeeLeave } from "./components/employee-leave";
import { PayrollDetailsFields, type SectionShellProps } from "@/components/payroll/payroll-details-fields";
import { PAYROLL_DETAIL_FIELDS } from "@/lib/employee-columns";
import { isValidPassword, PASSWORD_TOO_SHORT, PASSWORD_RULE_TEXT } from "@/lib/utils/password";
import { BaseLevelPicker, CustomRolesPicker, type CustomRoleOption } from "@/components/employees/custom-roles-picker";
import { useConfirm } from "@/components/ui/use-confirm";

/** Role ids held, primary first, from an employee record. */
const heldRoleIds = (emp: any): string[] =>
    Array.isArray(emp?.custom_roles) && emp.custom_roles.length > 0
        ? emp.custom_roles.map((r: any) => r.role_id)
        : emp?.custom_role_id ? [emp.custom_role_id] : [];

type TabKey = "profile" | "employment" | "access" | "shifts" | "timesheets" | "leave";

/** Tab from the URL, including the names used before the redesign. */
function toTabKey(raw: string | null): TabKey {
    switch (raw) {
        case "employment": case "shifts": case "timesheets": case "leave": case "access": case "profile":
            return raw;
        case "auth": case "security":
            return "access";
        default: // "overview", "general", "compliance", or nothing
            return "profile";
    }
}

/** The one white sheet a tab's content sits on; sections divide it. */
function Sheet({ children }: { children: React.ReactNode }) {
    return (
        <div className="-mx-4 divide-y divide-[hsl(var(--border))] overflow-hidden border-y border-[hsl(var(--border))] bg-[hsl(var(--card))] sm:mx-0 sm:rounded-xl sm:border-x">
            {children}
        </div>
    );
}

/** Which sections this owner has folded away, remembered on this device only. */
const COLLAPSED_KEY = "employee-detail:collapsed-sections";

function readCollapsed(): Set<string> {
    try {
        const raw = window.localStorage.getItem(COLLAPSED_KEY);
        return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
        return new Set(); // private window, blocked storage: everything open
    }
}

/** Storage is only written by this page, so there is nothing to subscribe to. */
const noopSubscribe = () => () => {};

function rememberCollapsed(id: string, collapsed: boolean) {
    try {
        const set = readCollapsed();
        if (collapsed) set.add(id);
        else set.delete(id);
        window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]));
    } catch {
        // Not remembered; the section still toggles.
    }
}

/**
 * One section of a tab's sheet. With a title it collapses: the heading is the
 * toggle, so the long Employment & pay tab can be folded to the one part being
 * worked on. The folded state is remembered per device and read after mount —
 * never during render, which would break hydration.
 */
function Section({
    title, description, action, children,
}: { title?: string; description?: string; action?: React.ReactNode; children: React.ReactNode }) {
    const id = title ? title.toLowerCase().replace(/[^a-z0-9]+/g, "-") : undefined;
    const panelId = React.useId();
    // The remembered state, read from storage on the client and "open" on the
    // server, so the first render matches what the server sent.
    const rememberedClosed = React.useSyncExternalStore(
        noopSubscribe,
        () => (id ? readCollapsed().has(id) : false),
        () => false
    );
    const [toggled, setToggled] = useState<boolean | null>(null);
    const open = toggled ?? !rememberedClosed;

    if (!title) {
        return <section className="px-5 py-6 sm:px-6">{children}</section>;
    }

    const toggle = () => {
        rememberCollapsed(id!, open);
        setToggled(!open);
    };

    return (
        <section className="px-5 sm:px-6">
            <div className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold text-[hsl(var(--foreground))]">
                        <button
                            type="button"
                            onClick={toggle}
                            aria-expanded={open}
                            aria-controls={panelId}
                            className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 py-1 text-left sm:min-h-0 transition-colors hover:bg-[hsl(var(--muted))]/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/25"
                        >
                            <ChevronDown
                                size={18}
                                aria-hidden="true"
                                className={cn(
                                    "shrink-0 text-[hsl(var(--muted-foreground))] transition-transform duration-200",
                                    !open && "-rotate-90"
                                )}
                            />
                            <span className="truncate">{title}</span>
                        </button>
                    </h2>
                    {description && open && (
                        <p className="mt-0.5 pl-6.5 text-sm text-[hsl(var(--muted-foreground))]">{description}</p>
                    )}
                </div>
                {open && action}
            </div>
            <div id={panelId} hidden={!open} className="pb-6">
                {children}
            </div>
        </section>
    );
}

/** The payroll block's three sections, collapsible like the rest of the page. */
function PayrollSection({ title, description, children }: SectionShellProps) {
    return <Section title={title} description={description}>{children}</Section>;
}

/** A native select that looks like the Input beside it. */
function SelectField({
    label, value, onChange, options, required, disabled, placeholder, hint,
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: [string, string][];
    required?: boolean;
    disabled?: boolean;
    placeholder?: string;
    hint?: string;
}) {
    const id = React.useId();
    return (
        <div className="space-y-1.5">
            <label htmlFor={id} className="text-sm font-medium text-[hsl(var(--foreground))]">
                {label}
                {required && !value && <span className="ml-0.5 text-[hsl(var(--danger))]">*</span>}
            </label>
            <select
                id={id}
                value={value}
                disabled={disabled}
                onChange={(e) => onChange(e.target.value)}
                className="flex h-10 w-full rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 text-base transition-colors focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm"
            >
                {placeholder && <option value="" disabled>{placeholder}</option>}
                {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
            </select>
            {hint && <p className="text-xs text-[hsl(var(--muted-foreground))]">{hint}</p>}
        </div>
    );
}

export default function OwnerEmployeeDetailPage() {
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const queryClient = useQueryClient();
    const employeeId = params.id as string;

    // One level of tabs, kept in the URL so a refresh or a shared link lands on
    // the same one. Names from before the redesign still resolve.
    const [activeTab, setActiveTab] = useState<TabKey>(() => toTabKey(searchParams.get('tab')));
    const changeTab = (next: TabKey) => {
        setActiveTab(next);
        const params = new URLSearchParams(searchParams.toString());
        params.set('tab', next);
        router.replace(`?${params.toString()}`, { scroll: false });
    };

    const [editing, setEditing] = useState(false);
    const [formData, setFormData] = useState<any>(null);
    const [confirm, confirmDialog] = useConfirm();
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);

    // Rate update state
    const [rateOpen, setRateOpen] = useState(false);
    const [newRate, setNewRate] = useState("");
    const [effectiveFrom, setEffectiveFrom] = useState("");
    const [saturdayMultiplier, setSaturdayMultiplier] = useState("1.25");
    const [sundayMultiplier, setSundayMultiplier] = useState("1.50");
    const [publicHolidayMultiplier, setPublicHolidayMultiplier] = useState("2.50");
    const [eveningRate, setEveningRate] = useState("");
    const [eveningStartTime, setEveningStartTime] = useState("");
    const [eveningEndTime, setEveningEndTime] = useState("");
    const [editingRateId, setEditingRateId] = useState<string | null>(null);

    // Reset password state
    const [resetModalOpen, setResetModalOpen] = useState(false);
    const [resetPassword, setResetPassword] = useState("");

    // Owner-defined roles, for the System Access Level dropdown. Owner-only
    // endpoint; a manager viewing this page simply gets an empty list and the
    // three built-in options, which is the correct behaviour — only owners may
    // assign a custom role anyway (enforced in the PUT handler).
    const { data: customRoles } = useQuery<CustomRoleOption[]>({
        queryKey: ["custom-roles"],
        queryFn: () => apiGet<any[]>("/roles"),
        retry: false,
    });

    // Reset password form when dialog closes
    useEffect(() => {
        if (!resetModalOpen) {
            setResetPassword("");
        }
    }, [resetModalOpen]);

    // Reset rate form when dialog closes
    useEffect(() => {
        if (!rateOpen) {
            setEditingRateId(null);
            setNewRate("");
            setEffectiveFrom("");
            setSaturdayMultiplier("1.25");
            setSundayMultiplier("1.50");
            setPublicHolidayMultiplier("2.50");
            setEveningRate("");
            setEveningStartTime("");
            setEveningEndTime("");
        }
    }, [rateOpen]);

    const { data: employee, isLoading: isLoadingEmployee } = useQuery({
        queryKey: ["employee", employeeId],
        queryFn: () => apiGet<any>(`/employees/${employeeId}`),
        enabled: !!employeeId,
    });



    const { data: rateHistory, isLoading: isLoadingRates } = useQuery({
        queryKey: ["employeeRates", employeeId],
        queryFn: () => apiGet<any[]>(`/employees/${employeeId}/rates`),
        enabled: !!employeeId,
    });

    // Initialize form data when employee loads
    useEffect(() => {
        if (employee && (!editing || !formData)) {
            // Normalize the employee data to handle both old and new field names
            const normalizedData = {
                ...employee,
                // Handle date_of_birth vs dob
                date_of_birth: employee.date_of_birth || employee.dob || "",
                // Handle bank details - use individual fields
                bank_account_name: employee.bank_account_name || "",
                bank_bsb: employee.bank_bsb || "",
                bank_account_number: employee.bank_account_number || "",
                abn: employee.abn || "",
                tfn: employee.tfn || "",
                can_order_liquor: employee.can_order_liquor ?? false,
                can_edit_past_shifts: employee.can_edit_past_shifts ?? false,
                // Every custom role held, primary first — an array, so it is
                // compared below through `custom_role_key`, a scalar.
                custom_role_ids: heldRoleIds(employee),
                primary_custom_role_id: heldRoleIds(employee)[0] ?? null,
                custom_role_key: heldRoleIds(employee).join(','),
            };

            // Scalar check to prevent infinite loop
            const fieldsToVerify = [
                'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
                'emergency_contact_name', 'emergency_contact_phone',
                'bank_account_name', 'bank_bsb', 'bank_account_number',
                'abn', 'tfn', 'role_title', 'role', 'employment_type',
                // The custom roles decide what this person can open, and leaving
                // them out of this check meant a change of roles changed nothing
                // here: `role` reads the same on both sides, every other field
                // matches, so the form was judged up-to-date and kept the
                // previous roles. Compared as a joined key — the array itself is
                // a new object on every render and would never compare equal.
                'custom_role_key',
                'pay_cycle', 'status', 'can_order_liquor', 'can_edit_past_shifts',
            ];

            const isDifferent = !formData || fieldsToVerify.some(key => {
                return formData[key] !== normalizedData[key];
            });

            if (isDifferent) {
                setFormData(normalizedData);
            }
        }
    }, [employee, editing, formData]);

    // Follow the URL when it changes underneath us (back/forward).
    useEffect(() => {
        const tab = searchParams.get('tab');
        if (tab) setActiveTab(toTabKey(tab));
    }, [searchParams]);

    // Unsaved edits span tabs and are easy to walk away from; ask first.
    useEffect(() => {
        if (!editing) return;
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [editing]);

    const updateMutation = useMutation({
        mutationFn: ({ data }: { data: any }) => {
            return apiPut(`/employees/${employeeId}`, data);
        },
        onSuccess: async (data, variables) => {
            toast.success("Employee updated");

            // Synchronously update React Query cache to prevent temporary reversion of the UI toggles.
            // `password` is stripped: it is not an employee field, and merging it
            // would park the plaintext credential in the client cache.
            const { password: _password, ...cacheableChanges } = variables.data ?? {};
            queryClient.setQueryData(["employee", employeeId], (old: any) => {
                if (!old) return old;
                return {
                    ...old,
                    ...cacheableChanges,
                };
            });

            queryClient.invalidateQueries({ queryKey: ["employee", employeeId] });
            queryClient.invalidateQueries({ queryKey: ["employees"] });
            setEditing(false);
            setFormData(null); // Will reload from query
        },
        onError: (err: Error) => {

            toast.error(err.message);
        },
    });

    /* Gates the Danger Zone below; see the comment there. */
    const { canDelete: canDeleteEmployee } = useModulePermissions("employees");

    const deleteMutation = useMutation({
        mutationFn: () => apiDelete(`/employees/${employeeId}?hard=true`),
        onSuccess: () => {
            toast.success("Employee permanently deleted from the system");
            router.push("/owner/employees");
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const updateRateMutation = useMutation({
        mutationFn: (data: any) => {
            if (editingRateId) {
                return apiPatch(`/employees/${employeeId}/rates`, { ...data, rate_history_id: editingRateId });
            }
            return apiPost(`/employees/${employeeId}/rates`, data);
        },
        onSuccess: () => {
            toast.success(editingRateId ? "Pay rate updated" : "Pay rate added");
            queryClient.invalidateQueries({ queryKey: ["employee", employeeId] });
            queryClient.invalidateQueries({ queryKey: ["employeeRates", employeeId] });
            setRateOpen(false);
            setEditingRateId(null);
            setNewRate("");
            setEffectiveFrom("");
            setSaturdayMultiplier("1.25");
            setSundayMultiplier("1.50");
            setPublicHolidayMultiplier("2.50");
            setEveningRate("");
            setEveningStartTime("");
            setEveningEndTime("");
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const resetPasswordMutation = useMutation({
        mutationFn: (password: string) => {
            return apiPost(`/employees/${employeeId}/reset-password`, { password });
        },
        onSuccess: () => {
            toast.success("Password successfully reset");
            setResetModalOpen(false);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Failed to reset password");
        },
    });

    const handleResetPassword = () => {
        if (!isValidPassword(resetPassword)) {
            toast.error(PASSWORD_TOO_SHORT);
            return;
        }
        resetPasswordMutation.mutate(resetPassword);
    };

    const handleSave = () => {
        if (!formData || !employee) return;

        // A password is required only when the email is being ADDED or CHANGED on
        // an employee who has no login yet. Demanding it on every save of such an
        // employee — which the previous check did — made it impossible to correct
        // a phone number on someone who simply has not been given a login yet.
        const emailBeingSet =
            !!formData.email && (formData.email || "") !== (employee.email || "");

        if (!employee.user_id && emailBeingSet && (!formData.password || formData.password.trim() === '')) {
            toast.error("A password is required to create a system login account for this employee.");
            return;
        }
        if (formData.password && !isValidPassword(formData.password)) {
            toast.error(PASSWORD_TOO_SHORT);
            return;
        }

        // "Custom roles only" with no role picked is not a level — it is an
        // unfinished choice. Catch it at the control that produced it and say
        // which control to fix, rather than letting the API refuse it.
        const nextRoleIds: string[] = formData.custom_role_ids ?? [];
        if (formData.role === 'custom' && nextRoleIds.length === 0) {
            toast.error("Pick at least one custom role for this person under System Access Level.");
            setActiveTab("employment");
            return;
        }

        // Only send fields that have changed
        const dataToSend: any = {};
        const fieldsToCompare = [
            'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
            'emergency_contact_name', 'emergency_contact_phone',
            'bank_account_name', 'bank_bsb', 'bank_account_number',
            'role_title', 'role', 'employment_type',
            'pay_cycle', 'status', 'can_order_liquor', 'can_edit_past_shifts', 'password',
            // Tax, superannuation and address. Without these here the new inputs
            // render and accept typing but are never included in the payload.
            ...PAYROLL_DETAIL_FIELDS,
        ];

        fieldsToCompare.forEach(field => {
            const newValue = formData[field];
            // Normalize original value for comparison (e.g., date_of_birth vs dob)
            let originalValue = employee[field];
            if (field === 'date_of_birth' && originalValue === undefined) {
                originalValue = employee.dob;
            }


            // The per-employee *_notifications_enabled flags that used to sit
            // beside this were removed on 2026-09-10: no such columns exist on
            // Employee, the API allowlist dropped them, and the real per-user
            // preferences live in UserNotificationPreference.
            const isBooleanField = field === 'can_order_liquor' || field === 'can_edit_past_shifts';

            // Treat null, undefined, and empty string as equivalent for comparison
            let normalizedNew = (newValue === null || newValue === undefined || newValue === "") ? null : newValue;
            let normalizedOld = (originalValue === null || originalValue === undefined || originalValue === "") ? null : originalValue;

            if (isBooleanField) {
                normalizedNew = !!newValue;
                normalizedOld = !!originalValue;
            }

            if (normalizedNew !== normalizedOld) {
                dataToSend[field] = newValue;
            }
        });

        // The custom roles travel as one complete set with its primary, and only
        // when something about them changed — including the primary alone. They
        // are also sent whenever the base role changes: without them the API
        // reads a base-role change as "clear the roles", which is right for a
        // demotion but wrong when the owner kept the roles on purpose.
        const savedRoleIds = heldRoleIds(employee);
        const nextPrimary = formData.primary_custom_role_id ?? nextRoleIds[0] ?? null;
        const rolesChanged =
            nextRoleIds.length !== savedRoleIds.length ||
            nextRoleIds.some((id) => !savedRoleIds.includes(id)) ||
            (nextPrimary ?? null) !== (savedRoleIds[0] ?? null);
        if (rolesChanged || dataToSend.role !== undefined) {
            dataToSend.custom_role_ids = nextRoleIds;
            dataToSend.primary_custom_role_id = nextPrimary;
        }

        if (Object.keys(dataToSend).length === 0) {
            setEditing(false);
            return;
        }

        updateMutation.mutate({ data: dataToSend });
    };

    // Should the header be compact? Decided from <main>'s scroll position with
    // HYSTERESIS: compact past 80px, full again only back near the top.
    //
    // A single threshold flickered. Compacting makes the header ~50px shorter,
    // the content under it moves up by that much, the browser's scroll
    // anchoring pulls the scroll position back across the threshold, the header
    // grows again — and round it went, most visibly after tapping something
    // that re-rendered the page mid-scroll. The gap between the two thresholds
    // is wider than the height change, so the change can never undo itself.
    const stuckSentinel = React.useRef<HTMLDivElement>(null);
    const hasEmployee = Boolean(employee);
    const [isStuck, setIsStuck] = useState(false);
    useEffect(() => {
        const main = stuckSentinel.current?.closest("main");
        if (!main) return;
        const COMPACT_AFTER = 80;
        const EXPAND_BEFORE = 4;
        let frame = 0;
        const update = () => {
            frame = 0;
            const y = main.scrollTop;
            setIsStuck((was) => (was ? y > EXPAND_BEFORE : y > COMPACT_AFTER));
        };
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
        main.addEventListener("scroll", onScroll, { passive: true });
        // Scroll anchoring is what yanked the scroll to the top the moment the
        // header compacted (measured: 90 -> 0 in one frame, then back and
        // forth). It is a property of the scroller, so it is switched off on
        // <main> for as long as this page is open, and restored on the way out.
        const previousAnchor = main.style.overflowAnchor;
        main.style.overflowAnchor = "none";
        return () => {
            main.removeEventListener("scroll", onScroll);
            if (frame) cancelAnimationFrame(frame);
            main.style.overflowAnchor = previousAnchor;
        };
    // Re-armed once the record loads: before that the sentinel is not rendered.
    }, [hasEmployee]);

    // Compacting the header must not move the content by a single pixel. When
    // it did, two things undid it: the browser's scroll anchoring pulled the
    // scroll position back by the height the header lost, and on a page only a
    // little taller than the screen the scroll was clamped to the top. Either
    // way it crossed back over the threshold, the header grew again, and it
    // flickered every frame. So the height the header gives up goes to a
    // spacer DIRECTLY under it, before paint: the content stays exactly where
    // it was. By the time the header compacts (80px down) the spacer is already
    // scrolled up behind it, so it is never seen. Set on the element, not in
    // state, so it costs no extra render.
    const stickyHeader = React.useRef<HTMLDivElement>(null);
    const heightSpacer = React.useRef<HTMLDivElement>(null);
    const fullHeaderHeight = React.useRef(0);
    React.useLayoutEffect(() => {
        const header = stickyHeader.current;
        const spacer = heightSpacer.current;
        if (!header || !spacer) return;
        if (!isStuck) {
            fullHeaderHeight.current = header.offsetHeight;
            spacer.style.height = "0px";
        } else {
            spacer.style.height = `${Math.max(0, fullHeaderHeight.current - header.offsetHeight)}px`;
        }
    }, [isStuck, hasEmployee]);

    // The tab strip on a phone: which edge has more tabs beyond it (for the
    // fade), and the chosen tab kept in view — opening ?tab=leave used to land
    // with Leave scrolled off the right-hand side.
    const tabStrip = React.useRef<HTMLDivElement>(null);
    const [tabOverflow, setTabOverflow] = useState<"none" | "left" | "right" | "both">("none");
    const measureTabStrip = React.useCallback(() => {
        const el = tabStrip.current;
        if (!el) return;
        const left = el.scrollLeft > 4;
        const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
        setTabOverflow(left && right ? "both" : left ? "left" : right ? "right" : "none");
    }, []);
    useEffect(() => {
        const el = tabStrip.current;
        if (!el) return;
        const active = el.querySelector<HTMLElement>('[data-state="active"]');
        active?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
        const settle = window.setTimeout(measureTabStrip, 350);
        window.addEventListener("resize", measureTabStrip);
        return () => {
            window.clearTimeout(settle);
            window.removeEventListener("resize", measureTabStrip);
        };
    }, [activeTab, hasEmployee, measureTabStrip]);

    /** Throw away every unsaved edit, on every tab. */
    const discardChanges = () => {
        setEditing(false);
        setFormData(null); // the form re-seeds from the saved record
    };

    const updateField = (field: string, value: any) => {

        setFormData((prev: any) => ({ ...prev, [field]: value }));
        // Enable editing mode when any field is touched
        if (!editing) {
            setEditing(true);
        }
    };

    if (isLoadingEmployee) {
        return (
            <DashboardLayout role="owner" pageTitle="Employee" pageDescription="Loading...">
                <div className="space-y-4">
                    {[1, 2, 3].map((i) => <div key={i} className="skeleton h-24 rounded-xl" />)}
                </div>
            </DashboardLayout>
        );
    }

    if (!employee) {
        return (
            <DashboardLayout role="owner" pageTitle="Employee Not Found">
                <Card>
                    <CardContent className="p-8 text-center">
                        <p className="text-[hsl(var(--muted-foreground))]">Employee not found</p>
                        <Button className="mt-4" onClick={() => router.back()}>
                            <MoveLeft size={24} strokeWidth={2} className="mr-2" /> Back
                        </Button>
                    </CardContent>
                </Card>
            </DashboardLayout>
        );
    }

    const data = formData || employee;

    /**
     * The BASE level the System Access Level select shows. Which custom roles
     * the person holds — on top of it, or as the whole of it for "Custom roles
     * only" — is the picker underneath, since that answer is a set.
     */
    const accessValue = data.role || "employee";

    /** Held role ids, primary first, as the form currently has them. */
    const formRoleIds: string[] = data.custom_role_ids ?? heldRoleIds(data);

    /** Names of the roles held, including any since deleted, for the picker. */
    const heldRoleNames: Record<string, string> = Object.fromEntries(
        (employee?.custom_roles ?? []).map((r: any) => [r.role_id, r.name])
    );

    /** What a level is called, in words: "Head Chef +1", "Manager + Bookkeeper". */
    const labelFor = (role: string | null | undefined, roleIds: string[]) => {
        const names = roleIds.map((id) =>
            (customRoles ?? []).find((r: CustomRoleOption) => r.role_id === id)?.name ?? heldRoleNames[id] ?? 'Custom role'
        );
        const extra = names.length > 1 ? ` +${names.length - 1}` : '';
        if (role === 'custom') return names.length > 0 ? `${names[0]}${extra}` : 'Custom role';
        const base = role === 'manager' ? 'Manager' : role === 'supervisor' ? 'Supervisor' : 'Employee';
        return names.length > 0 ? `${base} + ${names[0]}${extra}` : base;
    };

    /**
     * The header chip follows the SAVED record — not `data`, which carries an
     * unsaved selection. A chip announcing a promotion that has not been
     * written yet would be a claim about this person's access that is untrue.
     */
    const savedAccessLabel = labelFor(employee?.role, heldRoleIds(employee));


    const fullName = `${employee.first_name ?? ""} ${employee.last_name ?? ""}`.trim() || "Employee";
    const initials = `${employee.first_name?.[0] ?? ""}${employee.last_name?.[0] ?? ""}`.toUpperCase() || "?";
    const isLocked = data.status === 'inactive' || data.status === 'invited';

    const openRateEditor = (rate?: any) => {
        setEditingRateId(rate?.rate_history_id ?? null);
        setNewRate(rate ? rate.weekday_rate.toString() : "");
        setEffectiveFrom(rate ? rate.effective_from : "");
        setSaturdayMultiplier(rate ? rate.saturday_multiplier.toString() : "1.25");
        setSundayMultiplier(rate ? rate.sunday_multiplier.toString() : "1.50");
        setPublicHolidayMultiplier(rate?.public_holiday_multiplier?.toString() || "2.50");
        setEveningRate(rate?.evening_rate?.toString() || "");
        setEveningStartTime(rate?.evening_start_time?.toString() || "");
        setEveningEndTime(rate?.evening_end_time?.toString() || "");
        setRateOpen(true);
    };

    // `short` is what a phone shows: six full names run ~500px on a 390px
    // screen, so half the tabs sat off the edge with nothing to say they existed.
    const TABS: { value: TabKey; label: string; short: string }[] = [
        { value: "profile", label: "Profile", short: "Profile" },
        { value: "employment", label: "Employment & pay", short: "Pay" },
        { value: "access", label: "Access", short: "Access" },
        { value: "shifts", label: "Roster & attendance", short: "Roster" },
        { value: "timesheets", label: "Timesheets", short: "Timesheets" },
        { value: "leave", label: "Leave", short: "Leave" },
    ];

    return (
        <DashboardLayout role="owner" pageTitle="" pageDescription="" actions={null}>
            <Tabs
                value={activeTab}
                onValueChange={(v) => changeTab(v as TabKey)}
                className={cn("w-full", editing && "pb-24")}
            >
                {/* Marks the top of the page; once it scrolls away the header is stuck. */}
                <div ref={stuckSentinel} aria-hidden="true" className="h-px" />

                {/*
                  ── Sticky header: who this is, how to reach them, and the tabs ──
                  Pinned to the top of the scrolling <main> while the tab's content
                  scrolls beneath. The negative margins cancel <main>'s padding so it
                  sits flush under the top bar and spans the full width; the inner
                  column lines up with the content below. Once stuck, the profile row
                  folds down to name + actions — on a phone, the full header plus the
                  tabs would otherwise hold a third of the screen.
                */}
                <div
                    ref={stickyHeader}
                    className={cn(
                        "sticky -top-3 z-30 [overflow-anchor:none] -mx-4 -mt-[calc(0.75rem+1px)] bg-[hsl(var(--background))] px-4 pt-3",
                        "sm:-top-4 sm:-mt-[calc(1rem+1px)] sm:pt-4 lg:-top-6 lg:-mx-6 lg:-mt-[calc(1.5rem+1px)] lg:px-6 lg:pt-6",
                        "border-b border-[hsl(var(--border))] transition-shadow duration-200",
                        isStuck && "shadow-[0_1px_2px_0_rgb(0_0_0/0.05)]"
                    )}
                >
                    <div className="mx-auto max-w-5xl">
                        {/*
                          On a phone, expanded, the header takes two rows: back + actions,
                          then the person at full width — squeezed into one row the name
                          truncated to "jasmin jj …". From sm up, and whenever stuck
                          (details folded away), it is one row.
                        */}
                        <header
                            className={cn(
                                "flex flex-wrap items-center gap-x-3 gap-y-3 sm:flex-nowrap",
                                isStuck ? "flex-nowrap pb-2" : "pb-4"
                            )}
                        >
                            <button
                                type="button"
                                onClick={() => router.push("/owner/employees")}
                                aria-label="Back to employees"
                                title="Back to employees"
                                className="-ml-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full sm:h-9 sm:w-9 text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/25"
                            >
                                <MoveLeft size={22} strokeWidth={2} aria-hidden="true" />
                            </button>

                            <div
                                className={cn(
                                    "flex min-w-0 items-center gap-3",
                                    isStuck ? "order-2 flex-1" : "order-3 basis-full sm:order-2 sm:basis-auto sm:flex-1"
                                )}
                            >
                            <div
                                aria-hidden="true"
                                className={cn(
                                    "flex shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] font-bold text-[hsl(var(--brand))]",
                                    isStuck ? "h-8 w-8 text-xs" : "h-12 w-12 text-base sm:h-14 sm:w-14 sm:text-lg"
                                )}
                            >
                                {initials}
                            </div>

                            <div className="min-w-0 flex-1">
                                <h1
                                    className={cn(
                                        "truncate font-bold tracking-tight text-[hsl(var(--foreground))]",
                                        isStuck ? "text-base" : "text-xl sm:text-2xl"
                                    )}
                                >
                                    {fullName}
                                </h1>
                                {!isStuck && (
                                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-[hsl(var(--muted-foreground))]">
                                        <span className="truncate">{employee.role_title || "No job title"}</span>
                                        <span aria-hidden="true">·</span>
                                        <span className="tabular-nums">{employee.employee_id}</span>
                                        <StatusBadge status={employee.status} />
                                        {/*
                                          The SAVED access, named: "Manager + Bookkeeper",
                                          never the raw "custom". Neutral chip — status hues
                                          are for status, and access is not one.
                                        */}
                                        <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[hsl(var(--muted))] px-2.5 py-0.5 text-xs font-medium text-[hsl(var(--foreground))]">
                                            <Shield size={12} aria-hidden="true" className="shrink-0 text-[hsl(var(--muted-foreground))]" />
                                            <span className="truncate">{savedAccessLabel}</span>
                                        </span>
                                    </div>
                                )}
                            </div>
                            </div>

                            {/* One tap to reach them — the most common reason to open this page.
                                Icon-only on phones, where the header row is narrow. */}
                            <div className={cn("ml-auto flex shrink-0 items-center gap-2", isStuck ? "order-3" : "order-2 sm:order-3")}>
                                {employee.phone && (
                                    <Button variant="outline" size="sm" className="h-10 w-10 px-0 sm:h-8 sm:w-auto sm:px-3" asChild>
                                        <a href={`tel:${employee.phone}`} aria-label={`Call ${fullName}`}>
                                            <Phone size={14} aria-hidden="true" />
                                            <span className="ml-1.5 hidden sm:inline">Call</span>
                                        </a>
                                    </Button>
                                )}
                                {employee.email && (
                                    <Button variant="outline" size="sm" className="h-10 w-10 px-0 sm:h-8 sm:w-auto sm:px-3" asChild>
                                        <a href={`mailto:${employee.email}`} aria-label={`Email ${fullName}`}>
                                            <Mail size={14} aria-hidden="true" />
                                            <span className="ml-1.5 hidden sm:inline">Email</span>
                                        </a>
                                    </Button>
                                )}
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button variant="outline" size="sm" className="h-10 w-10 px-0 sm:h-8 sm:w-8" aria-label="More actions">
                                            <MoreHorizontal size={16} aria-hidden="true" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-52">
                                        <DropdownMenuItem
                                            disabled={!employee.user_id}
                                            onClick={() => setResetModalOpen(true)}
                                            className="cursor-pointer"
                                        >
                                            <KeyRound size={14} className="mr-2" aria-hidden="true" />
                                            Reset password
                                        </DropdownMenuItem>
                                        {/*
                                          Hidden, not disabled, for a role without delete —
                                          /api/employees/[id] gates DELETE at 'delete'.
                                        */}
                                        {canDeleteEmployee && (
                                            <>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem
                                                    onClick={() => setDeleteModalOpen(true)}
                                                    className="cursor-pointer text-[hsl(var(--danger))] focus:text-[hsl(var(--danger))]"
                                                >
                                                    <Trash2 size={14} className="mr-2" aria-hidden="true" />
                                                    Delete employee…
                                                </DropdownMenuItem>
                                            </>
                                        )}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                        </header>

                        {/* One level of tabs. Everything that used to hide behind a second
                            row (General / Security / Documents) sits on its tab's single scroll. */}
                        <div
                            ref={tabStrip}
                            onScroll={measureTabStrip}
                            className={cn(
                                "-mx-4 overflow-x-auto px-4 no-scrollbar sm:mx-0 sm:px-0",
                                // A soft fade on whichever edge has more tabs beyond it.
                                tabOverflow === "right" && "mask-[linear-gradient(to_right,black_85%,transparent)]",
                                tabOverflow === "left" && "mask-[linear-gradient(to_left,black_85%,transparent)]",
                                tabOverflow === "both" && "mask-[linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]"
                            )}
                        >
                            <TabsList className="-mb-px h-auto w-max gap-0 rounded-none bg-transparent p-0 sm:gap-1">
                                {TABS.map((tab) => (
                                    <TabsTrigger
                                        key={tab.value}
                                        value={tab.value}
                                        className={cn(
                                            "relative min-h-11 rounded-none border-b-2 border-transparent px-3 pb-3 pt-2 text-sm font-medium text-[hsl(var(--muted-foreground))] shadow-none transition-colors sm:min-h-0 sm:pt-1",
                                            "hover:text-[hsl(var(--foreground))]",
                                            "data-[state=active]:border-[hsl(var(--brand))] data-[state=active]:bg-transparent data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:shadow-none"
                                        )}
                                    >
                                        <span className="sm:hidden">{tab.short}</span>
                                        <span className="hidden sm:inline">{tab.label}</span>
                                    </TabsTrigger>
                                ))}
                            </TabsList>
                        </div>
                    </div>
                </div>

                {/* Takes up the height the header gives up when compact — see heightSpacer. */}
                <div ref={heightSpacer} aria-hidden="true" className="[overflow-anchor:none]" />

                <div className="mx-auto w-full max-w-5xl">
                    {/* ── Profile ─────────────────────────────────────────────── */}
                    <TabsContent value="profile" className="mt-6">
                        <Sheet>
                            <Section title="Contact details">
                                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                                    <Input label="First name" showAsterisk value={data.first_name || ""} onChange={(e) => updateField("first_name", e.target.value)} />
                                    <Input label="Last name" showAsterisk value={data.last_name || ""} onChange={(e) => updateField("last_name", e.target.value)} />
                                    <div className="space-y-1.5">
                                        <Input label="Email" type="email" value={data.email || ""} onChange={(e) => updateField("email", e.target.value)} />
                                        {/* Someone added by hand with no email cannot sign in, and
                                            nothing else on the page says so. Optional: casual staff
                                            who are only rostered and use the kiosk don't need one. */}
                                        {!employee.user_id && !data.email && (
                                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                Optional. Without an email they can be rostered and use the kiosk, but can&rsquo;t sign in to the app.
                                            </p>
                                        )}
                                    </div>
                                    <Input label="Phone" type="tel" value={data.phone || ""} onChange={(e) => updateField("phone", e.target.value)} />
                                    {!employee.user_id && data.email && (
                                        <Input
                                            label="Password for their login"
                                            showAsterisk
                                            type="password"
                                            placeholder={`At least ${PASSWORD_RULE_TEXT.replace(/^at least /i, "")}`}
                                            value={data.password || ""}
                                            onChange={(e) => updateField("password", e.target.value)}
                                            hint="Saving creates their login with this email."
                                        />
                                    )}
                                    <Input
                                        label="Date of birth"
                                        type="date"
                                        value={data.date_of_birth || ""}
                                        onChange={(e) => updateField("date_of_birth", e.target.value)}
                                    />
                                </div>
                            </Section>

                            <Section title="Emergency contact">
                                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                                    <Input label="Name" value={data.emergency_contact_name || ""} onChange={(e) => updateField("emergency_contact_name", e.target.value)} />
                                    <Input label="Phone" type="tel" value={data.emergency_contact_phone || ""} onChange={(e) => updateField("emergency_contact_phone", e.target.value)} />
                                </div>
                            </Section>

                            <Section title="Certificates">
                                {data.certificates && data.certificates.length > 0 ? (
                                    <ul className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                                        {data.certificates.map((cert: any) => {
                                            const expired = !!cert.expiry_date && new Date(cert.expiry_date) < new Date();
                                            return (
                                                <li key={cert.certificate_id} className="flex items-center justify-between gap-3 px-4 py-3">
                                                    <div className="min-w-0">
                                                        <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">{cert.name}</p>
                                                        {cert.expiry_date && (
                                                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                                {expired ? "Expired" : "Expires"} {new Date(cert.expiry_date).toLocaleDateString("en-AU")}
                                                            </p>
                                                        )}
                                                    </div>
                                                    <StatusBadge status={expired ? "expired" : "active"} />
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : (
                                    <p className="text-sm text-[hsl(var(--muted-foreground))]">No certificates on file.</p>
                                )}
                            </Section>
                        </Sheet>
                    </TabsContent>

                    {/* ── Employment & pay ────────────────────────────────────── */}
                    <TabsContent value="employment" className="mt-6">
                        <Sheet>
                            <Section title="Job">
                                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                                    <Input label="Job title" value={data.role_title || ""} onChange={(e) => updateField("role_title", e.target.value)} placeholder="e.g. Barista" />
                                    <SelectField
                                        label="Employment type"
                                        required
                                        value={data.employment_type || "full_time"}
                                        onChange={(v) => updateField("employment_type", v)}
                                        options={[
                                            ["full_time", "Full time"],
                                            ["part_time", "Part time"],
                                            ["casual", "Casual"],
                                            ["contract", "Contract"],
                                        ]}
                                    />
                                    <SelectField
                                        label="Pay cycle"
                                        required
                                        value={data.pay_cycle || ""}
                                        onChange={(v) => updateField("pay_cycle", v)}
                                        placeholder="Choose a pay cycle"
                                        options={[
                                            ["weekly", "Weekly"],
                                            ["fortnightly", "Fortnightly"],
                                            ["monthly", "Monthly"],
                                        ]}
                                    />
                                    <SelectField
                                        label="Status"
                                        value={data.status || "active"}
                                        onChange={(v) => updateField("status", v)}
                                        disabled={data.status === 'invited'}
                                        hint={data.status === 'invited' ? "Becomes active once they finish onboarding." : undefined}
                                        options={[
                                            ["active", "Active"],
                                            ["inactive", "Inactive"],
                                            ...(data.status === 'invited' ? [["invited", "Awaiting onboarding"] as [string, string]] : []),
                                        ]}
                                    />
                                </div>
                            </Section>

                            <Section
                                title="Pay rates"
                                description="Hourly rate and penalty multipliers, newest first."
                                action={
                                    <Button size="sm" variant="outline" onClick={() => openRateEditor()}>
                                        <Plus size={14} className="mr-1.5" aria-hidden="true" /> Add rate
                                    </Button>
                                }
                            >
                                {isLoadingRates ? (
                                    <div className="space-y-2" aria-busy="true">
                                        <div className="skeleton h-12 rounded-lg" />
                                        <div className="skeleton h-12 rounded-lg" />
                                    </div>
                                ) : rateHistory && rateHistory.length > 0 ? (
                                    <ul className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                                        {rateHistory.map((rate: any) => (
                                            <li key={rate.rate_history_id}>
                                                <button
                                                    type="button"
                                                    onClick={() => openRateEditor(rate)}
                                                    className="group grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-left transition-colors hover:bg-[hsl(var(--muted))]/50 focus:outline-none focus-visible:bg-[hsl(var(--muted))]/60 sm:grid-cols-[9rem_1fr_auto]"
                                                    aria-label={`Edit the rate from ${new Date(rate.effective_from).toLocaleDateString("en-AU")}`}
                                                >
                                                    <span className="flex items-center gap-2">
                                                        <span className="text-lg font-bold tabular-nums text-[hsl(var(--foreground))]">
                                                            ${rate.weekday_rate?.toFixed(2)}
                                                        </span>
                                                        <span className="text-xs text-[hsl(var(--muted-foreground))]">/hr</span>
                                                    </span>
                                                    <span className="order-3 col-span-2 text-xs text-[hsl(var(--muted-foreground))] sm:order-none sm:col-span-1">
                                                        From {new Date(rate.effective_from).toLocaleDateString("en-AU")}
                                                        {" · "}Sat {rate.saturday_multiplier}× · Sun {rate.sunday_multiplier}× · Public holiday {rate.public_holiday_multiplier}×
                                                        {rate.evening_rate
                                                            ? ` · Evenings $${rate.evening_rate.toFixed(2)} (${rate.evening_start_time}:00–${rate.evening_end_time}:00)`
                                                            : ""}
                                                    </span>
                                                    <span className="flex items-center gap-2">
                                                        {!rate.effective_to && (
                                                            <span className="rounded-full bg-[hsl(var(--success-light))] px-2.5 py-0.5 text-xs font-medium text-[hsl(var(--success-fg))]">
                                                                Current
                                                            </span>
                                                        )}
                                                        <Edit3 size={14} aria-hidden="true" className="text-[hsl(var(--muted-foreground))] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <div className="rounded-lg border border-dashed border-[hsl(var(--border))] px-4 py-6 text-center">
                                        <p className="text-sm font-medium text-[hsl(var(--foreground))]">No pay rate yet</p>
                                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">Timesheets can&rsquo;t be costed until one is added.</p>
                                    </div>
                                )}
                            </Section>

                            <Section title="Bank account">
                                <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
                                    <Input label="Account name" value={data.bank_account_name || ""} onChange={(e) => updateField("bank_account_name", e.target.value)} />
                                    <Input label="BSB" inputMode="numeric" value={data.bank_bsb || ""} onChange={(e) => updateField("bank_bsb", e.target.value)} placeholder="000-000" />
                                    <Input label="Account number" inputMode="numeric" value={data.bank_account_number || ""} onChange={(e) => updateField("bank_account_number", e.target.value)} />
                                </div>
                            </Section>

                            {/* Home address, TFN declaration and superannuation — shared with
                                onboarding, because Xero Payroll needs the same set from both.
                                It carries the ONLY TFN input now: this page used to show a
                                second one, bound to the same field, above it. */}
                            <PayrollDetailsFields data={data} updateField={updateField} Shell={PayrollSection} />
                        </Sheet>
                    </TabsContent>

                    {/* ── Access ──────────────────────────────────────────────── */}
                    <TabsContent value="access" className="mt-6">
                        <Sheet>
                            {isLocked && (
                                <div className="px-5 pt-6 sm:px-6">
                                    <p className="flex items-start gap-2 rounded-lg bg-[hsl(var(--warning-light))] px-3.5 py-2.5 text-sm text-[hsl(var(--warning-fg))]">
                                        <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                                        <span>
                                            {data.status === 'inactive'
                                                ? "This person is deactivated, so their access can't be raised. Reactivate them first."
                                                : data.user_id
                                                    ? "This person hasn't accepted their invite yet, so their access can't be raised."
                                                    : "This person has no login yet, so their access can't be raised."}
                                            {!data.user_id && data.status === 'invited' && (
                                                <>
                                                    {" "}
                                                    <button type="button" onClick={() => changeTab("profile")} className="font-semibold underline underline-offset-2">
                                                        Add their email
                                                    </button>
                                                    {" "}to create one.
                                                </>
                                            )}
                                        </span>
                                    </p>
                                </div>
                            )}

                            <Section title="Access level" description={`What ${data.first_name || "this person"} can open. Changes apply the next time they load a page.`}>
                                <BaseLevelPicker
                                    value={accessValue}
                                    // The custom roles stay picked across a change of level —
                                    // Manager -> Supervisor keeps "Bookkeeper" unless the owner
                                    // unticks it below, in plain view.
                                    onChange={(level) => updateField("role", level)}
                                    isDisabled={(level) => isLocked && employee?.role !== level}
                                />
                                {data.role === 'custom' && formRoleIds.length === 0 && (
                                    <p className="mt-2 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
                                        <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                                        <span>Pick at least one custom role below, or choose another level.</span>
                                    </p>
                                )}
                                {/* Manager-only permission, beside the level that makes it apply. */}
                                {data.role === 'manager' && (
                                    <label className="mt-4 flex cursor-pointer items-start justify-between gap-6 rounded-lg border border-[hsl(var(--border))] px-4 py-3">
                                        <span>
                                            <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Can place liquor orders</span>
                                            <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                                                Without this they can count liquor stock but not send the order to suppliers.
                                            </span>
                                        </span>
                                        <Switch
                                            checked={!!data.can_order_liquor}
                                            onCheckedChange={(val) => updateField("can_order_liquor", val)}
                                            aria-label="Can place liquor orders"
                                        />
                                    </label>
                                )}
                                {data.role === 'manager' && (
                                    <label className="mt-3 flex cursor-pointer items-start justify-between gap-6 rounded-lg border border-[hsl(var(--border))] px-4 py-3">
                                        <span>
                                            <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Can correct past shifts</span>
                                            <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                                                Lets them fix shifts that already happened, such as a swap agreed on the day. Each correction needs a reason and is recorded in the audit log.
                                            </span>
                                        </span>
                                        <Switch
                                            checked={!!data.can_edit_past_shifts}
                                            onCheckedChange={(val) => updateField("can_edit_past_shifts", val)}
                                            aria-label="Can correct past shifts"
                                        />
                                    </label>
                                )}
                            </Section>

                            <Section>
                                <CustomRolesPicker
                                    roles={customRoles}
                                    value={formRoleIds}
                                    primaryId={data.primary_custom_role_id ?? formRoleIds[0] ?? null}
                                    baseRole={data.role || 'employee'}
                                    heldNames={heldRoleNames}
                                    lockAdding={isLocked}
                                    onChange={(ids, primary) => {
                                        updateField("custom_role_ids", ids);
                                        updateField("primary_custom_role_id", primary);
                                    }}
                                />
                            </Section>
                        </Sheet>
                    </TabsContent>

                    <TabsContent value="shifts" className="mt-6">
                        <EmployeeShifts employeeId={employeeId} />
                    </TabsContent>
                    <TabsContent value="timesheets" className="mt-6">
                        <EmployeeTimesheets employeeId={employeeId} />
                    </TabsContent>
                    <TabsContent value="leave" className="mt-6">
                        <EmployeeLeave employeeId={employeeId} />
                    </TabsContent>
                </div>
            </Tabs>

            {/*
              Save bar. Appears only once something has changed, stays in reach on
              every tab — edits on Profile and Access save together — and clears
              the phone's bottom app bar. It used to float at the top of the pane,
              out of sight at the bottom of a long form.
            */}
            {editing && (
                <div
                    role="region"
                    aria-label="Unsaved changes"
                    className="fixed inset-x-0 bottom-24 z-40 px-4 lg:bottom-6 lg:left-auto lg:right-8 lg:px-0 animate-in fade-in slide-in-from-bottom-2 duration-200"
                >
                    <div className="mx-auto flex max-w-md items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] py-2.5 pl-4 pr-2.5 shadow-[0_25px_50px_-12px_rgb(0_0_0/0.25)]">
                        <p className="flex-1 text-sm font-medium text-[hsl(var(--foreground))]">Unsaved changes</p>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={async () => {
                                if (!(await confirm({
                                    title: "Discard unsaved changes?",
                                    description: "Every edit you haven't saved, on every tab, is thrown away. This cannot be undone.",
                                    confirmLabel: "Discard changes",
                                    variant: "warning",
                                }))) return;
                                discardChanges();
                            }}
                            disabled={updateMutation.isPending}
                        >
                            Discard
                        </Button>
                        <Button size="sm" onClick={handleSave} loading={updateMutation.isPending}>
                            Save changes
                        </Button>
                    </div>
                </div>
            )}

            {/* Pay Rate Dialog - Unchanged Logic */}
            <Dialog open={rateOpen} onOpenChange={setRateOpen}>
                <DialogContent className="max-w-xl">
                    <DialogHeader>
                        <DialogTitle>{editingRateId ? "Edit Pay Rate" : "Add New Pay Rate"}</DialogTitle>
                        <DialogDescription>
                            {editingRateId
                                ? "Update the details of this existing rate record."
                                : "Set a new base hourly rate and advanced multipliers."}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <Input label="New Base Rate ($/hr)" type="number" placeholder="e.g. 30.50" value={newRate} onChange={(e) => setNewRate(e.target.value)} />
                            <Input label="Effective From" type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
                        </div>
                        <div className="pt-2 border-t border-[hsl(var(--border))]">
                            <h4 className="text-sm font-semibold mb-3">Multipliers (Optional)</h4>
                            <div className="grid grid-cols-3 gap-3">
                                <Input label="Saturday (x)" type="number" step="0.01" value={saturdayMultiplier} onChange={(e) => setSaturdayMultiplier(e.target.value)} placeholder="1.25" />
                                <Input label="Sunday (x)" type="number" step="0.01" value={sundayMultiplier} onChange={(e) => setSundayMultiplier(e.target.value)} placeholder="1.50" />
                                <Input label="Holiday (x)" type="number" step="0.01" value={publicHolidayMultiplier} onChange={(e) => setPublicHolidayMultiplier(e.target.value)} placeholder="2.50" />
                            </div>
                        </div>
                        <div className="pt-2 border-t border-[hsl(var(--border))]">
                            <div className="flex items-center justify-between mb-3">
                                <h4 className="text-sm font-semibold">Evening Rates (Flat Rate)</h4>
                                <p className="text-[10px] text-[hsl(var(--muted-foreground))] italic max-w-50 text-right underline underline-offset-4 decoration-[hsl(var(--brand))]/30">
                                    Flat rate replaces base rate during this window
                                </p>
                            </div>
                            <div className="grid grid-cols-3 gap-3">
                                <div className="space-y-1.5">
                                    <Input label="Eve Rate ($/hr)" type="number" step="0.01" value={eveningRate} onChange={(e) => setEveningRate(e.target.value)} placeholder="e.g. 35.00" />
                                </div>
                                <div className="space-y-1.5">
                                    <Input label="Eve Start" type="number" value={eveningStartTime} onChange={(e) => setEveningStartTime(e.target.value)} placeholder="18" />
                                    <p className="text-xs text-[hsl(var(--muted-foreground))] text-center">24h format (e.g. 18 = 6 PM)</p>
                                </div>
                                <div className="space-y-1.5">
                                    <Input label="Eve End" type="number" value={eveningEndTime} onChange={(e) => setEveningEndTime(e.target.value)} placeholder="23" />
                                    <p className="text-xs text-[hsl(var(--muted-foreground))] text-center">24h format (e.g. 23 = 11 PM)</p>
                                </div>
                            </div>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setRateOpen(false)}>Cancel</Button>
                        <Button
                            onClick={() => {
                                if (!newRate || !effectiveFrom) {
                                    toast.error("Please fill base rate and effective date");
                                    return;
                                }
                                updateRateMutation.mutate({
                                    weekday_rate: parseFloat(newRate),
                                    effective_from: effectiveFrom,
                                    saturday_multiplier: saturdayMultiplier ? parseFloat(saturdayMultiplier) : undefined,
                                    sunday_multiplier: sundayMultiplier ? parseFloat(sundayMultiplier) : undefined,
                                    public_holiday_multiplier: publicHolidayMultiplier ? parseFloat(publicHolidayMultiplier) : undefined,
                                    evening_rate: eveningRate ? parseFloat(eveningRate) : undefined,
                                    evening_start_time: eveningStartTime ? parseInt(eveningStartTime) : undefined,
                                    evening_end_time: eveningEndTime ? parseInt(eveningEndTime) : undefined,
                                });
                            }}
                            loading={updateRateMutation.isPending}
                        >
                            <Save size={16} className="mr-2" /> Save Rate
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Delete Confirmation Modal */}
            <Dialog open={deleteModalOpen} onOpenChange={setDeleteModalOpen}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle className="text-xl font-bold">Confirm Deletion</DialogTitle>
                        <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))] pt-1">
                            Are you sure you want to delete <span className="font-semibold text-[hsl(var(--foreground))]">{employee.first_name} {employee.last_name}</span>? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2 pt-2">
                        <Button variant="outline" className="flex-1" onClick={() => setDeleteModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="danger"
                            className="flex-1 font-bold"
                            loading={deleteMutation.isPending}
                            onClick={() => deleteMutation.mutate()}
                        >
                            Delete
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Password Reset Modal */}
            <Dialog open={resetModalOpen} onOpenChange={setResetModalOpen}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle className="text-xl font-bold">Reset Password</DialogTitle>
                        <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))] pt-1">
                            Set a new password for <span className="font-semibold text-[hsl(var(--foreground))]">{employee.first_name} {employee.last_name}</span>. It must be {PASSWORD_RULE_TEXT}.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-3">
                        <div className="space-y-1.5">
                            <label className="text-xs font-semibold text-[hsl(var(--foreground))]">New Password</label>
                            <Input
                                type="password"
                                placeholder={`Enter ${PASSWORD_RULE_TEXT}`}
                                value={resetPassword}
                                onChange={(e) => setResetPassword(e.target.value)}
                                className="w-full"
                            />
                        </div>
                    </div>
                    <DialogFooter className="gap-2 pt-2">
                        <Button variant="outline" className="flex-1" onClick={() => setResetModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            className="flex-1 font-bold bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                            loading={resetPasswordMutation.isPending}
                            disabled={!isValidPassword(resetPassword)}
                            onClick={handleResetPassword}
                        >
                            Reset Password
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {confirmDialog}
        </DashboardLayout>
    );
}