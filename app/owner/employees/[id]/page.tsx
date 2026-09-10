"use client";

import React, { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet, apiPut, apiPost, apiDelete, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { useModulePermissions } from "@/hooks/use-permissions";
import {
    MoveLeft, Save, Trash2, User, Shield, FileText,
    Plus, Clock, Calendar, Briefcase, CalendarClock, Edit3,
    ChevronDown, ChevronUp, AlertTriangle
} from "lucide-react";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { EmployeeShifts } from "./components/employee-shifts";
import { EmployeeTimesheets } from "./components/employee-timesheets";
import { EmployeeLeave } from "./components/employee-leave";
import { PayrollDetailsFields } from "@/components/payroll/payroll-details-fields";
import { PAYROLL_DETAIL_FIELDS } from "@/lib/employee-columns";
import { isValidPassword, PASSWORD_TOO_SHORT, PASSWORD_RULE_TEXT } from "@/lib/utils/password";
import Link from "next/link";

/** An owner-defined role, as far as the access dropdown needs to know it. */
interface CustomRoleOption {
    role_id: string;
    name: string;
}

export default function OwnerEmployeeDetailPage() {
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const queryClient = useQueryClient();
    const employeeId = params.id as string;

    // Get initial tab from search params
    const initialTab = searchParams.get('tab') || 'overview';
    const [activeTab, setActiveTab] = useState(initialTab);

    const [editing, setEditing] = useState(false);
    const [formData, setFormData] = useState<any>(null);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [deleteConfirmText, setDeleteConfirmText] = useState("");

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
                attendance_notifications_enabled: employee.attendance_notifications_enabled ?? false,
                shift_requests_notifications_enabled: employee.shift_requests_notifications_enabled ?? true,
                timesheet_notifications_enabled: employee.timesheet_notifications_enabled ?? true,
                leave_requests_notifications_enabled: employee.leave_requests_notifications_enabled ?? true,
                new_member_notifications_enabled: employee.new_member_notifications_enabled ?? true,
            };

            // Scalar check to prevent infinite loop
            const fieldsToVerify = [
                'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
                'emergency_contact_name', 'emergency_contact_phone',
                'bank_account_name', 'bank_bsb', 'bank_account_number',
                'abn', 'tfn', 'role_title', 'role', 'employment_type',
                // custom_role_id decides WHICH owner-defined role is shown, and
                // leaving it out of this check meant a move from one custom role
                // to another changed nothing here: `role` reads 'custom' on both
                // sides, every other field matches, so the form was judged
                // up-to-date and kept the previous role id. The dropdown then
                // showed the role the person used to have.
                'custom_role_id',
                'pay_cycle', 'status', 'can_order_liquor',
                'attendance_notifications_enabled',
                'shift_requests_notifications_enabled',
                'timesheet_notifications_enabled',
                'leave_requests_notifications_enabled',
                'new_member_notifications_enabled'
            ];

            const isDifferent = !formData || fieldsToVerify.some(key => {
                return formData[key] !== normalizedData[key];
            });

            if (isDifferent) {
                setFormData(normalizedData);
            }
        }
    }, [employee, editing, formData]);

    // Handle initial tab update if search params change
    useEffect(() => {
        const tab = searchParams.get('tab');
        if (tab) setActiveTab(tab);
    }, [searchParams]);

    const updateMutation = useMutation({
        mutationFn: ({ data, isOnlyNotifications }: { data: any; isOnlyNotifications: boolean }) => {

            return apiPut(`/employees/${employeeId}`, data);
        },
        onSuccess: async (data, variables) => {
            if (variables?.isOnlyNotifications) {
                toast.success("Notification preferences updated");
            } else {
                toast.success("Employee updated");
            }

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

        // "Custom" without a role id is not a level — it is an unfinished
        // choice, and the API rejects it with a message written for a developer
        // ("custom_role_id is required when assigning a custom role"). Catch it
        // at the control that produced it and say which control to fix.
        if (formData.role === 'custom' && !formData.custom_role_id) {
            toast.error("Pick which custom role this person holds under System Access Level.");
            setActiveTab("employment");
            return;
        }

        // Only send fields that have changed
        const dataToSend: any = {};
        const fieldsToCompare = [
            'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
            'emergency_contact_name', 'emergency_contact_phone',
            'bank_account_name', 'bank_bsb', 'bank_account_number',
            'role_title', 'role', 'custom_role_id', 'employment_type',
            'pay_cycle', 'status', 'can_order_liquor', 'password',
            'attendance_notifications_enabled',
            'shift_requests_notifications_enabled',
            'timesheet_notifications_enabled',
            'leave_requests_notifications_enabled',
            'new_member_notifications_enabled',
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

            const isBooleanField = field === 'can_order_liquor' || field.endsWith('_notifications_enabled');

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

        if (Object.keys(dataToSend).length === 0) {
            setEditing(false);
            return;
        }

        const isOnlyNotifications = Object.keys(dataToSend).every(key =>
            key.endsWith('_notifications_enabled')
        );

        // The API requires custom_role_id whenever role is 'custom'. The diff
        // above omits it when the role was already 'custom' and only the target
        // role changed, so re-attach it here.
        if (dataToSend.role === 'custom' && !dataToSend.custom_role_id) {
            dataToSend.custom_role_id = formData.custom_role_id;
        }

        updateMutation.mutate({ data: dataToSend, isOnlyNotifications });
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
     * The value the System Access Level select must be showing.
     *
     * A custom role is identified by "custom:<uuid>" because the role alone does
     * not say WHICH one — but the option carrying that value only exists if the
     * role came back from /api/roles, and that endpoint returns ACTIVE roles
     * only, after its own request has resolved.
     *
     * A `<select>` whose value matches no option has selectedIndex -1: the
     * browser shows the first entry ("Employee") and, once opened, highlights
     * nothing — which is why the level looked wrong AND why no option in the
     * list looked like the current one. `accessOptionMissing` below closes that
     * gap by rendering the held role itself.
     */
    const accessValue =
        data.role === 'custom'
            // Even with no id — a row from before migration 027, or a broken
            // assignment. Falling through to `data.role` here produced the bare
            // string "custom", which matches no option and put the control back
            // to showing "Employee" for someone who is not one.
            ? `custom:${data.custom_role_id ?? ''}`
            : data.role || "employee";

    /**
     * The employee holds a custom role that the dropdown cannot offer — the
     * roles list has not loaded yet, or the role has since been deactivated or
     * deleted. Either way it still has to be the selected option, or the control
     * silently misreports this person's access.
     */
    const accessOptionMissing =
        data.role === 'custom' &&
        !(customRoles ?? []).some((r: CustomRoleOption) => r.role_id === data.custom_role_id);

    /**
     * The selected custom role is backed by a role that still exists.
     *
     * Distinct from `!accessOptionMissing`, which is also true while the roles
     * query is in flight — this one is only consulted once `customRoles` has
     * arrived, so a warning never flashes during load.
     */
    const accessResolved =
        !!data.custom_role_id &&
        (customRoles ?? []).some((r: CustomRoleOption) => r.role_id === data.custom_role_id);

    /**
     * The colour a level wears, wherever it appears.
     *
     * The control used to be a plain grey select whose only clue to a promotion
     * was the word inside it, backed up by a 10px line underneath. An access
     * level is the most consequential field on this page — it decides what the
     * person can open — so it is the one that should be impossible to misread at
     * a glance. Same palette as the Access column on the employees list, so a
     * custom role is the same violet in both places.
     */
    const toneFor = (role: string | null | undefined) =>
        role === 'custom'
            ? {
                field: "border-violet-400 bg-violet-50 text-violet-900 dark:border-violet-700 dark:bg-violet-950/40 dark:text-violet-100",
                icon: "text-violet-600 dark:text-violet-300",
            }
            : role === 'manager'
                ? {
                    field: "border-[hsl(var(--brand))]/50 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]",
                    icon: "text-[hsl(var(--brand))]",
                }
                : role === 'supervisor'
                    ? {
                        field: "border-blue-400 bg-blue-50 text-blue-900 dark:border-blue-700 dark:bg-blue-950/40 dark:text-blue-100",
                        icon: "text-blue-600 dark:text-blue-300",
                    }
                    : {
                        field: "border-[hsl(var(--input))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))]",
                        icon: "text-[hsl(var(--muted-foreground))]",
                    };

    /**
     * Colours for the OPTIONS, which are a separate problem from the field.
     *
     * A native <select> renders its popup with the control's own background and
     * text colour unless each <option> declares its own — so the tint that makes
     * the closed field readable at a glance was also painting the entire open
     * dropdown violet (or brand blue, or blue) with matching text, and every
     * option inherited the field's 16px bold. That is the "odd background": not
     * the field, the list. Pinning the options to the normal surface keeps the
     * tint where it is useful and leaves the menu looking like a menu.
     */
    const ACCESS_OPTION_CLASS = cn(
        "[&>option]:bg-[hsl(var(--card))] [&>option]:text-[hsl(var(--foreground))]",
        "[&>option]:font-medium [&>option]:text-sm",
        "[&>option:disabled]:text-[hsl(var(--muted-foreground))]",
        "[&>optgroup]:bg-[hsl(var(--card))] [&>optgroup]:text-[hsl(var(--muted-foreground))]",
        "[&>optgroup]:font-semibold",
        "[&>optgroup>option]:bg-[hsl(var(--card))] [&>optgroup>option]:text-[hsl(var(--foreground))]",
        "[&>optgroup>option]:font-medium [&>optgroup>option]:text-sm",
        "[&>optgroup>option:disabled]:text-[hsl(var(--muted-foreground))]"
    );

    /** What a level is called, in words. */
    const labelFor = (role: string | null | undefined, customRoleId: string | null | undefined) => {
        if (role === 'custom') {
            const live = (customRoles ?? []).find((r: CustomRoleOption) => r.role_id === customRoleId);
            return live?.name || employee?.role_name || 'Custom role';
        }
        if (role === 'manager') return 'Manager';
        if (role === 'supervisor') return 'Supervisor';
        return 'Employee';
    };

    /** The control follows the PENDING choice, so picking a level previews it. */
    const accessTone = toneFor(data.role);

    /**
     * The header chip follows the SAVED record.
     *
     * Deliberately not `data`: that carries an unsaved selection, and a chip at
     * the top of the page announcing a promotion that has not been written yet
     * is a claim about this person's access that is not true.
     */
    const savedAccessTone = toneFor(employee?.role);
    const savedAccessLabel = labelFor(employee?.role, employee?.custom_role_id);


    return (
        <DashboardLayout role="owner" pageTitle="" pageDescription="" actions={null}>
            <div className="flex flex-col gap-4">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => router.back()}
                    className="flex items-center justify-center text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]/30 w-10 h-10 rounded-full transition-colors"
                >
                    <MoveLeft size={28} strokeWidth={2.5} />
                </Button>

                <div className="flex flex-col lg:flex-row bg-[hsl(var(--background))] rounded-xl border border-[hsl(var(--border))] lg:overflow-hidden lg:h-[calc(100vh-120px)] relative">
                    <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full flex flex-col lg:flex-row h-full">
                        {/* Minimal Sidebar Navigation */}
                        <div className="w-full lg:w-64 bg-[hsl(var(--muted))]/20 flex flex-col shrink-0 border-b lg:border-b-0 lg:border-r border-[hsl(var(--border))]">
                            {/* Profile Info Section */}
                            <div className="p-4 lg:p-6">
                                <div className="flex flex-row lg:flex-col items-center lg:text-center gap-4 lg:space-y-4 mb-2 lg:mb-8">
                                    <div className="relative">
                                        <div className="flex h-16 w-16 lg:h-20 lg:w-20 items-center justify-center rounded-2xl bg-[hsl(var(--brand))] text-white text-2xl lg:text-3xl font-bold shadow-sm">
                                            {employee.first_name?.[0]}{employee.last_name?.[0]}
                                        </div>
                                        <div className="absolute -bottom-1 -right-1">
                                            <StatusBadge status={employee.status} className="h-5 lg:h-6 border-2 border-[hsl(var(--background))] px-1.5 lg:px-2 text-[9px] lg:text-[10px]" />
                                        </div>
                                    </div>
                                    <div className="min-w-0">
                                        <h1 className="text-base lg:text-lg font-bold text-[hsl(var(--foreground))] leading-tight truncate">
                                            {employee.first_name} {employee.last_name}
                                        </h1>
                                        <p className="text-[10px] lg:text-xs text-[hsl(var(--muted-foreground))] mt-0.5 truncate">
                                            {employee.role_title || 'Employee'}
                                        </p>
                                        {/*
                                          The access level, named and coloured, on the
                                          screen you land on.

                                          It used to print the raw column here — "(custom)"
                                          in faded 10px grey — which is the database's word
                                          for it, not the owner's. The role's own name says
                                          what was actually granted, and the chip carries
                                          the same colour the Employment tab's control and
                                          the employees list use for that level.
                                        */}
                                        <span className={cn(
                                            "mt-1.5 inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[10px] lg:text-[11px] font-bold",
                                            savedAccessTone.field
                                        )}>
                                            <Shield size={11} aria-hidden="true" className="shrink-0" />
                                            <span className="truncate">{savedAccessLabel}</span>
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div className="px-3 pb-3 lg:pb-0 flex-1 overflow-x-auto lg:overflow-x-visible no-scrollbar">
                                <TabsList className="flex flex-row lg:flex-col h-auto bg-transparent p-0 gap-1 items-center lg:items-stretch w-max lg:w-full">
                                    <TabsTrigger value="overview" className="justify-start px-4 py-2 lg:py-2.5 rounded-lg data-[state=active]:bg-[hsl(var(--background))] data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:border-[hsl(var(--border))] transition-all text-xs lg:text-sm font-medium gap-2 lg:gap-3 hover:bg-[hsl(var(--muted))]/30 border border-transparent whitespace-nowrap">
                                        <User size={16} className="shrink-0 lg:w-4.5 lg:h-4.5" />
                                        <span>Personal</span>
                                    </TabsTrigger>
                                    <TabsTrigger value="employment" className="justify-start px-4 py-2 lg:py-2.5 rounded-lg data-[state=active]:bg-[hsl(var(--background))] data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:border-[hsl(var(--border))] transition-all text-xs lg:text-sm font-medium gap-2 lg:gap-3 hover:bg-[hsl(var(--muted))]/30 border border-transparent whitespace-nowrap">
                                        <Briefcase size={16} className="shrink-0 lg:w-4.5 lg:h-4.5" />
                                        <span>Employment</span>
                                    </TabsTrigger>
                                    <TabsTrigger value="shifts" className="justify-start px-4 py-2 lg:py-2.5 rounded-lg data-[state=active]:bg-[hsl(var(--background))] data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:border-[hsl(var(--border))] transition-all text-xs lg:text-sm font-medium gap-2 lg:gap-3 hover:bg-[hsl(var(--muted))]/30 border border-transparent whitespace-nowrap">
                                        <CalendarClock size={16} className="shrink-0 lg:w-4.5 lg:h-4.5" />
                                        <span>Roster</span>
                                    </TabsTrigger>
                                    <TabsTrigger value="timesheets" className="justify-start px-4 py-2 lg:py-2.5 rounded-lg data-[state=active]:bg-[hsl(var(--background))] data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:border-[hsl(var(--border))] transition-all text-xs lg:text-sm font-medium gap-2 lg:gap-3 hover:bg-[hsl(var(--muted))]/30 border border-transparent whitespace-nowrap">
                                        <Clock size={16} className="shrink-0 lg:w-4.5 lg:h-4.5" />
                                        <span>Timesheets</span>
                                    </TabsTrigger>
                                    <TabsTrigger value="leave" className="justify-start px-4 py-2 lg:py-2.5 rounded-lg data-[state=active]:bg-[hsl(var(--background))] data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:border-[hsl(var(--border))] transition-all text-xs lg:text-sm font-medium gap-2 lg:gap-3 hover:bg-[hsl(var(--muted))]/30 border border-transparent whitespace-nowrap">
                                        <Calendar size={16} className="shrink-0 lg:w-4.5 lg:h-4.5" />
                                        <span>Leave</span>
                                    </TabsTrigger>
                                </TabsList>
                            </div>
                        </div>

                        {/* Simple Content Area */}
                        <div className="flex-1 flex flex-col min-h-0 bg-[hsl(var(--background))] relative">
                            {/* Simple Actions Bar */}
                            <div className="sticky lg:absolute top-0 lg:top-6 right-0 lg:right-8 z-30 flex items-center justify-end gap-3 p-4 lg:p-0 bg-[hsl(var(--background))]/80 lg:bg-transparent backdrop-blur-md lg:backdrop-blur-none border-b lg:border-b-0 border-[hsl(var(--border))]">
                                {(activeTab === 'overview' || activeTab === 'employment') && editing && (
                                    <div className="flex gap-2 w-full lg:w-auto">
                                        <Button
                                            variant="outline"
                                            className="flex-1 lg:flex-none rounded-lg px-4 h-9 text-xs"
                                            onClick={() => {
                                                setEditing(false);
                                                // Reset to original employee data
                                                const normalizedData = {
                                                    ...employee,
                                                    date_of_birth: employee.date_of_birth || employee.dob || "",
                                                    bank_account_name: employee.bank_account_name || "",
                                                    bank_bsb: employee.bank_bsb || "",
                                                    bank_account_number: employee.bank_account_number || "",
                                                    abn: employee.abn || "",
                                                    tfn: employee.tfn || "",
                                                    can_order_liquor: employee.can_order_liquor ?? false,
                                                    attendance_notifications_enabled: employee.attendance_notifications_enabled ?? false,
                                                    shift_requests_notifications_enabled: employee.shift_requests_notifications_enabled ?? true,
                                                    timesheet_notifications_enabled: employee.timesheet_notifications_enabled ?? true,
                                                    leave_requests_notifications_enabled: employee.leave_requests_notifications_enabled ?? true,
                                                    new_member_notifications_enabled: employee.new_member_notifications_enabled ?? true,
                                                };
                                                setFormData(normalizedData);
                                            }}
                                        >
                                            Cancel
                                        </Button>
                                        <Button
                                            className="flex-1 lg:flex-none rounded-lg px-4 h-9 font-bold bg-[hsl(var(--brand))] text-white text-xs"
                                            onClick={handleSave}
                                            loading={updateMutation.isPending}
                                        >
                                            Save
                                        </Button>
                                    </div>
                                )}
                            </div>

                            {/* Scrollable Tab Content */}
                            <div className="flex-1 overflow-y-auto pt-4 lg:pt-16 custom-scrollbar">
                                <div className="w-full mx-auto px-4 lg:px-8 pb-16">
                                    <TabsContent value="overview" className="mt-0 space-y-8 lg:space-y-12">
                                        <Tabs defaultValue="general" className="w-full">
                                            <div className="flex justify-center mb-6 lg:mb-8 overflow-x-auto no-scrollbar">
                                                <TabsList className="bg-[hsl(var(--muted))]/30 p-1 rounded-lg w-max flex">
                                                    <TabsTrigger value="general" className="rounded-md px-4 lg:px-6 py-1.5 text-[10px] lg:text-xs font-semibold data-[state=active]:bg-white data-[state=active]:shadow-sm whitespace-nowrap">General</TabsTrigger>
                                                    <TabsTrigger value="auth" className="rounded-md px-4 lg:px-6 py-1.5 text-[10px] lg:text-xs font-semibold data-[state=active]:bg-white data-[state=active]:shadow-sm whitespace-nowrap">Security</TabsTrigger>
                                                    <TabsTrigger value="compliance" className="rounded-md px-4 lg:px-6 py-1.5 text-[10px] lg:text-xs font-semibold data-[state=active]:bg-white data-[state=active]:shadow-sm whitespace-nowrap">Documents</TabsTrigger>
                                                </TabsList>
                                            </div>

                                            <TabsContent value="general" className="mt-0 space-y-10">
                                                <section className="space-y-6">
                                                    <div>
                                                        <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Identity & Contact</h3>
                                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">Core information used for identification.</p>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                                        <Input label="Employee ID" value={data.employee_id || ""} disabled={true} />
                                                        <Input label="First Name" showAsterisk value={data.first_name || ""} onChange={(e) => updateField("first_name", e.target.value)} />
                                                        <Input label="Last Name" showAsterisk value={data.last_name || ""} onChange={(e) => updateField("last_name", e.target.value)} />
                                                        {/*
                                                          Wrapped so the hint below sits under the field
                                                          rather than becoming its own grid cell.

                                                          Someone added by hand with no email cannot sign
                                                          in at all, and nothing on this page said so: the
                                                          "Set Account Password" field appears only once an
                                                          email exists, so an empty Email box looked the
                                                          same whether an account was coming or was never
                                                          possible. Say which, and say it is optional —
                                                          casual staff who only ever get rostered and
                                                          clocked in at the kiosk do not need a login.
                                                        */}
                                                        <div className="space-y-1.5">
                                                            <Input label="Email Address" showAsterisk type="email" value={data.email || ""} onChange={(e) => updateField("email", e.target.value)} />
                                                            {!employee.user_id && !data.email && (
                                                                <p className="ml-0.5 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
                                                                    <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                                                                    <span>
                                                                        No email, so this person cannot sign in to the app. Add one to set up their login. They can still be rostered and clocked in without it.
                                                                    </span>
                                                                </p>
                                                            )}
                                                        </div>
                                                        {!employee.user_id && data.email && (
                                                            <Input
                                                                label="Set Account Password"
                                                                showAsterisk
                                                                type="password"
                                                                placeholder="Min. 6 characters"
                                                                value={data.password || ""}
                                                                onChange={(e) => updateField("password", e.target.value)}
                                                            />
                                                        )}
                                                        <Input label="Phone Number" value={data.phone || ""} onChange={(e) => updateField("phone", e.target.value)} />
                                                        <Input
                                                            label="Date of Birth"
                                                            type={data.date_of_birth ? "date" : "text"}
                                                            placeholder="Not Set"
                                                            value={data.date_of_birth || ""}
                                                            onFocus={(e) => e.target.type = 'date'}
                                                            onBlur={(e) => { if (!e.target.value) e.target.type = 'text' }}
                                                            onChange={(e) => updateField("date_of_birth", e.target.value)}
                                                        />
                                                    </div>
                                                </section>

                                                <section className="space-y-6 pt-4">
                                                    <div>
                                                        <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Emergency Contacts</h3>
                                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">Contacts to reach in case of emergency.</p>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                        <Input label="Primary Contact Name" value={data.emergency_contact_name || ""} onChange={(e) => updateField("emergency_contact_name", e.target.value)} />
                                                        <Input label="Primary Contact Phone" value={data.emergency_contact_phone || ""} onChange={(e) => updateField("emergency_contact_phone", e.target.value)} />
                                                    </div>
                                                </section>
                                            </TabsContent>

                                            <TabsContent value="auth" className="mt-0">
                                                <div className="space-y-6">
                                                    <div>
                                                        <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Security & System Permissions</h3>
                                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">Manage access controls and special feature permissions.</p>
                                                    </div>

                                                    {data.role === 'manager' ? (
                                                        <div className="space-y-6">
                                                            {data.role === 'manager' && (
                                                                <Card className="border border-[hsl(var(--border))] bg-white">
                                                                    <CardContent className="p-6 flex items-center justify-between gap-6">
                                                                        <div className="space-y-1 max-w-lg">
                                                                            <p className="font-bold text-sm text-[hsl(var(--foreground))]">Liquor Ordering Authorization</p>
                                                                            <p className="text-xs text-[hsl(var(--muted-foreground))] leading-relaxed">
                                                                                Allow this manager to finalize daily liquor/alcohol orders. If disabled, they can count liquor stock, but cannot submit the replenishment order to liquor suppliers.
                                                                            </p>
                                                                        </div>
                                                                        <Switch
                                                                            checked={!!data.can_order_liquor}
                                                                            onCheckedChange={(val) => {
                                                                                updateField("can_order_liquor", val);
                                                                            }}
                                                                        />
                                                                    </CardContent>
                                                                </Card>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div className="text-center p-8 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--muted))]/5">
                                                            <Shield size={32} className="text-[hsl(var(--muted-foreground))] opacity-30 mx-auto mb-3" />
                                                            <p className="text-sm text-[hsl(var(--muted-foreground))] font-medium">Standard Employee Permissions</p>
                                                            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-1 max-w-md mx-auto">
                                                                Standard employee accounts cannot manage catalogs, setup suppliers, or place liquor orders. Permissions can be set if their System Access Level is upgraded to Manager.
                                                            </p>
                                                        </div>
                                                    )}

                                                    {/* Password Reset Section */}
                                                    <Card className="border border-[hsl(var(--border))] bg-white">
                                                        <CardContent className="p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
                                                            <div className="space-y-1 max-w-lg">
                                                                <p className="font-bold text-sm text-[hsl(var(--foreground))]">Reset Account Password</p>
                                                                {data.user_id ? (
                                                                    <p className="text-xs text-[hsl(var(--muted-foreground))] leading-relaxed">
                                                                        Force update the password for this user's account. They will use the new password on their next sign in.
                                                                    </p>
                                                                ) : (
                                                                    <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-950/20 px-2.5 py-1.5 rounded-lg border border-amber-200/50 leading-relaxed">
                                                                        No login account exists for this employee. Users must have a system account (linked email) to reset their password.
                                                                    </p>
                                                                )}
                                                            </div>
                                                            <Button
                                                                variant="outline"
                                                                disabled={!data.user_id}
                                                                onClick={() => setResetModalOpen(true)}
                                                                className="text-xs shrink-0 rounded-lg"
                                                            >
                                                                Reset Password
                                                            </Button>
                                                        </CardContent>
                                                    </Card>
                                                </div>
                                            </TabsContent>

                                            <TabsContent value="compliance" className="mt-0">
                                                <div className="space-y-6">
                                                    <div>
                                                        <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Compliance & Certifications</h3>
                                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">Active qualifications and documentation.</p>
                                                    </div>
                                                    {data.certificates && data.certificates.length > 0 ? (
                                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                            {data.certificates.map((cert: any) => (
                                                                <div key={cert.certificate_id} className="flex items-center justify-between p-4 rounded-xl border border-[hsl(var(--border))] bg-white shadow-sm">
                                                                    <div>
                                                                        <p className="font-bold text-sm">{cert.name}</p>
                                                                        {cert.expiry_date && (
                                                                            <p className="text-[10px] text-[hsl(var(--muted-foreground))] mt-0.5">Expires: {new Date(cert.expiry_date).toLocaleDateString()}</p>
                                                                        )}
                                                                    </div>
                                                                    <StatusBadge status={cert.expiry_date && new Date(cert.expiry_date) < new Date() ? "expired" : "active"} className="px-2 py-0.5" />
                                                                </div>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <div className="text-center p-12 rounded-xl border-2 border-dashed border-[hsl(var(--border))] bg-[hsl(var(--muted))]/5">
                                                            <FileText size={32} className="text-[hsl(var(--muted-foreground))] opacity-30 mx-auto mb-3" />
                                                            <p className="text-sm text-[hsl(var(--muted-foreground))] font-medium">No documentation records found</p>
                                                        </div>
                                                    )}
                                                </div>
                                            </TabsContent>
                                        </Tabs>

                                        {/*
                                          Dangerous Zone.

                                          Hidden outright rather than disabled for a role without delete: a
                                          greyed-out "Permanent Account Deletion" panel is a large block of
                                          alarm that exists only to say no. /api/employees/[id] gates its
                                          DELETE at 'delete', so an "Add & edit" role can still correct this
                                          person's record and deactivate them -- just not erase them.
                                        */}
                                        {canDeleteEmployee && (
                                            <div className="pt-8 lg:pt-12 border-t border-[hsl(var(--border))]">
                                                <div className="bg-[hsl(var(--danger-light))]/10 rounded-xl p-6 lg:p-8 border border-[hsl(var(--danger))]/20 flex flex-col md:flex-row md:items-center justify-between gap-6">
                                                    <div className="space-y-2">
                                                        <h3 className="text-sm lg:text-base font-bold text-[hsl(var(--danger))] flex items-center gap-2 uppercase tracking-wide">
                                                            <Trash2 size={16} className="lg:w-4.5 lg:h-4.5" /> Danger Zone
                                                        </h3>
                                                        <div>
                                                            <p className="text-xs lg:text-sm font-bold text-[hsl(var(--foreground))]">Permanent Account Deletion</p>
                                                            <p className="text-[10px] lg:text-xs text-[hsl(var(--muted-foreground))] max-w-md leading-relaxed">
                                                                This will permanently remove the employee and all historical data. This action cannot be undone.
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <Button
                                                        variant="danger"
                                                        className="shrink-0 rounded-lg px-6 h-10 font-bold text-xs w-full lg:w-auto"
                                                        onClick={() => {
                                                            setDeleteConfirmText("");
                                                            setDeleteModalOpen(true);
                                                        }}
                                                        loading={deleteMutation.isPending}
                                                    >
                                                        Delete Record
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                    </TabsContent>

                                    <TabsContent value="employment" className="mt-0 space-y-12">
                                        <section className="space-y-6">
                                            <div>
                                                <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Employment Structure</h3>
                                                <p className="text-sm text-[hsl(var(--muted-foreground))]">Role and contractual details.</p>
                                            </div>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                <Input label="Position / Role (Job Title)" value={data.role_title || ""} onChange={(e) => updateField("role_title", e.target.value)} />
                                                <div className="space-y-1.5 focus-within:text-[hsl(var(--brand))] transition-colors group">
                                                    <label className="text-xs font-semibold text-[hsl(var(--muted-foreground))] ml-0.5 group-focus-within:text-[hsl(var(--brand))]">
                                                        System Access Level <span className="text-[#FF4A4A]">*</span>
                                                    </label>
                                                    <div className="relative">
                                                        {/*
                                                          One select covers both built-in and owner-defined
                                                          roles. Custom roles carry their id in the option
                                                          value ("custom:<uuid>") because the role alone is
                                                          not enough to identify WHICH custom role — the API
                                                          needs both.
                                                        */}
                                                        <select
                                                            value={accessValue}
                                                            aria-label="System access level"
                                                            onChange={(e) => {
                                                                const val = e.target.value;
                                                                if (val.startsWith('custom:')) {
                                                                    updateField("role", "custom");
                                                                    updateField("custom_role_id", val.slice('custom:'.length));
                                                                } else {
                                                                    updateField("role", val);
                                                                    // Clear it, or moving to a built-in role
                                                                    // would still send a stale role id.
                                                                    updateField("custom_role_id", null);
                                                                }
                                                            }}
                                                            className={cn(
                                                                // Taller, bolder and bigger than the fields
                                                                // around it, because it is the field that
                                                                // decides what this person can open.
                                                                "flex h-12 w-full cursor-pointer appearance-none rounded-lg border-2 pl-10 pr-9 text-base font-bold",
                                                                "transition-colors focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/25",
                                                                accessTone.field,
                                                                // Keeps the tint out of the open dropdown.
                                                                ACCESS_OPTION_CLASS
                                                            )}
                                                        >
                                                            <option value="employee">Employee</option>
                                                            <option
                                                                value="manager"
                                                                disabled={(data.status === 'inactive' || data.status === 'invited') && employee?.role !== 'manager'}
                                                            >
                                                                Manager
                                                            </option>
                                                            <option
                                                                value="supervisor"
                                                                disabled={(data.status === 'inactive' || data.status === 'invited') && employee?.role !== 'supervisor'}
                                                            >
                                                                Supervisor
                                                            </option>
                                                            {/*
                                                              The role this person actually holds, when the
                                                              list cannot offer it: still loading, or
                                                              deactivated since it was assigned. Without this
                                                              option the value matches nothing, and a select
                                                              with selectedIndex -1 shows its FIRST entry and
                                                              highlights none of them when opened.
                                                            */}
                                                            {accessOptionMissing && (
                                                                // Same expression as accessValue, so the two
                                                                // cannot disagree — including the id-less
                                                                // case, where both resolve to "custom:".
                                                                <option value={accessValue}>
                                                                    {employee?.role_name
                                                                        || (data.custom_role_id ? "Custom role" : "Custom role (not set)")}
                                                                    {customRoles && data.custom_role_id ? " — no longer available" : ""}
                                                                </option>
                                                            )}
                                                            {customRoles && customRoles.length > 0 && (
                                                                <optgroup label="Custom roles">
                                                                    {customRoles.map((r: CustomRoleOption) => (
                                                                        <option
                                                                            key={r.role_id}
                                                                            value={`custom:${r.role_id}`}
                                                                            disabled={
                                                                                (data.status === 'inactive' || data.status === 'invited') &&
                                                                                employee?.custom_role_id !== r.role_id
                                                                            }
                                                                        >
                                                                            {r.name}
                                                                        </option>
                                                                    ))}
                                                                </optgroup>
                                                            )}
                                                        </select>
                                                        <span className={cn(
                                                            "pointer-events-none absolute left-3 top-1/2 -translate-y-1/2",
                                                            accessTone.icon
                                                        )}>
                                                            <Shield size={17} aria-hidden="true" />
                                                        </span>
                                                        <span className={cn(
                                                            "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2",
                                                            accessTone.icon
                                                        )}>
                                                            <ChevronDown size={16} aria-hidden="true" />
                                                        </span>
                                                    </div>
                                                    {/*
                                                      No "Currently: …" line any more — the control above
                                                      states the level in its own text, at its own size and
                                                      in its own colour. Restating it in 10px grey underneath
                                                      was the only place it was legible, which was the
                                                      problem rather than the fix.
                                                    */}
                                                    {/*
                                                      The role is 'custom' but no live role backs it — the
                                                      assignment predates migration 027, or the role was
                                                      deleted underneath it. Saving in this state is refused
                                                      by handleSave, so say what to do instead of letting the
                                                      owner discover it at the Save button.
                                                    */}
                                                    {data.role === 'custom' && customRoles && !accessResolved && (
                                                        <p className="ml-0.5 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
                                                            <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                                                            <span>
                                                                {customRoles.length === 0
                                                                    ? "No custom roles exist yet — create one in Settings → Roles, or move this person to a built-in level."
                                                                    : "This person's custom role is no longer available. Choose one from the list before saving."}
                                                            </span>
                                                        </p>
                                                    )}
                                                    {data.role === 'custom' && accessResolved && (
                                                        <p className="ml-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                                                            Module access for this role is set in{" "}
                                                            <Link href="/owner/settings/roles" className="font-semibold text-[hsl(var(--brand))] underline underline-offset-2">
                                                                Settings &rarr; Roles
                                                            </Link>
                                                        </p>
                                                    )}
                                                    {/*
                                                      Says why most of the list is greyed out.

                                                      An invited or deactivated person cannot be moved to a
                                                      higher level, so every option but their current one is
                                                      disabled — with nothing explaining it, the dropdown
                                                      just looked broken.

                                                      'invited' covers two different people, and saying
                                                      "has not accepted their invite" to both was wrong for
                                                      one of them:

                                                        user_id set  — invited by email; an auth account
                                                                       exists and is waiting on them.
                                                        user_id null — added by hand with no login at all.
                                                                       /api/employees stores them as
                                                                       'invited' rather than 'inactive' on
                                                                       purpose (:532-539) — 'inactive' is the
                                                                       terminated state and would hide them
                                                                       from every roster query.

                                                      Nobody ever sent that second person an invite, so
                                                      telling their manager to wait for one described a
                                                      step that does not exist. Point at the fix instead:
                                                      the email + password fields on Overview → General are
                                                      what create the account.
                                                    */}
                                                    {(data.status === 'inactive' || data.status === 'invited') && (
                                                        <p className="ml-0.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
                                                            {data.status === 'inactive'
                                                                ? "This person is deactivated, so their access level cannot be changed. Reactivate them first."
                                                                : data.user_id
                                                                    ? "This person has not accepted their invite yet, so their access level cannot be changed."
                                                                    : "This person has no login account, so their access level cannot be changed. Add an email address and password under Overview → General to create one."}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="space-y-1.5">
                                                    <label className="text-xs font-semibold text-[hsl(var(--muted-foreground))] ml-0.5">
                                                        Employment Basis <span className={cn(
                                                            "ml-0.5 transition-colors duration-200",
                                                            data.employment_type ? "text-[hsl(var(--foreground))]" : "text-[#FF4A4A]"
                                                        )}>*</span>
                                                    </label>
                                                    <select
                                                        value={data.employment_type || "full_time"}
                                                        onChange={(e) => updateField("employment_type", e.target.value)}
                                                        className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 appearance-none"
                                                    >
                                                        <option value="full_time">Full Time</option>
                                                        <option value="part_time">Part Time</option>
                                                        <option value="casual">Casual</option>
                                                        <option value="contract">Contract</option>
                                                    </select>
                                                </div>
                                                <div className="space-y-1.5">
                                                    <label className="text-xs font-semibold text-[hsl(var(--muted-foreground))] ml-0.5">
                                                        Pay Cycle <span className={cn(
                                                            "ml-0.5 transition-colors duration-200",
                                                            data.pay_cycle ? "text-[hsl(var(--foreground))]" : "text-[#FF4A4A]"
                                                        )}>*</span>
                                                    </label>
                                                    <select
                                                        value={data.pay_cycle || ""}
                                                        onChange={(e) => updateField("pay_cycle", e.target.value)}
                                                        className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 appearance-none"
                                                    >
                                                        <option value="" disabled>Not Set</option>
                                                        <option value="weekly">Weekly</option>
                                                        <option value="fortnightly">Fortnightly</option>
                                                        <option value="monthly">Monthly</option>
                                                    </select>
                                                </div>
                                                <div className="space-y-1.5">
                                                    <label className="text-xs font-semibold text-[hsl(var(--muted-foreground))] ml-0.5">Lifecycle Status</label>
                                                    <select
                                                        value={data.status || "active"}
                                                        onChange={(e) => updateField("status", e.target.value)}
                                                        disabled={data.status === 'invited'}
                                                        className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 appearance-none"
                                                    >
                                                        <option value="active">Active Service</option>
                                                        <option value="inactive">Inactive</option>
                                                        <option value="invited" disabled>Awaiting Onboarding</option>
                                                    </select>
                                                    {data.status === 'invited' && <p className="text-[10px] text-[hsl(var(--muted-foreground))] pt-1 ml-0.5">Locked until onboarding complete.</p>}
                                                </div>
                                                <Input
                                                    label="TFN"
                                                    showAsterisk
                                                    value={data.tfn || ""}
                                                    onChange={(e) => updateField("tfn", e.target.value)}
                                                    placeholder="Format: 000 000 000"
                                                />
                                            </div>
                                        </section>

                                        <section className="space-y-6 pt-6 border-t border-[hsl(var(--border))]">
                                            <div>
                                                <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Bank & Identity</h3>
                                                <p className="text-sm text-[hsl(var(--muted-foreground))]">Financial details for payroll processing.</p>
                                            </div>
                                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                                <Input label="Account Name" value={data.bank_account_name || ""} onChange={(e) => updateField("bank_account_name", e.target.value)} />
                                                <Input label="BSB Number" value={data.bank_bsb || ""} onChange={(e) => updateField("bank_bsb", e.target.value)} />
                                                <Input label="Account Number" value={data.bank_account_number || ""} onChange={(e) => updateField("bank_account_number", e.target.value)} />
                                            </div>
                                        </section>

                                        {/* Home address, TFN declaration and superannuation.
                                            Shared with the onboarding form — Xero Payroll needs
                                            the same set from both. TFN and ABN moved in here from
                                            "Bank & Identity" so the whole declaration reads as one
                                            thing. */}
                                        <PayrollDetailsFields data={data} updateField={updateField} />

                                        <section className="space-y-6 pt-6 border-t border-[hsl(var(--border))]">
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <h3 className="text-lg font-bold text-[hsl(var(--foreground))]">Pay Scale History</h3>
                                                    <p className="text-sm text-[hsl(var(--muted-foreground))]">Historical record of hourly rates.</p>
                                                </div>
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    className="rounded-lg px-4"
                                                    onClick={() => {
                                                        setEditingRateId(null);
                                                        setNewRate("");
                                                        setEffectiveFrom("");
                                                        setSaturdayMultiplier("1.25");
                                                        setSundayMultiplier("1.50");
                                                        setPublicHolidayMultiplier("2.50");
                                                        setEveningRate("");
                                                        setEveningStartTime("");
                                                        setEveningEndTime("");
                                                        setRateOpen(true);
                                                    }}
                                                >
                                                    <Plus size={14} className="mr-2" /> Add Rate
                                                </Button>
                                            </div>

                                            <div className="border border-[hsl(var(--border))] rounded-xl overflow-hidden shadow-sm bg-white">
                                                {/* Desktop Table */}
                                                <div className="hidden lg:block overflow-x-auto no-scrollbar">
                                                    <table className="w-full text-sm text-left">
                                                        <thead>
                                                            <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/10 text-xs font-bold uppercase text-[hsl(var(--muted-foreground))]">
                                                                <th className="px-6 py-4">Effective</th>
                                                                <th className="px-6 py-4">Status</th>
                                                                <th className="px-6 py-4">Base Rate</th>
                                                                <th className="px-6 py-4">Sat Multi</th>
                                                                <th className="px-6 py-4">Sun Multi</th>
                                                                <th className="px-6 py-4">Holi Multi</th>
                                                                <th className="px-6 py-4">Eve Rate</th>
                                                                <th className="px-6 py-4">Eve Window</th>
                                                                <th className="px-6 py-4 text-right">Actions</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody className="divide-y divide-[hsl(var(--border))]">
                                                            {isLoadingRates ? (
                                                                <tr><td colSpan={9} className="px-6 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]">Loading...</td></tr>
                                                            ) : rateHistory && rateHistory.length > 0 ? (
                                                                rateHistory.map((rate: any) => (
                                                                    <tr key={rate.rate_history_id} className="hover:bg-[hsl(var(--muted))]/5 transition-colors">
                                                                        <td className="px-6 py-4 font-medium">{new Date(rate.effective_from).toLocaleDateString()}</td>
                                                                        <td className="px-6 py-4">
                                                                            {rate.effective_to ? (
                                                                                <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/20 px-2 py-0.5 rounded">Past</span>
                                                                            ) : (
                                                                                <span className="text-[10px] font-bold text-[hsl(var(--success))] bg-[hsl(var(--success))]/10 px-2 py-0.5 rounded">Current</span>
                                                                            )}
                                                                        </td>
                                                                        <td className="px-6 py-4 font-bold text-[hsl(var(--brand))]">${rate.weekday_rate?.toFixed(2)}/hr</td>
                                                                        <td className="px-6 py-4 text-xs">{rate.saturday_multiplier}x</td>
                                                                        <td className="px-6 py-4 text-xs">{rate.sunday_multiplier}x</td>
                                                                        <td className="px-6 py-4 text-xs">{rate.public_holiday_multiplier}x</td>
                                                                        <td className="px-6 py-4 text-xs">{rate.evening_rate ? `$${rate.evening_rate.toFixed(2)}` : "—"}</td>
                                                                        <td className="px-6 py-4 text-xs">
                                                                            {rate.evening_start_time !== null && rate.evening_end_time !== null
                                                                                ? `${rate.evening_start_time}:00 - ${rate.evening_end_time}:00`
                                                                                : "—"}
                                                                        </td>
                                                                        <td className="px-6 py-4 text-right">
                                                                            <Button
                                                                                variant="ghost"
                                                                                size="sm"
                                                                                className="h-8 w-8 p-0"
                                                                                onClick={() => {
                                                                                    setEditingRateId(rate.rate_history_id);
                                                                                    setNewRate(rate.weekday_rate.toString());
                                                                                    setEffectiveFrom(rate.effective_from);
                                                                                    setSaturdayMultiplier(rate.saturday_multiplier.toString());
                                                                                    setSundayMultiplier(rate.sunday_multiplier.toString());
                                                                                    setPublicHolidayMultiplier(rate.public_holiday_multiplier?.toString() || "2.50");
                                                                                    setEveningRate(rate.evening_rate?.toString() || "");
                                                                                    setEveningStartTime(rate.evening_start_time?.toString() || "");
                                                                                    setEveningEndTime(rate.evening_end_time?.toString() || "");
                                                                                    setRateOpen(true);
                                                                                }}
                                                                            >
                                                                                <Edit3 size={14} className="text-[hsl(var(--muted-foreground))]" />
                                                                            </Button>
                                                                        </td>
                                                                    </tr>
                                                                ))
                                                            ) : (
                                                                <tr><td colSpan={9} className="px-6 py-12 text-center text-xs text-[hsl(var(--muted-foreground))] uppercase tracking-widest">No history found</td></tr>
                                                            )}
                                                        </tbody>
                                                    </table>
                                                </div>

                                                {/* Mobile Card List */}
                                                <div className="lg:hidden divide-y divide-[hsl(var(--border))]">
                                                    {isLoadingRates ? (
                                                        <div className="p-8 text-center text-xs text-[hsl(var(--muted-foreground))]">Loading...</div>
                                                    ) : rateHistory && rateHistory.length > 0 ? (
                                                        rateHistory.map((rate: any) => (
                                                            <div key={rate.rate_history_id} className="p-4 space-y-3">
                                                                <div className="flex items-center justify-between">
                                                                    <div className="space-y-0.5">
                                                                        <p className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">Effective Date</p>
                                                                        <p className="font-bold text-sm">{new Date(rate.effective_from).toLocaleDateString()}</p>
                                                                    </div>
                                                                    {rate.effective_to ? (
                                                                        <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/20 px-2 py-0.5 rounded">Past</span>
                                                                    ) : (
                                                                        <span className="text-[10px] font-bold text-[hsl(var(--success))] bg-[hsl(var(--success))]/10 px-2 py-0.5 rounded">Current</span>
                                                                    )}
                                                                </div>
                                                                <div className="grid grid-cols-2 gap-4 pt-2">
                                                                    <div>
                                                                        <p className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">Base Rate</p>
                                                                        <p className="font-bold text-[hsl(var(--brand))]">${rate.weekday_rate?.toFixed(2)}/hr</p>
                                                                    </div>
                                                                    <div>
                                                                        <p className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">Weekend Multipliers</p>
                                                                        <p className="text-xs">Sat: {rate.saturday_multiplier}x · Sun: {rate.sunday_multiplier}x</p>
                                                                    </div>
                                                                </div>
                                                                <div className="flex items-center justify-between pt-2">
                                                                    <div>
                                                                        <p className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">Evening Rate</p>
                                                                        <p className="text-xs">{rate.evening_rate ? `$${rate.evening_rate.toFixed(2)} (${rate.evening_start_time}:00-${rate.evening_end_time}:00)` : "No evening rate"}</p>
                                                                    </div>
                                                                    <Button
                                                                        variant="outline"
                                                                        size="sm"
                                                                        className="h-8 rounded-lg text-[10px]"
                                                                        onClick={() => {
                                                                            setEditingRateId(rate.rate_history_id);
                                                                            setNewRate(rate.weekday_rate.toString());
                                                                            setEffectiveFrom(rate.effective_from);
                                                                            setSaturdayMultiplier(rate.saturday_multiplier.toString());
                                                                            setSundayMultiplier(rate.sunday_multiplier.toString());
                                                                            setPublicHolidayMultiplier(rate.public_holiday_multiplier?.toString() || "2.50");
                                                                            setEveningRate(rate.evening_rate?.toString() || "");
                                                                            setEveningStartTime(rate.evening_start_time?.toString() || "");
                                                                            setEveningEndTime(rate.evening_end_time?.toString() || "");
                                                                            setRateOpen(true);
                                                                        }}
                                                                    >
                                                                        Edit Rate
                                                                    </Button>
                                                                </div>
                                                            </div>
                                                        ))
                                                    ) : (
                                                        <div className="p-12 text-center text-xs text-[hsl(var(--muted-foreground))] uppercase tracking-widest">No history found</div>
                                                    )}
                                                </div>
                                            </div>
                                        </section>
                                    </TabsContent>

                                    <TabsContent value="shifts" className="mt-0 animate-in slide-in-from-right-4 duration-300">
                                        <EmployeeShifts employeeId={employeeId} />
                                    </TabsContent>

                                    <TabsContent value="timesheets" className="mt-0 animate-in slide-in-from-right-4 duration-300">
                                        <EmployeeTimesheets employeeId={employeeId} />
                                    </TabsContent>

                                    <TabsContent value="leave" className="mt-0 animate-in slide-in-from-right-4 duration-300">
                                        <EmployeeLeave employeeId={employeeId} />
                                    </TabsContent>
                                </div>
                            </div>
                        </div>
                    </Tabs>
                </div>
            </div>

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
                                    <p className="text-[9px] text-[hsl(var(--muted-foreground))] text-center">24h format (e.g. 18 = 6 PM)</p>
                                </div>
                                <div className="space-y-1.5">
                                    <Input label="Eve End" type="number" value={eveningEndTime} onChange={(e) => setEveningEndTime(e.target.value)} placeholder="23" />
                                    <p className="text-[9px] text-[hsl(var(--muted-foreground))] text-center">24h format (e.g. 23 = 11 PM)</p>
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
        </DashboardLayout>
    );
}