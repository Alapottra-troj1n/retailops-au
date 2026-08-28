"use client";

import React, { useState } from "react";
import { DashboardLayout } from "@/components/layout";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiPatch, apiDelete } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { toast } from "sonner";
import Link from "next/link";
import { SupplierForm } from "@/components/order-guide/SupplierForm";
import {
    Plus,
    Truck,
    Phone,
    Mail,
    Globe,
    ShieldAlert,
    Edit2,
    Trash2,
    Loader2,
    CheckCircle,
    MoveLeft,
    Search,
    X,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";

export default function SupplierManagement() {
    const queryClient = useQueryClient();
    const { user: authUser } = useAuth();
    const isOwner = authUser?.role === "owner";

    /*
      Who may add, change and remove suppliers.

      Built-in roles keep exactly the rules this page already had -- add/edit for
      everyone who can open it, delete for owners only -- because
      useModulePermissions reports every flag true for them, and combining that
      with the delete rule directly would start showing managers a button this
      page has never shown them. A custom role has an actual matrix, so it is
      asked instead: 'Add & edit' gets the first two, only 'Full access' gets
      the third, which is what /api/order-suppliers/[id] enforces anyway.
    */
    const { canWrite, canDelete, isCustomRole } = useModulePermissions("order_guide");
    const mayEditSuppliers = isCustomRole ? canWrite : true;
    const mayDeleteSuppliers = isCustomRole ? canDelete : isOwner;
    const basePath = authUser?.role === "owner" ? "/owner/order-guide" : "/manager/order-guide";

    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [editingSupplier, setEditingSupplier] = useState<any | null>(null);
    const [supplierToDelete, setSupplierToDelete] = useState<{ id: string; name: string } | null>(null);
    const [searchQuery, setSearchQuery] = useState("");
    const [methodFilter, setMethodFilter] = useState("all");

    // Fetch suppliers list
    const { data: suppliers = [], isLoading } = useQuery({
        queryKey: ["order-suppliers"],
        queryFn: () => apiGet<any[]>("/order-suppliers"),
    });

    const filteredSuppliers = React.useMemo(() => {
        let list = [...suppliers];

        if (methodFilter !== "all") {
            list = list.filter((s: any) => s.ordering_method === methodFilter);
        }

        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase().trim();
            list = list.filter((s: any) => {
                const name = (s.supplier_name || "").toLowerCase();
                const contact = (s.contact_person || "").toLowerCase();
                const email = (s.email || "").toLowerCase();
                return name.includes(query) || contact.includes(query) || email.includes(query);
            });
        }

        return list;
    }, [suppliers, searchQuery, methodFilter]);

    const createMutation = useMutation({
        mutationFn: (newSup: any) => apiPost("/order-suppliers", newSup),
        onSuccess: () => {
            toast.success("Supplier created successfully!");
            queryClient.invalidateQueries({ queryKey: ["order-suppliers"] });
            setIsCreateOpen(false);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to create supplier");
        },
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, updates }: { id: string; updates: any }) =>
            apiPatch(`/order-suppliers/${id}`, updates),
        onSuccess: () => {
            toast.success("Supplier updated successfully!");
            queryClient.invalidateQueries({ queryKey: ["order-suppliers"] });
            setEditingSupplier(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update supplier");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/order-suppliers/${id}`),
        onSuccess: () => {
            toast.success("Supplier deleted successfully");
            queryClient.invalidateQueries({ queryKey: ["order-suppliers"] });
            setSupplierToDelete(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete supplier");
        },
    });

    const handleCreateSupplier = (formData: any) => {
        createMutation.mutate(formData);
    };

    const handleUpdateSupplier = (formData: any) => {
        if (!editingSupplier) return;
        updateMutation.mutate({ id: editingSupplier.supplier_id, updates: formData });
    };

    const handleDeleteClick = (id: string, name: string) => {
        if (!mayDeleteSuppliers) {
            toast.error(
                isCustomRole
                    ? "Your role can add and edit suppliers, but not delete them."
                    : "Only owners can delete suppliers."
            );
            return;
        }
        setSupplierToDelete({ id, name });
    };

    return (
        <DashboardLayout
            role={authUser?.role === "owner" ? "owner" : "manager"}
            pageTitle={
                <span className="flex items-center gap-3">
                    <Link
                        href={basePath}
                        className="inline-flex items-center text-[hsl(var(--muted-foreground))] p-1.5 -ml-1.5 transition-transform duration-200 ease-in-out hover:-translate-x-1"
                    >
                        <MoveLeft size={20} strokeWidth={2.5} />
                    </Link>
                    <span>Suppliers</span>
                </span>
            }
            pageDescription="Maintain delivery partners, cutoff times, primary ordering methods, and portal links safely."
        >
            <div className="space-y-6">
                {/* Security Warning Banner */}
                <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-500">
                    <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                        <h4 className="font-bold">Password Security Policy</h4>
                        <p className="leading-relaxed">
                            Supplier portal login credentials and passwords should **never** be entered or stored in this system.
                            Leave passwords on the store computer only. We only display the portal URL for quick staff reference.
                        </p>
                    </div>
                </div>

                {/* Header Action Bar */}
                <div className="flex flex-col gap-4 bg-muted/20 border p-4 rounded-2xl">
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                        <div className="flex items-center gap-2">
                            <Truck className="h-4 w-4 text-muted-foreground" />
                            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                Total Suppliers: {filteredSuppliers.length}
                            </span>
                        </div>
                        {mayEditSuppliers && (
                            <Button onClick={() => setIsCreateOpen(true)} className="w-full sm:w-auto font-semibold">
                                <Plus className="mr-1.5 h-4 w-4" /> Add Supplier
                            </Button>
                        )}
                    </div>

                    <div className="flex flex-col sm:flex-row flex-wrap items-center gap-3 pt-2 border-t border-muted/50 w-full">
                        {/* Search Input */}
                        <div className="relative w-full sm:max-w-xs">
                            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                            <Input
                                placeholder="Search by name, contact or email..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="pl-9 h-9 text-xs"
                            />
                            {searchQuery && (
                                <button
                                    onClick={() => setSearchQuery("")}
                                    className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            )}
                        </div>

                        {/* Method Filter */}
                        <div className="flex items-center gap-2 w-full sm:w-auto">
                            <span className="text-xs font-semibold text-muted-foreground shrink-0">Method:</span>
                            <select
                                value={methodFilter}
                                onChange={(e) => setMethodFilter(e.target.value)}
                                className="flex h-9 w-full sm:w-36 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 disabled:opacity-50 text-foreground"
                            >
                                <option value="all">All Methods</option>
                                <option value="portal">Web Portal</option>
                                <option value="phone">Phone Call</option>
                                <option value="sms">SMS</option>
                                <option value="email">Email</option>
                                <option value="rep">Sales Rep</option>
                                <option value="metcash">Metcash</option>
                            </select>
                        </div>
                    </div>
                </div>

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : suppliers.length === 0 ? (
                    <Card className="border-dashed border-2 text-center py-12 bg-muted/5">
                        <CardContent className="space-y-3">
                            <Truck className="h-10 w-10 text-muted-foreground mx-auto" />
                            <h4 className="font-bold text-foreground">No Suppliers Added</h4>
                            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                Add suppliers to tie order items to specific delivery cut-offs.
                            </p>
                            {mayEditSuppliers && (
                                <Button onClick={() => setIsCreateOpen(true)} className="mt-2 font-semibold">
                                    <Plus className="mr-1.5 h-4 w-4" /> Add First Supplier
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                ) : filteredSuppliers.length === 0 ? (
                    <Card className="border-dashed border-2 text-center py-12 bg-muted/5">
                        <CardContent className="space-y-2">
                            <Truck className="h-10 w-10 text-muted-foreground mx-auto opacity-50" />
                            <h4 className="font-bold text-foreground">No Suppliers Found</h4>
                            <p className="text-sm text-muted-foreground">
                                No suppliers match your search or filter options.
                            </p>
                            <Button variant="outline" size="sm" onClick={() => { setSearchQuery(""); setMethodFilter("all"); }} className="mt-1 font-semibold text-xs">
                                Clear Filters
                            </Button>
                        </CardContent>
                    </Card>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        {filteredSuppliers.map((supplier) => {
                            const isPortal = supplier.portal_url;
                            const dDays = supplier.delivery_days || [];

                            return (
                                <Card
                                    key={supplier.supplier_id}
                                    className={`flex flex-col justify-between hover:shadow-md transition-all border ${supplier.is_active ? "border-border" : "border-dashed opacity-60"
                                        }`}
                                >
                                    <CardHeader className="pb-3 border-b bg-muted/5">
                                        <div className="flex justify-between items-start gap-4">
                                            <div className="space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <CardTitle className="text-base font-bold">
                                                        {supplier.supplier_name}
                                                    </CardTitle>
                                                    {!supplier.is_active && (
                                                        <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded font-semibold uppercase">
                                                            Inactive
                                                        </span>
                                                    )}
                                                </div>
                                                {supplier.contact_person && (
                                                    <p className="text-xs text-muted-foreground font-medium">
                                                        Contact: <span className="text-foreground font-bold">{supplier.contact_person}</span>
                                                    </p>
                                                )}
                                            </div>
                                            <div className="text-xs font-bold bg-brand/10 text-brand px-2 py-0.5 rounded capitalize">
                                                {supplier.ordering_method || "portal"}
                                            </div>
                                        </div>
                                    </CardHeader>

                                    <CardContent className="p-5 space-y-4 text-xs font-semibold">
                                        {/* Contact grid */}
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-muted-foreground">
                                            <div className="flex items-center gap-2">
                                                <Phone className="h-3.5 w-3.5" />
                                                <span>{supplier.phone || "No Phone"}</span>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <Mail className="h-3.5 w-3.5" />
                                                <span className="truncate max-w-45" title={supplier.email}>{supplier.email || "No Email"}</span>
                                            </div>
                                            {supplier.order_cutoff_time && (
                                                <div className="flex items-center gap-2 sm:col-span-2">
                                                    <span className="text-amber-500 font-bold bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                                                        Cut-off: {supplier.order_cutoff_time.substring(0, 5)}
                                                    </span>
                                                </div>
                                            )}
                                        </div>

                                        {/* Delivery Schedule */}
                                        {dDays.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Delivery Days</div>
                                                <div className="flex flex-wrap gap-1">
                                                    {dDays.map((day: string) => (
                                                        <span key={day} className="bg-muted px-1.5 py-0.5 rounded text-[10px] text-foreground">
                                                            {day}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {/* Notes */}
                                        {supplier.notes && (
                                            <div className="bg-muted/30 p-2.5 rounded-lg border border-dashed text-muted-foreground leading-relaxed italic text-[11px]">
                                                "{supplier.notes}"
                                            </div>
                                        )}

                                        {/* Action buttons */}
                                        <div className="flex justify-between items-center pt-3 border-t">
                                            <div>
                                                {isPortal ? (
                                                    <a
                                                        href={supplier.portal_url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex items-center gap-1 text-brand hover:underline font-bold text-xs"
                                                    >
                                                        <Globe className="h-3.5 w-3.5" /> Portal Link
                                                    </a>
                                                ) : (
                                                    <span className="text-muted-foreground italic text-[11px]">No Portal URL</span>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-1">
                                                {mayEditSuppliers && (
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        onClick={() => setEditingSupplier(supplier)}
                                                        className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                                        title="Edit Supplier"
                                                    >
                                                        <Edit2 className="h-3.5 w-3.5" />
                                                    </Button>
                                                )}
                                                {mayDeleteSuppliers && (
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        onClick={() => handleDeleteClick(supplier.supplier_id, supplier.supplier_name)}
                                                        className="h-8 w-8 text-muted-foreground hover:text-red-600 hover:bg-red-50"
                                                        title="Delete Supplier"
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </CardContent>
                                </Card>
                            );
                        })}
                    </div>
                )}

                {/* Create Modal */}
                <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
                    <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle>Add Delivery Supplier</DialogTitle>
                            <DialogDescription>
                                Set contact details, cut-off hours, and ordering configurations.
                            </DialogDescription>
                        </DialogHeader>
                        <SupplierForm
                            onSubmit={handleCreateSupplier}
                            onCancel={() => setIsCreateOpen(false)}
                            isLoading={createMutation.isPending}
                        />
                    </DialogContent>
                </Dialog>

                {/* Edit Modal */}
                <Dialog open={!!editingSupplier} onOpenChange={(open) => !open && setEditingSupplier(null)}>
                    <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle>Edit Supplier Details</DialogTitle>
                            <DialogDescription>
                                Modify contact, scheduling, or ordering fields for the selected supplier.
                            </DialogDescription>
                        </DialogHeader>
                        {editingSupplier && (
                            <SupplierForm
                                initialData={editingSupplier}
                                onSubmit={handleUpdateSupplier}
                                onCancel={() => setEditingSupplier(null)}
                                isLoading={updateMutation.isPending}
                            />
                        )}
                    </DialogContent>
                </Dialog>

                {/* Delete Confirmation Modal */}
                <ConfirmationModal
                    isOpen={!!supplierToDelete}
                    onClose={() => setSupplierToDelete(null)}
                    onConfirm={() => {
                        if (supplierToDelete) {
                            deleteMutation.mutate(supplierToDelete.id);
                        }
                    }}
                    title="Delete Supplier?"
                    description={`Are you sure you want to permanently delete supplier "${supplierToDelete?.name}"?`}
                    confirmLabel="Delete"
                    cancelLabel="Cancel"
                    variant="danger"
                    isLoading={deleteMutation.isPending}
                />
            </div>
        </DashboardLayout>
    );
}
