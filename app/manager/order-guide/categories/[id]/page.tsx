"use client";

import React, { useState, use } from "react";
import { DashboardLayout } from "@/components/layout";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { useConfirm } from "@/components/ui/use-confirm";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiPatch, apiDelete, apiUpload } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { toast } from "sonner";
import {
    ArrowLeft,
    Plus,
    Loader2,
    Edit2,
    Trash2,
    Calendar,
    Truck,
    PackageOpen,
    Save,
    X,
    Clock,
    User,
    Check,
    MoveLeft,
    Upload,
    FileSpreadsheet,
    Globe,
    AlertCircle,
    CheckCircle,
    Search,
} from "lucide-react";
import Link from "next/link";
import { OrderGuideItem, OrderSupplier, OrderingMethod } from "@/types/database";
import { useAuth } from "@/hooks/use-auth";
import { AnimatePresence, motion } from "framer-motion";

const DAYS_OF_WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const ORDERING_METHODS: { value: OrderingMethod; label: string }[] = [
    { value: "portal", label: "Supplier Web Portal" },
    { value: "phone", label: "Phone Call" },
    { value: "sms", label: "SMS / Text Message" },
    { value: "email", label: "Email Order" },
    { value: "rep", label: "Sales Representative" },
    { value: "metcash", label: "Metcash Portal" },
];

interface ProductFormModalProps {
    isOpen: boolean;
    onClose: () => void;
    suppliers: OrderSupplier[];
    initialData?: Partial<OrderGuideItem>;
    onSubmit: (data: any) => void;
    isLoading: boolean;
    categoryId: string;
}

function ProductFormModal({
    isOpen,
    onClose,
    suppliers,
    initialData = {},
    onSubmit,
    isLoading,
    categoryId,
}: ProductFormModalProps) {
    const [name, setName] = useState(initialData.product_name || "");
    const [productCode, setProductCode] = useState(initialData.product_code || "");
    const [isPriority, setIsPriority] = useState(initialData.is_priority === true);
    const [minStock, setMinStock] = useState(initialData.min_stock_qty !== undefined ? initialData.min_stock_qty.toString() : "2");
    const [maxStock, setMaxStock] = useState(initialData.max_stock_qty !== undefined ? initialData.max_stock_qty.toString() : "5");
    const [defaultOrder, setDefaultOrder] = useState(initialData.default_order_qty !== null && initialData.default_order_qty !== undefined ? initialData.default_order_qty.toString() : "");
    const [unit, setUnit] = useState(initialData.unit || "box");
    const [supplierId, setSupplierId] = useState(initialData.supplier_id || "");
    const [method, setMethod] = useState<OrderingMethod | "">(initialData.ordering_method || "");
    const [instruction, setInstruction] = useState(initialData.ordering_instruction || "");
    const [comment, setComment] = useState(initialData.comment || "");
    const [isActive, setIsActive] = useState(initialData.is_active !== false);

    const [errors, setErrors] = useState<Record<string, string>>({});

    const handleFormSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const newErrors: Record<string, string> = {};

        if (!name.trim()) {
            newErrors.product_name = "Product name is required";
        }
        if (minStock === "" || isNaN(Number(minStock)) || Number(minStock) < 0) {
            newErrors.min_stock_qty = "Enter valid minimum stock";
        }
        if (maxStock === "" || isNaN(Number(maxStock)) || Number(maxStock) < 0) {
            newErrors.max_stock_qty = "Enter valid maximum stock";
        }
        if (Number(maxStock) < Number(minStock)) {
            newErrors.max_stock_qty = "Max stock must be greater than or equal to Min stock";
        }

        if (Object.keys(newErrors).length > 0) {
            setErrors(newErrors);
            return;
        }

        onSubmit({
            category_id: categoryId,
            product_name: name,
            product_code: productCode.trim() || null,
            is_priority: isPriority,
            min_stock_qty: Number(minStock),
            max_stock_qty: Number(maxStock),
            default_order_qty: defaultOrder !== "" ? Number(defaultOrder) : null,
            unit,
            supplier_id: supplierId || null,
            ordering_method: method || null,
            ordering_instruction: instruction || null,
            comment: comment || null,
            is_active: isActive,
        });
    };

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{initialData.item_id ? "Edit Product" : "Add Product to Guide"}</DialogTitle>
                    <DialogDescription>
                        Set stock replenishment thresholds and instructions for this catalog item.
                    </DialogDescription>
                </DialogHeader>

                <form onSubmit={handleFormSubmit} className="space-y-5 py-2">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {/* Product Name */}
                        <div className="space-y-1.5 md:col-span-2">
                            <Label htmlFor="prod_name" className="text-xs font-semibold">
                                Product Name <span className="text-danger">*</span>
                            </Label>
                            <Input
                                id="prod_name"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Whole Milk 2L, Brown Onions 10kg"
                                disabled={isLoading}
                                className={errors.product_name ? "border-danger" : ""}
                            />
                            {errors.product_name && (
                                <p className="text-[11px] text-danger">{errors.product_name}</p>
                            )}
                        </div>

                        {/* Product Code */}
                        <div className="space-y-1.5 md:col-span-2">
                            <Label htmlFor="prod_code" className="text-xs font-semibold">
                                Product Code (SKU / Barcode)
                            </Label>
                            <Input
                                id="prod_code"
                                value={productCode}
                                onChange={(e) => setProductCode(e.target.value)}
                                placeholder="e.g. SKU-12345, 93100230239"
                                disabled={isLoading}
                            />
                        </div>

                        {/* Priority / Best Seller toggle */}
                        <div className="flex items-center justify-between p-3 rounded-lg border bg-muted/20 md:col-span-2">
                            <div className="space-y-0.5">
                                <Label htmlFor="is_priority" className="text-xs font-semibold cursor-pointer">
                                    Priority / Best Seller Product
                                </Label>
                                <p className="text-[10px] text-muted-foreground">
                                    Flagging this item prioritizes it in lists and checklist views.
                                </p>
                            </div>
                            <Switch
                                id="is_priority"
                                checked={isPriority}
                                onCheckedChange={setIsPriority}
                                disabled={isLoading}
                            />
                        </div>

                        {/* Min Stock */}
                        <div className="space-y-1.5">
                            <Label htmlFor="min_stock" className="text-xs font-semibold">
                                Minimum Stock Limit (Trigger) <span className="text-danger">*</span>
                            </Label>
                            <Input
                                id="min_stock"
                                type="number"
                                min="0"
                                value={minStock}
                                onChange={(e) => setMinStock(e.target.value)}
                                placeholder="e.g. 2"
                                disabled={isLoading}
                                className={errors.min_stock_qty ? "border-danger" : ""}
                            />
                            {errors.min_stock_qty && (
                                <p className="text-[11px] text-danger">{errors.min_stock_qty}</p>
                            )}
                        </div>

                        {/* Max Stock */}
                        <div className="space-y-1.5">
                            <Label htmlFor="max_stock" className="text-xs font-semibold">
                                Target Max Stock Limit <span className="text-danger">*</span>
                            </Label>
                            <Input
                                id="max_stock"
                                type="number"
                                min="0"
                                value={maxStock}
                                onChange={(e) => setMaxStock(e.target.value)}
                                placeholder="e.g. 6"
                                disabled={isLoading}
                                className={errors.max_stock_qty ? "border-danger" : ""}
                            />
                            {errors.max_stock_qty && (
                                <p className="text-[11px] text-danger">{errors.max_stock_qty}</p>
                            )}
                        </div>

                        {/* Unit */}
                        <div className="space-y-1.5">
                            <Label htmlFor="unit" className="text-xs font-semibold">
                                Unit of Measurement
                            </Label>
                            <Input
                                id="unit"
                                value={unit}
                                onChange={(e) => setUnit(e.target.value)}
                                disabled={isLoading}
                                placeholder="e.g. crate (12), crate(9), box, each, kg"
                                className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 disabled:opacity-50"
                            />
                        </div>

                        {/* Default Order Qty */}
                        <div className="space-y-1.5">
                            <Label htmlFor="default_qty" className="text-xs font-semibold">
                                Default Order Qty (Fallback)
                            </Label>
                            <Input
                                id="default_qty"
                                type="number"
                                min="0"
                                value={defaultOrder}
                                onChange={(e) => setDefaultOrder(e.target.value)}
                                placeholder="e.g. 3 (optional)"
                                disabled={isLoading}
                            />
                        </div>

                        {/* Supplier Override */}
                        <div className="space-y-1.5">
                            <Label htmlFor="supplier_override" className="text-xs font-semibold">
                                Supplier Override (Optional)
                            </Label>
                            <select
                                id="supplier_override"
                                value={supplierId}
                                onChange={(e) => setSupplierId(e.target.value)}
                                disabled={isLoading}
                                className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 disabled:opacity-50"
                            >
                                <option value="">-- Use Category Default --</option>
                                {suppliers.map((s) => (
                                    <option key={s.supplier_id} value={s.supplier_id}>
                                        {s.supplier_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Method Override */}
                        <div className="space-y-1.5">
                            <Label htmlFor="method_override" className="text-xs font-semibold">
                                Method Override (Optional)
                            </Label>
                            <select
                                id="method_override"
                                value={method}
                                onChange={(e) => setMethod(e.target.value as OrderingMethod | "")}
                                disabled={isLoading}
                                className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 disabled:opacity-50"
                            >
                                <option value="">-- Use Category Default --</option>
                                {ORDERING_METHODS.map((m) => (
                                    <option key={m.value} value={m.value}>
                                        {m.label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Ordering Instruction override */}
                        <div className="space-y-1.5 md:col-span-2">
                            <Label htmlFor="instruction" className="text-xs font-semibold">
                                Specific Ordering Instructions
                            </Label>
                            <Input
                                id="instruction"
                                value={instruction}
                                onChange={(e) => setInstruction(e.target.value)}
                                placeholder="e.g. Use account #1128A. Call only if portal fails."
                                disabled={isLoading}
                            />
                        </div>

                        {/* Internal Comment */}
                        <div className="space-y-1.5 md:col-span-2">
                            <Label htmlFor="comment" className="text-xs font-semibold">
                                Internal Comment / Warning
                            </Label>
                            <Input
                                id="comment"
                                value={comment}
                                onChange={(e) => setComment(e.target.value)}
                                placeholder="e.g. Check expiry date on milk cartons before ordering."
                                disabled={isLoading}
                            />
                        </div>

                        {/* Active toggle */}
                        <div className="flex items-center justify-between p-3 rounded-lg border bg-muted/20 md:col-span-2">
                            <div className="space-y-0.5">
                                <Label htmlFor="item_active" className="text-xs font-semibold cursor-pointer">
                                    Product Active Status
                                </Label>
                                <p className="text-[10px] text-muted-foreground">
                                    Inactive products will not trigger checklist tasks for new shifts.
                                </p>
                            </div>
                            <Switch
                                id="item_active"
                                checked={isActive}
                                onCheckedChange={setIsActive}
                                disabled={isLoading}
                            />
                        </div>
                    </div>

                    <DialogFooter className="mt-4 border-t pt-4">
                        <Button type="button" variant="outline" onClick={onClose} disabled={isLoading}>
                            Cancel
                        </Button>
                        <Button type="submit" loading={isLoading}>
                            {initialData.item_id ? "Save Product" : "Add Product"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

interface CategoryImportModalProps {
    isOpen: boolean;
    onClose: () => void;
    categoryId: string;
    onSuccess: () => void;
}

function CategoryImportModal({ isOpen, onClose, categoryId, onSuccess }: CategoryImportModalProps) {
    const [file, setFile] = useState<File | null>(null);
    const [sheetUrl, setSheetUrl] = useState("");
    const [isUploading, setIsUploading] = useState(false);
    const [importResult, setImportResult] = useState<any | null>(null);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files.length > 0) {
            setFile(e.target.files[0]);
            setImportResult(null);
        }
    };

    const handleUploadFile = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!file) {
            toast.error("Please select a file first");
            return;
        }

        setIsUploading(true);
        setImportResult(null);

        try {
            const formData = new FormData();
            formData.append("file", file);
            formData.append("target_category_id", categoryId);

            const res = await apiUpload<any>("/order-guide-items/import", formData);
            setImportResult({
                success: true,
                results: res.results,
                summary: res.summary,
            });
            toast.success("Spreadsheet uploaded successfully!");
            onSuccess();
        } catch (err: any) {
            console.error(err);
            setImportResult({ success: false });
            toast.error(err.message || "Failed to parse spreadsheet file");
        } finally {
            setIsUploading(false);
        }
    };

    const handleUploadUrl = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!sheetUrl.trim()) {
            toast.error("Please enter a Google Sheets URL");
            return;
        }

        setIsUploading(true);
        setImportResult(null);

        try {
            const res = await apiPost<any>("/order-guide-items/import", {
                google_sheets_url: sheetUrl,
                target_category_id: categoryId,
            });
            setImportResult({
                success: true,
                results: res.results,
                summary: res.summary,
            });
            toast.success("Google Sheets imported successfully!");
            onSuccess();
        } catch (err: any) {
            console.error(err);
            setImportResult({ success: false });
            toast.error(err.message || "Failed to fetch and parse Google Sheets");
        } finally {
            setIsUploading(false);
        }
    };

    const handleClose = () => {
        setFile(null);
        setSheetUrl("");
        setImportResult(null);
        setIsUploading(false);
        onClose();
    };

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Import Products to Category</DialogTitle>
                    <DialogDescription>
                        Upload an Excel file (.xlsx) or link a public Google Sheet. All imported products will be added directly to this category.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-6 my-2">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {/* Excel File Form */}
                        <div className="p-4 rounded-xl border bg-muted/10 space-y-4">
                            <h4 className="font-bold text-sm flex items-center gap-1.5">
                                <FileSpreadsheet className="h-4.5 w-4.5 text-brand" /> Excel Spreadsheet
                            </h4>
                            <form onSubmit={handleUploadFile} className="space-y-4">
                                <div className="space-y-1.5">
                                    <Label htmlFor="modal_excel_file" className="text-xs font-semibold">Select File</Label>
                                    <Input
                                        id="modal_excel_file"
                                        type="file"
                                        accept=".xlsx"
                                        onChange={handleFileChange}
                                        disabled={isUploading}
                                        className="h-9 cursor-pointer pt-1.5 text-xs bg-background"
                                    />
                                </div>
                                <Button
                                    type="submit"
                                    disabled={!file || isUploading}
                                    loading={isUploading && !!file}
                                    className="w-full text-xs font-semibold"
                                    size="sm"
                                >
                                    <Upload className="mr-1 h-3.5 w-3.5" /> Upload & Import
                                </Button>
                            </form>
                        </div>

                        {/* Google Sheets Form */}
                        <div className="p-4 rounded-xl border bg-muted/10 space-y-4">
                            <h4 className="font-bold text-sm flex items-center gap-1.5">
                                <Globe className="h-4.5 w-4.5 text-indigo-500" /> Google Sheets
                            </h4>
                            <form onSubmit={handleUploadUrl} className="space-y-4">
                                <div className="space-y-1.5">
                                    <Label htmlFor="modal_sheets_url" className="text-xs font-semibold">Google Sheet URL</Label>
                                    <Input
                                        id="modal_sheets_url"
                                        type="url"
                                        value={sheetUrl}
                                        onChange={(e) => setSheetUrl(e.target.value)}
                                        placeholder="https://docs.google.com/spreadsheets/d/..."
                                        disabled={isUploading}
                                        className="h-9 text-xs"
                                    />
                                </div>
                                <Button
                                    type="submit"
                                    disabled={!sheetUrl.trim() || isUploading}
                                    loading={isUploading && !file}
                                    variant="outline"
                                    className="w-full text-xs font-semibold"
                                    size="sm"
                                >
                                    <Globe className="mr-1 h-3.5 w-3.5" /> Link & Import
                                </Button>
                            </form>
                        </div>
                    </div>

                    {isUploading && (
                        <div className="p-6 border border-brand/20 bg-brand/5 rounded-xl flex flex-col items-center justify-center space-y-2">
                            <Loader2 className="h-6 w-6 animate-spin text-brand" />
                            <p className="font-bold text-xs">Processing data...</p>
                        </div>
                    )}

                    {importResult && importResult.success && importResult.summary && (
                        <div className="p-4 border border-green-200 bg-green-50/10 dark:border-green-950/30 rounded-xl space-y-3">
                            <div className="flex items-center gap-2 text-green-700 dark:text-green-400 font-bold text-sm">
                                <CheckCircle className="h-4.5 w-4.5 text-green-500" /> Import Complete!
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-center font-bold text-[11px]">
                                <div className="p-2 border rounded-lg bg-card">
                                    <p className="text-muted-foreground uppercase tracking-wide">Products Upserted</p>
                                    <p className="text-lg text-green-600 font-extrabold">{importResult.summary.itemsCount}</p>
                                </div>
                                <div className="p-2 border rounded-lg bg-card">
                                    <p className="text-muted-foreground uppercase tracking-wide">Failed Rows</p>
                                    <p className={`text-lg font-extrabold ${importResult.summary.errorsCount > 0 ? "text-red-500" : "text-slate-400"}`}>
                                        {importResult.summary.errorsCount}
                                    </p>
                                </div>
                            </div>

                            {importResult.results && Object.keys(importResult.results).length > 0 && (
                                <div className="space-y-1.5 pt-1 border-t">
                                    {Object.entries(importResult.results).map(([catName, details]: [string, any]) => {
                                        const hasErrors = details.errors && details.errors.length > 0;
                                        if (!hasErrors) return null;
                                        return (
                                            <div key={catName} className="text-[11px] bg-red-50/50 dark:bg-red-950/10 border border-red-100 dark:border-red-900/30 p-2 rounded-lg space-y-1 text-red-700 dark:text-red-400">
                                                <div className="font-bold text-red-800 dark:text-red-300 flex items-center gap-1">
                                                    <AlertCircle className="h-3 w-3" /> Errors:
                                                </div>
                                                <ul className="list-disc pl-4 space-y-0.5">
                                                    {details.errors.slice(0, 3).map((err: any, i: number) => (
                                                        <li key={i}>
                                                            Row {err.row}: {err.error}
                                                        </li>
                                                    ))}
                                                    {details.errors.length > 3 && (
                                                        <li className="italic list-none pl-1">
                                                            ...and {details.errors.length - 3} more errors
                                                        </li>
                                                    )}
                                                </ul>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <DialogFooter className="mt-4 border-t pt-4">
                    <Button type="button" variant="outline" onClick={handleClose} disabled={isUploading}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export default function CategoryDetail({ params }: { params: Promise<{ id: string }> }) {
    const queryClient = useQueryClient();
    const { user: authUser } = useAuth();
    const basePath = authUser?.role === "owner" ? "/owner/order-guide" : "/manager/order-guide";
    const isOwner = authUser?.role === "owner";

    /*
      Unlike the category and supplier lists, deleting a PRODUCT was never
      owner-only here -- /api/order-guide-items/[id] takes 'owner', 'manager' --
      so there is no built-in rule to preserve and the flags apply directly.
    */
    const { canWrite, canDelete } = useModulePermissions("order_guide");

    // Unwrapping Next.js params using React.use
    const resolvedParams = use(params);
    const categoryId = resolvedParams.id;

    const [isAddOpen, setIsAddOpen] = useState(false);
    const [isImportOpen, setIsImportOpen] = useState(false);
    const [editingProduct, setEditingProduct] = useState<any | null>(null);
    const [productToDelete, setProductToDelete] = useState<{ id: string; name: string } | null>(null);

    // Track unsaved inline changes to min/max
    const [inlineChanges, setInlineChanges] = useState<Record<string, { min: string; max: string }>>({});

    // Search, Sorting and Multi-Select states
    const [searchQuery, setSearchQuery] = useState("");
    const [sortBy, setSortBy] = useState("default");
    const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
    const [confirm, confirmDialog] = useConfirm();

    // Fetch category with items
    const { data: categoryData, isLoading: catLoading } = useQuery<any>({
        queryKey: ["order-category-detail", categoryId],
        queryFn: () => apiGet(`/order-categories/${categoryId}`),
    });

    // Fetch suppliers for override selection
    const { data: suppliers = [], isLoading: supsLoading } = useQuery<any[]>({
        queryKey: ["order-suppliers"],
        queryFn: () => apiGet("/order-suppliers"),
    });

    const createProductMutation = useMutation({
        mutationFn: (newProduct: any) => apiPost("/order-guide-items", newProduct),
        onSuccess: () => {
            toast.success("Product added successfully!");
            queryClient.invalidateQueries({ queryKey: ["order-category-detail", categoryId] });
            setIsAddOpen(false);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to add product");
        },
    });

    const updateProductMutation = useMutation({
        mutationFn: ({ id, updates }: { id: string; updates: any }) =>
            apiPatch(`/order-guide-items/${id}`, updates),
        onSuccess: () => {
            toast.success("Product updated successfully!");
            queryClient.invalidateQueries({ queryKey: ["order-category-detail", categoryId] });
            setEditingProduct(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update product");
        },
    });

    const deleteProductMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/order-guide-items/${id}`),
        onSuccess: () => {
            toast.success("Product deleted successfully");
            queryClient.invalidateQueries({ queryKey: ["order-category-detail", categoryId] });
            setProductToDelete(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete product");
        },
    });

    const batchUpdateMutation = useMutation({
        mutationFn: (items: Array<{ item_id: string; updates: any }>) =>
            apiPatch("/order-guide-items", { items }),
        onSuccess: () => {
            toast.success("Products updated successfully!");
            queryClient.invalidateQueries({ queryKey: ["order-category-detail", categoryId] });
            setInlineChanges({});
            setSelectedItemIds(new Set());
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update products");
        },
    });

    const bulkDeleteMutation = useMutation({
        mutationFn: async (ids: string[]) => {
            for (const id of ids) {
                await apiDelete(`/order-guide-items/${id}`);
            }
        },
        onSuccess: () => {
            toast.success("Selected products deleted successfully");
            queryClient.invalidateQueries({ queryKey: ["order-category-detail", categoryId] });
            setSelectedItemIds(new Set());
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete selected products");
        },
    });

    const handleCreateProduct = (formData: any) => {
        createProductMutation.mutate(formData);
    };

    const handleUpdateProduct = (formData: any) => {
        if (!editingProduct) return;
        updateProductMutation.mutate({ id: editingProduct.item_id, updates: formData });
    };

    const handleInlineChange = (itemId: string, field: "min" | "max", val: string) => {
        const item = categoryData?.items?.find((i: any) => i.item_id === itemId);
        if (!item) return;

        setInlineChanges((prev) => {
            const current = prev[itemId] || {
                min: item.min_stock_qty.toString(),
                max: item.max_stock_qty.toString(),
            };
            return {
                ...prev,
                [itemId]: {
                    ...current,
                    [field]: val,
                },
            };
        });
    };

    const handleInlineSave = (itemId: string) => {
        const changes = inlineChanges[itemId];
        if (!changes) return;

        const minNum = Number(changes.min);
        const maxNum = Number(changes.max);

        if (isNaN(minNum) || minNum < 0 || isNaN(maxNum) || maxNum < 0) {
            toast.error("Please enter positive numbers for stock limits.");
            return;
        }

        if (maxNum < minNum) {
            toast.error("Maximum target cannot be less than minimum trigger stock.");
            return;
        }

        updateProductMutation.mutate({
            id: itemId,
            updates: {
                min_stock_qty: minNum,
                max_stock_qty: maxNum,
            },
        });

        // Clear inline changes state for this item
        setInlineChanges((prev) => {
            const copy = { ...prev };
            delete copy[itemId];
            return copy;
        });
    };

    const handleToggleActive = (itemId: string, currentStatus: boolean) => {
        updateProductMutation.mutate({
            id: itemId,
            updates: { is_active: !currentStatus },
        });
    };

    const handleDeleteProduct = (id: string, name: string) => {
        if (!canDelete) {
            toast.error("Your role can add and edit products, but not delete them.");
            return;
        }
        setProductToDelete({ id, name });
    };

    const isLoading = catLoading || supsLoading;

    const category = categoryData;
    const itemsList: OrderGuideItem[] = categoryData?.items || [];

    const filteredAndSortedItems = React.useMemo(() => {
        let list = [...itemsList];

        // 1. Search filter
        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase().trim();
            list = list.filter((item) => {
                const name = (item.product_name || "").toLowerCase();
                const code = (item.product_code || "").toLowerCase();
                
                // Get supplier name for this item
                let supplierName = "";
                if (item.supplier_id) {
                    const sup = suppliers.find((s) => s.supplier_id === item.supplier_id);
                    supplierName = sup ? sup.supplier_name : "";
                } else if (category?.supplier) {
                    supplierName = category.supplier.supplier_name || "";
                }
                const supplier = supplierName.toLowerCase();
                
                return name.includes(query) || code.includes(query) || supplier.includes(query);
            });
        }

        // 2. Sorting
        if (sortBy === "name_asc") {
            list.sort((a, b) => (a.product_name || "").localeCompare(b.product_name || ""));
        } else if (sortBy === "name_desc") {
            list.sort((a, b) => (b.product_name || "").localeCompare(a.product_name || ""));
        } else {
            // Default sort order
            list.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        }

        return list;
    }, [itemsList, searchQuery, sortBy, category, suppliers]);

    const getSupplierName = (id: string | null) => {
        if (!id) return "Category Default";
        return suppliers.find((s) => s.supplier_id === id)?.supplier_name || "Unknown";
    };

    return (
        <DashboardLayout
            role={authUser?.role === "owner" ? "owner" : "manager"}
            pageTitle={
                <span className="flex items-center gap-3">
                    <Link
                        href={`${basePath}/categories`}
                        className="inline-flex items-center text-[hsl(var(--muted-foreground))] p-1.5 -ml-1.5 transition-transform duration-200 ease-in-out hover:-translate-x-1"
                    >
                        <MoveLeft size={20} strokeWidth={2.5} />
                    </Link>
                    <span>{category ? `Order Guide: ${category.category_name}` : "Loading Category..."}</span>
                </span>
            }
            pageDescription="Manage products, set stock check limits (Min/Max thresholds), and configure supplier ordering pathways."
        >
            <div className="space-y-6">

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : !category ? (
                    <Card className="text-center py-12">
                        <CardContent>
                            <p className="text-muted-foreground font-semibold">Category not found.</p>
                        </CardContent>
                    </Card>
                ) : (
                    <>
                        {/* Category Profile Header */}
                        <Card className="bg-[hsl(var(--card))] border">
                            <CardHeader className="pb-4">
                                <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
                                    <div className="space-y-1">
                                        <div className="flex items-center gap-2">
                                            <span className="text-xs bg-brand/10 text-brand px-2 py-0.5 rounded font-extrabold uppercase">
                                                Active Guide
                                            </span>
                                            <h3 className="font-extrabold text-xl text-foreground">
                                                {category.category_name} Configuration
                                            </h3>
                                        </div>
                                        <p className="text-sm text-muted-foreground">
                                            Setup limits. Order checklist tasks are auto-generated according to product schedules.
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        {canWrite && (
                                            <>
                                                <Button
                                                    variant="outline"
                                                    onClick={() => setIsImportOpen(true)}
                                                    className="font-semibold"
                                                >
                                                    <Upload className="mr-1.5 h-4.5 w-4.5" /> Import Products
                                                </Button>
                                                <Button onClick={() => setIsAddOpen(true)} className="font-semibold">
                                                    <Plus className="mr-1.5 h-4.5 w-4.5" /> Add Product
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="border-t pt-4 bg-muted/10 grid grid-cols-1 sm:grid-cols-3 gap-6 text-xs font-semibold">
                                <div className="flex items-center gap-2.5">
                                    <div className="p-2 rounded-lg bg-indigo-50 text-indigo-500 dark:bg-indigo-950/20">
                                        <Truck className="h-4 w-4" />
                                    </div>
                                    <div>
                                        <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Default Supplier</p>
                                        <div className="flex flex-col">
                                            <p className="text-foreground text-sm font-bold">
                                                {category.supplier?.supplier_name || "None (Ad-Hoc)"}
                                            </p>
                                            {category.supplier?.portal_url && (
                                                <a
                                                    href={category.supplier.portal_url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-brand hover:underline text-[10px] font-bold flex items-center gap-0.5 mt-0.5"
                                                >
                                                    Open Supplier Portal &rarr;
                                                </a>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2.5">
                                    <div className="p-2 rounded-lg bg-amber-50 text-amber-500 dark:bg-amber-950/20">
                                        <Clock className="h-4 w-4" />
                                    </div>
                                    <div>
                                        <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Ordering Cutoff</p>
                                        <p className="text-foreground text-sm font-bold">
                                            {category.cutoff_time ? category.cutoff_time.substring(0, 5) : "N/A"}
                                        </p>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2.5">
                                    <div className="p-2 rounded-lg bg-blue-50 text-blue-500 dark:bg-blue-950/20">
                                        <User className="h-4 w-4" />
                                    </div>
                                    <div>
                                        <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Responsible role</p>
                                        <p className="text-foreground text-sm font-bold capitalize">
                                            {category.responsible_role}s Only
                                        </p>
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Search and Sort controls */}
                        <div className="flex flex-col sm:flex-row gap-3 items-center justify-between pb-1">
                            <div className="relative w-full sm:max-w-xs">
                                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                                <Input
                                    placeholder="Search by name, code or supplier..."
                                    value={searchQuery}
                                    onChange={(e) => {
                                        setSearchQuery(e.target.value);
                                        setSelectedItemIds(new Set()); // Reset selections on search
                                    }}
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
                            <div className="flex items-center gap-2 w-full sm:w-auto shrink-0 justify-end">
                                <span className="text-xs font-semibold text-muted-foreground">Sort By:</span>
                                <select
                                    value={sortBy}
                                    onChange={(e) => {
                                        setSortBy(e.target.value);
                                        setSelectedItemIds(new Set()); // Reset selections on sort
                                    }}
                                    className="flex h-9 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-1 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 cursor-pointer"
                                >
                                    <option value="default">Default Order</option>
                                    <option value="name_asc">Alphabetical (A - Z)</option>
                                    <option value="name_desc">Alphabetical (Z - A)</option>
                                </select>
                            </div>
                        </div>

                        {/* Unsaved Changes notification */}
                        {Object.keys(inlineChanges).length > 0 && (
                            <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-center justify-between gap-3 text-xs font-semibold w-full"
                            >
                                <span className="text-amber-800 dark:text-amber-400">
                                    ⚠️ You have unsaved stock limits on {Object.keys(inlineChanges).length} product(s).
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <Button
                                        size="sm"
                                        onClick={() => {
                                            const itemsToSave = Object.entries(inlineChanges).map(([id, changes]) => ({
                                                item_id: id,
                                                updates: {
                                                    min_stock_qty: Number(changes.min),
                                                    max_stock_qty: Number(changes.max)
                                                }
                                            }));
                                            batchUpdateMutation.mutate(itemsToSave);
                                        }}
                                        loading={batchUpdateMutation.isPending}
                                        className="bg-amber-600 hover:bg-amber-700 text-white font-bold h-7 text-[11px]"
                                    >
                                        Save All
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="text-muted-foreground hover:bg-muted/10 font-bold h-7 text-[11px]"
                                        onClick={async () => {
                                            const count = Object.keys(inlineChanges).length;
                                            if (!(await confirm({
                                                title: count === 1 ? "Discard unsaved stock limits?" : `Discard unsaved stock limits on ${count} products?`,
                                                description: "The min and max you typed are thrown away and the saved limits stay. This cannot be undone.",
                                                confirmLabel: "Discard changes",
                                                variant: "warning",
                                            }))) return;
                                            setInlineChanges({});
                                        }}
                                    >
                                        Discard
                                    </Button>
                                </div>
                            </motion.div>
                        )}

                        {/* Bulk actions bar */}
                        <AnimatePresence>
                            {selectedItemIds.size > 0 && (
                                <motion.div
                                    initial={{ opacity: 0, y: 15 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: 15 }}
                                    className="p-3 bg-brand/5 dark:bg-brand/10 border border-brand/20 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs font-semibold shadow-sm"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="bg-brand/10 text-brand px-2 py-0.5 rounded-full font-extrabold">
                                            {selectedItemIds.size} Selected
                                        </span>
                                        <span className="text-muted-foreground">
                                            Choose bulk action:
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        {Object.keys(inlineChanges).some(id => selectedItemIds.has(id)) && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="bg-green-50 dark:bg-green-950/20 text-green-600 dark:text-green-400 border-green-200 dark:border-green-900/30 hover:bg-green-100 hover:text-green-700 font-bold h-8 text-[11px]"
                                                onClick={() => {
                                                    const itemsToSave = Array.from(selectedItemIds)
                                                        .filter(id => inlineChanges[id])
                                                        .map(id => ({
                                                            item_id: id,
                                                            updates: {
                                                                min_stock_qty: Number(inlineChanges[id].min),
                                                                max_stock_qty: Number(inlineChanges[id].max)
                                                            }
                                                        }));
                                                    if (itemsToSave.length > 0) {
                                                        batchUpdateMutation.mutate(itemsToSave);
                                                    }
                                                }}
                                                loading={batchUpdateMutation.isPending}
                                            >
                                                <Save className="mr-1 h-3.5 w-3.5" /> Save Edits
                                            </Button>
                                        )}
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="font-bold border-indigo-200 dark:border-indigo-900/30 h-8 text-[11px]"
                                            onClick={() => {
                                                const itemsToUpdate = Array.from(selectedItemIds).map(id => ({
                                                    item_id: id,
                                                    updates: { is_active: true }
                                                }));
                                                batchUpdateMutation.mutate(itemsToUpdate);
                                            }}
                                            loading={batchUpdateMutation.isPending}
                                        >
                                            Activate
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="font-bold h-8 text-[11px]"
                                            onClick={async () => {
                                                const count = selectedItemIds.size;
                                                if (!(await confirm({
                                                    title: count === 1 ? "Deactivate 1 product?" : `Deactivate ${count} products?`,
                                                    description: count === 1
                                                        ? "It stops being used for ordering until you activate it again."
                                                        : "They stop being used for ordering until you activate them again.",
                                                    confirmLabel: count === 1 ? "Deactivate product" : "Deactivate products",
                                                    variant: "warning",
                                                }))) return;
                                                const itemsToUpdate = Array.from(selectedItemIds).map(id => ({
                                                    item_id: id,
                                                    updates: { is_active: false }
                                                }));
                                                batchUpdateMutation.mutate(itemsToUpdate);
                                            }}
                                            loading={batchUpdateMutation.isPending}
                                        >
                                            Deactivate
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="text-red-500 dark:text-red-400 border-red-200 dark:border-red-900/30 hover:bg-red-50 hover:text-red-600 font-bold h-8 text-[11px]"
                                            onClick={async () => {
                                                const count = selectedItemIds.size;
                                                if (!(await confirm({
                                                    title: count === 1 ? "Delete 1 product?" : `Delete ${count} products?`,
                                                    description: "Past orders are kept, but future shifts won't create order tasks for them. This cannot be undone.",
                                                    confirmLabel: count === 1 ? "Delete product" : "Delete products",
                                                    variant: "danger",
                                                }))) return;
                                                bulkDeleteMutation.mutate(Array.from(selectedItemIds));
                                            }}
                                            loading={bulkDeleteMutation.isPending}
                                        >
                                            <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                                        </Button>
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                            onClick={() => setSelectedItemIds(new Set())}
                                        >
                                            <X className="h-4 w-4" />
                                        </Button>
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>

                        {/* Product list table */}
                        <Card>
                            <CardContent className="p-0">
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse">
                                        <thead>
                                            <tr className="border-b bg-muted/40 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                                <th className="p-4 pl-6 w-12 text-center">
                                                    <input
                                                        type="checkbox"
                                                        checked={filteredAndSortedItems.length > 0 && filteredAndSortedItems.every(item => selectedItemIds.has(item.item_id))}
                                                        onChange={(e) => {
                                                            if (e.target.checked) {
                                                                setSelectedItemIds(new Set(filteredAndSortedItems.map(item => item.item_id)));
                                                            } else {
                                                                setSelectedItemIds(new Set());
                                                            }
                                                        }}
                                                        className="rounded border-gray-300 text-brand focus:ring-brand cursor-pointer h-4 w-4"
                                                    />
                                                </th>
                                                <th className="p-4">Product Details</th>
                                                <th className="p-4 w-28 text-center">Min Stock</th>
                                                <th className="p-4 w-28 text-center">Max Stock</th>
                                                <th className="p-4">Supplier Override</th>
                                                <th className="p-4 text-center w-24">Active</th>
                                                <th className="p-4 text-right pr-6 w-32">Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y text-sm">
                                            {filteredAndSortedItems.length === 0 ? (
                                                <tr>
                                                    <td colSpan={7} className="text-center p-8 text-muted-foreground">
                                                        <PackageOpen className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
                                                        {searchQuery ? "No products match your search query." : "No products in this category. Click Add Product to get started."}
                                                    </td>
                                                </tr>
                                            ) : (
                                                filteredAndSortedItems.map((item) => {
                                                    const changes = inlineChanges[item.item_id];
                                                    const minVal = changes ? changes.min : item.min_stock_qty.toString();
                                                    const maxVal = changes ? changes.max : item.max_stock_qty.toString();
                                                    const isModified = !!changes;

                                                    return (
                                                        <tr
                                                            key={item.item_id}
                                                            className={`hover:bg-muted/10 transition-colors ${item.is_active ? "text-foreground" : "text-muted-foreground bg-muted/5 opacity-70"
                                                                }`}
                                                        >
                                                            {/* Checkbox */}
                                                            <td className="p-4 pl-6 text-center w-12">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={selectedItemIds.has(item.item_id)}
                                                                    onChange={(e) => {
                                                                        setSelectedItemIds((prev) => {
                                                                            const next = new Set(prev);
                                                                            if (e.target.checked) {
                                                                                next.add(item.item_id);
                                                                            } else {
                                                                                next.delete(item.item_id);
                                                                            }
                                                                            return next;
                                                                        });
                                                                    }}
                                                                    className="rounded border-gray-300 text-brand focus:ring-brand cursor-pointer h-4 w-4"
                                                                />
                                                            </td>

                                                            {/* Product Info */}
                                                            <td className="p-4">
                                                                <div className="flex items-center gap-1.5">
                                                                    <span className="font-bold">{item.product_name}</span>
                                                                    {item.is_priority && (
                                                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-800 uppercase tracking-wide">
                                                                            ★ Best Seller
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="text-xs font-medium text-muted-foreground mt-0.5">
                                                                    Code: <span className="font-semibold">{item.product_code || "N/A"}</span> | Unit: {item.unit} | Method: {item.ordering_method || "Default"}
                                                                </div>
                                                            </td>

                                                            {/* Min Stock Inline */}
                                                            <td className="p-3 text-center">
                                                                <Input
                                                                    type="number"
                                                                    value={minVal}
                                                                    onChange={(e) => handleInlineChange(item.item_id, "min", e.target.value)}
                                                                    className="h-8 w-20 text-center mx-auto"
                                                                />
                                                            </td>

                                                            {/* Max Stock Inline */}
                                                            <td className="p-3 text-center">
                                                                <Input
                                                                    type="number"
                                                                    value={maxVal}
                                                                    onChange={(e) => handleInlineChange(item.item_id, "max", e.target.value)}
                                                                    className="h-8 w-20 text-center mx-auto"
                                                                />
                                                            </td>

                                                            {/* Supplier Override */}
                                                            <td className="p-4 font-semibold text-xs">
                                                                {getSupplierName(item.supplier_id)}
                                                            </td>

                                                            {/* Active Status */}
                                                            <td className="p-4 text-center">
                                                                <Switch
                                                                    checked={item.is_active}
                                                                    onCheckedChange={() => handleToggleActive(item.item_id, item.is_active)}
                                                                    className="mx-auto"
                                                                />
                                                            </td>

                                                            {/* Actions */}
                                                            <td className="p-4 text-right pr-6">
                                                                <div className="flex items-center justify-end gap-1.5">
                                                                    {isModified ? (
                                                                        <>
                                                                            <Button
                                                                                size="icon"
                                                                                variant="ghost"
                                                                                onClick={() => handleInlineSave(item.item_id)}
                                                                                className="h-8 w-8 text-green-600 hover:bg-green-50"
                                                                                title="Save Limits"
                                                                            >
                                                                                <Check className="h-4 w-4" />
                                                                            </Button>
                                                                            <Button
                                                                                size="icon"
                                                                                variant="ghost"
                                                                                onClick={async () => {
                                                                                    // Typing a limit and then typing it back still leaves
                                                                                    // an entry; only ask when the row really differs.
                                                                                    const rowChanged = !!changes && (
                                                                                        changes.min !== item.min_stock_qty.toString() ||
                                                                                        changes.max !== item.max_stock_qty.toString());
                                                                                    if (rowChanged && !(await confirm({
                                                                                        title: `Discard changes to ${item.product_name}?`,
                                                                                        description: "The min and max you typed are thrown away and the saved limits stay.",
                                                                                        confirmLabel: "Discard changes",
                                                                                        variant: "warning",
                                                                                    }))) return;
                                                                                    setInlineChanges((prev) => {
                                                                                        const copy = { ...prev };
                                                                                        delete copy[item.item_id];
                                                                                        return copy;
                                                                                    });
                                                                                }}
                                                                                className="h-8 w-8 text-red-500 hover:bg-red-50"
                                                                                title="Cancel Changes"
                                                                            >
                                                                                <X className="h-4 w-4" />
                                                                            </Button>
                                                                        </>
                                                                    ) : (
                                                                        <>
                                                                            {canWrite && (
                                                                                <Button
                                                                                    size="icon"
                                                                                    variant="ghost"
                                                                                    onClick={() => setEditingProduct(item)}
                                                                                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                                                                    title="Edit Product Settings"
                                                                                >
                                                                                    <Edit2 className="h-3.5 w-3.5" />
                                                                                </Button>
                                                                            )}
                                                                            {canDelete && (
                                                                                <Button
                                                                                    size="icon"
                                                                                    variant="ghost"
                                                                                    onClick={() => handleDeleteProduct(item.item_id, item.product_name)}
                                                                                    className="h-8 w-8 text-muted-foreground hover:text-red-600 hover:bg-red-50"
                                                                                    title="Delete Product"
                                                                                >
                                                                                    <Trash2 className="h-3.5 w-3.5" />
                                                                                </Button>
                                                                            )}
                                                                        </>
                                                                    )}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    );
                                                })
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </CardContent>
                        </Card>
                    </>
                )}

                {/* Add product modal */}
                <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
                    <ProductFormModal
                        isOpen={isAddOpen}
                        onClose={() => setIsAddOpen(false)}
                        suppliers={suppliers}
                        categoryId={categoryId}
                        onSubmit={handleCreateProduct}
                        isLoading={createProductMutation.isPending}
                    />
                </Dialog>

                {/* Import products modal */}
                <CategoryImportModal
                    isOpen={isImportOpen}
                    onClose={() => setIsImportOpen(false)}
                    categoryId={categoryId}
                    onSuccess={() => {
                        queryClient.invalidateQueries({ queryKey: ["order-category-detail", categoryId] });
                    }}
                />

                {/* Edit product modal */}
                {editingProduct && (
                    <ProductFormModal
                        isOpen={!!editingProduct}
                        onClose={() => setEditingProduct(null)}
                        suppliers={suppliers}
                        categoryId={categoryId}
                        initialData={editingProduct}
                        onSubmit={handleUpdateProduct}
                        isLoading={updateProductMutation.isPending}
                    />
                )}

                {/* Delete Confirmation Modal */}
                <ConfirmationModal
                    isOpen={!!productToDelete}
                    onClose={() => setProductToDelete(null)}
                    onConfirm={() => {
                        if (productToDelete) {
                            deleteProductMutation.mutate(productToDelete.id);
                        }
                    }}
                    title="Delete Product?"
                    description={`Are you sure you want to delete the product "${productToDelete?.name}"? Historical orders remain intact but future shifts won't generate tasks for this item.`}
                    confirmLabel="Delete"
                    cancelLabel="Cancel"
                    variant="danger"
                    isLoading={deleteProductMutation.isPending}
                />
                {confirmDialog}
            </div>
        </DashboardLayout>
    );
}
