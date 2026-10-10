"use client";

import React, { useState } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiUpload, apiPost, apiGet } from "@/lib/api-client";
import { toast } from "sonner";
import {
    Upload,
    Globe,
    FileSpreadsheet,
    AlertCircle,
    CheckCircle,
    Loader2,
    Info,
    ArrowRight,
    HelpCircle,
    MoveLeft,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { hasAccess } from "@/lib/permissions/modules";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@/components/ui/dialog";

interface ImportResult {
    success: boolean;
    results?: Record<string, { successCount: number; errors: any[] }>;
    summary?: { categoriesCount: number; itemsCount: number; errorsCount: number };
}

export default function SpreadsheetImport() {
    const { user } = useAuth();
    const router = useRouter();
    const queryClient = useQueryClient();
    // Importing writes categories and items: the owner, or anyone whose roles
    // grant Order Management at Add & edit or above.
    const canImport = user?.role === "owner" || hasAccess(user?.permissions, "order_guide", "write");
    const basePath = user?.role === "owner" ? "/owner/order-guide" : "/manager/order-guide";

    // All state hooks must come before any early returns
    const [file, setFile] = useState<File | null>(null);
    const [sheetUrl, setSheetUrl] = useState("");
    const [isUploading, setIsUploading] = useState(false);
    const [importResult, setImportResult] = useState<ImportResult | null>(null);
    const [strategy, setStrategy] = useState<'merge' | 'create_new'>('merge');
    const [previewSheets, setPreviewSheets] = useState<Array<{ name: string; originalSheetName: string; rowCount: number }>>([]);
    const [categoryMapping, setCategoryMapping] = useState<Record<string, string>>({});
    const [categoryCustomNames, setCategoryCustomNames] = useState<Record<string, string>>({});
    const [isMappingDialogOpen, setIsMappingDialogOpen] = useState(false);
    const [isSuccessDialogOpen, setIsSuccessDialogOpen] = useState(false);

    const { data: orderCategories = [] } = useQuery<any[]>({
        queryKey: ["order-categories-active"],
        queryFn: () => apiGet("/order-categories?is_active=true"),
        enabled: canImport,
    });

    // Redirect anyone who cannot import AFTER all hooks — back to the guide
    // when they can at least view it.
    const canViewGuide = user?.role === "owner" || hasAccess(user?.permissions, "order_guide", "read");
    React.useEffect(() => {
        if (user && !canImport) {
            router.replace(canViewGuide ? basePath : "/manager/orders");
        }
    }, [user, canImport, canViewGuide, basePath, router]);

    // Guard: spinner shown while redirecting
    if (!user || !canImport) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-slate-50">
                <Loader2 className="h-8 w-8 animate-spin text-brand" />
            </div>
        );
    }

    const downloadTemplate = () => {
        const headers = [
            "product_name", "min_stock_qty", "max_stock_qty", "unit",
            "default_order_qty", "supplier_name", "order_days",
            "ordering_method", "ordering_instruction", "comment", "is_active"
        ];
        const exampleRow = [
            "Milk 2L", "2", "10", "crate (9)", "5", "Dairy Supplier",
            "Mon,Wed,Fri", "portal", "Order before 3 PM", "Store in fridge", "true"
        ];
        const csvContent = headers.join(",") + "\n" + exampleRow.join(",");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", "order_guide_import_template.csv");
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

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
            formData.append("existing_category_strategy", strategy);
            formData.append("preview", "true");

            const res = await apiUpload<any>("/order-guide-items/import", formData);
            if (res.preview) {
                setPreviewSheets(res.sheets || []);
                const initialMapping: Record<string, string> = {};
                const initialCustomNames: Record<string, string> = {};
                (res.sheets || []).forEach((sheet: any) => {
                    const matchedCat = orderCategories.find(
                        (c: any) => c.category_name.toLowerCase().trim() === sheet.name.toLowerCase().trim()
                    );
                    const key = sheet.originalSheetName || sheet.name;
                    initialMapping[key] = matchedCat ? matchedCat.category_id : "new";
                    initialCustomNames[key] = sheet.name; // pre-fill with detected name
                });
                setCategoryMapping(initialMapping);
                setCategoryCustomNames(initialCustomNames);
                setIsMappingDialogOpen(true);
            }
        } catch (err: any) {
            console.error(err);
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
                existing_category_strategy: strategy,
                preview: true,
            });
            if (res.preview) {
                setPreviewSheets(res.sheets || []);
                const initialMapping: Record<string, string> = {};
                const initialCustomNames: Record<string, string> = {};
                (res.sheets || []).forEach((sheet: any) => {
                    const matchedCat = orderCategories.find(
                        (c: any) => c.category_name.toLowerCase().trim() === sheet.name.toLowerCase().trim()
                    );
                    const key = sheet.originalSheetName || sheet.name;
                    initialMapping[key] = matchedCat ? matchedCat.category_id : "new";
                    initialCustomNames[key] = sheet.name;
                });
                setCategoryMapping(initialMapping);
                setCategoryCustomNames(initialCustomNames);
                setIsMappingDialogOpen(true);
            }
        } catch (err: any) {
            console.error(err);
            toast.error(err.message || "Failed to fetch and parse Google Sheets");
        } finally {
            setIsUploading(false);
        }
    };

    const handleConfirmImport = async () => {
        setIsUploading(true);
        setIsMappingDialogOpen(false);

        try {
            let res;
            if (file) {
                const formData = new FormData();
                formData.append("file", file);
                formData.append("existing_category_strategy", strategy);
                formData.append("preview", "false");
                formData.append("category_mapping", JSON.stringify(categoryMapping));
                formData.append("category_custom_names", JSON.stringify(categoryCustomNames));
                res = await apiUpload<any>("/order-guide-items/import", formData);
            } else {
                res = await apiPost<any>("/order-guide-items/import", {
                    google_sheets_url: sheetUrl,
                    existing_category_strategy: strategy,
                    preview: false,
                    category_mapping: categoryMapping,
                    category_custom_names: categoryCustomNames,
                });
            }

            setImportResult({
                success: true,
                results: res.results,
                summary: res.summary,
            });

            // Invalidate caches to make imports realtime
            queryClient.invalidateQueries({ queryKey: ["order-categories"] });
            queryClient.invalidateQueries({ queryKey: ["order-suppliers"] });
            queryClient.invalidateQueries({ queryKey: ["order-category-detail"] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders"] });

            setIsSuccessDialogOpen(true);
            toast.success("Spreadsheet imported successfully!");
        } catch (err: any) {
            console.error(err);
            toast.error(err.message || "Failed to complete spreadsheet import");
        } finally {
            setIsUploading(false);
        }
    };

    return (
        <DashboardLayout
            role={user?.role === "owner" ? "owner" : "manager"}
            pageTitle={
                <span className="flex items-center gap-3">
                    <Link
                        href={basePath}
                        className="inline-flex items-center text-[hsl(var(--muted-foreground))] p-1.5 -ml-1.5 transition-all duration-200 hover:-translate-x-1"
                    >
                        <MoveLeft size={20} strokeWidth={2.5} />
                    </Link>
                    <span className="font-black text-2xl tracking-tight">Bulk Import</span>
                </span>
            }
            pageDescription="Upload an Excel workbook or link a public Google Sheet. Each tab becomes a category, and rows become products."
        >
            <div className="space-y-8 max-w-4xl animate-in fade-in duration-500">
                {/* Requirements Help card */}
                <Card className="border border-[hsl(var(--border))] bg-linear-to-br from-indigo-50/20 to-indigo-100/5 dark:from-indigo-950/10 dark:to-indigo-900/5 rounded-3xl shadow-sm hover:shadow-md transition-all duration-300">
                    <CardHeader className="pb-3 flex flex-row items-center gap-4 p-6">
                        <div className="p-3 rounded-2xl bg-indigo-500 text-white shrink-0 shadow-lg shadow-indigo-500/10">
                            <Info className="h-6 w-6" />
                        </div>
                        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 w-full">
                            <div className="space-y-1">
                                <CardTitle className="text-lg font-black tracking-tight">Spreadsheet Columns Guideline</CardTitle>
                                <CardDescription className="text-xs font-semibold text-muted-foreground">
                                    For successful parsing, verify your spreadsheet contains these exact columns:
                                </CardDescription>
                            </div>
                            <Button
                                onClick={downloadTemplate}
                                variant="outline"
                                size="sm"
                                className="rounded-xl border-[hsl(var(--brand))] text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/5 text-xs font-bold shrink-0 self-end sm:self-auto"
                            >
                                <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" /> Download Template
                            </Button>
                        </div>
                    </CardHeader>
                    <CardContent className="text-xs font-bold text-muted-foreground/80 space-y-2 pl-6 pr-6 pb-6 sm:pl-20">
                        <ul className="list-disc space-y-2 leading-relaxed">
                            <li><strong className="text-foreground">Product Name</strong> (required) — Unique name of the item.</li>
                            <li><strong className="text-foreground">Min Stock Qty</strong> (required) — Inventory trigger threshold.</li>
                            <li><strong className="text-foreground">Max Stock Qty</strong> (required) — Target shelf inventory capacity.</li>
                            <li><strong className="text-foreground">Unit</strong> (optional) — E.g. each, box, carton (defaults to box).</li>
                            <li><strong className="text-foreground">Supplier Name</strong> (optional) — Existing supplier name in directory (auto-resolves).</li>
                            <li><strong className="text-foreground">Ordering Method</strong> (optional) — E.g. portal, phone, sms, email, rep, metcash.</li>
                            <li><strong className="text-foreground">Default Order Qty</strong> (optional) — Fallback replenishment order size.</li>
                            <li><strong className="text-foreground">Ordering Instruction</strong> (optional) — Special comments for staff.</li>
                        </ul>
                    </CardContent>
                </Card>



                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* File Upload Option */}
                    <Card className="border border-[hsl(var(--border))] rounded-3xl shadow-sm hover:shadow-md transition-all duration-300 bg-card overflow-hidden">
                        <CardHeader className="p-6">
                            <CardTitle className="flex items-center gap-2 text-base font-black tracking-tight">
                                <FileSpreadsheet className="h-5 w-5 text-[hsl(var(--brand))]" /> Excel Spreadsheet
                            </CardTitle>
                            <CardDescription className="text-xs text-muted-foreground">Upload a local Excel file (.xlsx) from your device.</CardDescription>
                        </CardHeader>
                        <CardContent className="p-6 pt-0">
                            <form onSubmit={handleUploadFile} className="space-y-4">
                                <div className="space-y-2">
                                    <Label htmlFor="excel_file" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Select Spreadsheet file</Label>
                                    <Input
                                        id="excel_file"
                                        type="file"
                                        accept=".xlsx"
                                        onChange={handleFileChange}
                                        disabled={isUploading}
                                        className="h-12 cursor-pointer pt-3 rounded-2xl border-[hsl(var(--border))] bg-muted/20 focus:ring-2 focus:ring-[hsl(var(--brand))]/10 focus:border-[hsl(var(--brand))]"
                                    />
                                </div>
                                <Button
                                    type="submit"
                                    disabled={!file || isUploading}
                                    className="w-full h-12 rounded-2xl font-bold bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand))]/95 shadow-lg shadow-[hsl(var(--brand))]/10"
                                >
                                    <Upload className="mr-1.5 h-4 w-4" /> Upload & Import
                                </Button>
                            </form>
                        </CardContent>
                    </Card>

                    {/* Google Sheets Link Option */}
                    <Card className="border border-[hsl(var(--border))] rounded-3xl shadow-sm hover:shadow-md transition-all duration-300 bg-card overflow-hidden">
                        <CardHeader className="p-6">
                            <CardTitle className="flex items-center gap-2 text-base font-black tracking-tight">
                                <Globe className="h-5 w-5 text-indigo-500" /> Google Sheets
                            </CardTitle>
                            <CardDescription className="text-xs text-muted-foreground">Link a public Google Sheet (Make sure Anyone with Link can View).</CardDescription>
                        </CardHeader>
                        <CardContent className="p-6 pt-0">
                            <form onSubmit={handleUploadUrl} className="space-y-4">
                                <div className="space-y-2">
                                    <Label htmlFor="sheets_url" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Google Sheet Share Link</Label>
                                    <Input
                                        id="sheets_url"
                                        type="url"
                                        value={sheetUrl}
                                        onChange={(e) => setSheetUrl(e.target.value)}
                                        placeholder="https://docs.google.com/spreadsheets/d/..."
                                        disabled={isUploading}
                                        className="h-12 rounded-2xl border-[hsl(var(--border))] bg-muted/20 focus:ring-2 focus:ring-[hsl(var(--brand))]/10 focus:border-[hsl(var(--brand))]"
                                    />
                                </div>
                                <Button
                                    type="submit"
                                    disabled={!sheetUrl.trim() || isUploading}
                                    variant="outline"
                                    className="w-full h-12 rounded-2xl font-bold border-[hsl(var(--border))] text-foreground hover:bg-muted/10"
                                >
                                    <Globe className="mr-1.5 h-4 w-4" /> Link & Import
                                </Button>
                            </form>
                        </CardContent>
                    </Card>
                </div>
            </div>

            {/* Analyzing Workbook Loading Dialog */}
            <Dialog open={isUploading} onOpenChange={() => { }}>
                <DialogContent className="max-w-md flex flex-col items-center justify-center text-center space-y-5 [&>button.absolute]:hidden">
                    <div className="h-16 w-16 rounded-full bg-[hsl(var(--brand-light))]/50 flex items-center justify-center text-[hsl(var(--brand))] shrink-0 shadow-inner">
                        <Loader2 size={32} className="animate-spin text-[hsl(var(--brand))]" />
                    </div>
                    <div className="space-y-2">
                        <DialogTitle className="text-lg font-black tracking-tight text-foreground">Analyzing Workbook...</DialogTitle>
                        <DialogDescription className="text-xs text-muted-foreground max-w-xs mx-auto leading-relaxed font-semibold">
                            Parsing sheets, matching columns, resolving suppliers, and writing records to the database. Please do not close this window.
                        </DialogDescription>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Category Mapping Dialog */}
            <Dialog open={isMappingDialogOpen} onOpenChange={setIsMappingDialogOpen}>
                <DialogContent className="max-w-xl">
                    <DialogHeader>
                        <DialogTitle className="text-xl font-black tracking-tight">Confirm Category Mapping</DialogTitle>
                        <DialogDescription className="text-xs text-[hsl(var(--muted-foreground))]">
                            We found the following sheet tabs in your file. Choose which existing category to import each sheet's items into, or create a new category named after the sheet.
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-3 py-4 max-h-[360px] overflow-y-auto pr-1">
                        {previewSheets.map((sheet) => {
                            const key = sheet.originalSheetName || sheet.name;
                            const isCreatingNew = (categoryMapping[key] || "new") === "new";
                            return (
                                <div key={key} className="flex flex-col gap-2 p-4 bg-muted/20 border border-[hsl(var(--border))] rounded-2xl">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                        <div className="space-y-0.5">
                                            <p className="text-sm font-black text-foreground truncate max-w-[200px]" title={sheet.name}>
                                                Sheet: <span className="text-[hsl(var(--brand))]">{sheet.name}</span>
                                            </p>
                                            <p className="text-xs text-[hsl(var(--muted-foreground))] font-bold">
                                                Contains {sheet.rowCount} products
                                            </p>
                                        </div>
                                        <div className="w-full sm:w-[240px]">
                                            <select
                                                value={categoryMapping[key] || "new"}
                                                onChange={(e) => {
                                                    setCategoryMapping(prev => ({
                                                        ...prev,
                                                        [key]: e.target.value
                                                    }));
                                                }}
                                                className="w-full h-10 px-3 rounded-xl border border-[hsl(var(--border))] bg-card text-xs focus:ring-2 focus:ring-[hsl(var(--brand))]/25 focus:border-[hsl(var(--brand))] outline-none font-bold text-foreground cursor-pointer"
                                            >
                                                <option value="new" className="bg-card text-foreground font-black">
                                                    Create new category
                                                </option>
                                                {orderCategories.map((cat) => (
                                                    <option key={cat.category_id} value={cat.category_id} className="bg-card text-foreground font-bold">
                                                        Add to existing: {cat.category_name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>
                                    {isCreatingNew && (
                                        <div className="flex items-center gap-2">
                                            <span className="text-[10px] font-black text-muted-foreground uppercase tracking-wider shrink-0">Category Name</span>
                                            <input
                                                type="text"
                                                value={categoryCustomNames[key] ?? sheet.name}
                                                onChange={(e) => setCategoryCustomNames(prev => ({ ...prev, [key]: e.target.value }))}
                                                placeholder="Enter category name..."
                                                className="flex-1 h-8 px-3 rounded-lg border border-[hsl(var(--border))] bg-background text-xs font-bold focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))]"
                                            />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    <DialogFooter className="gap-2 sm:gap-0 mt-2">
                        <Button variant="outline" onClick={() => setIsMappingDialogOpen(false)} className="rounded-xl font-bold">
                            Cancel
                        </Button>
                        <Button onClick={handleConfirmImport} className="rounded-xl px-6 font-bold bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand))]/95">
                            Proceed with Import
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Import Success Dialog */}
            <Dialog open={isSuccessDialogOpen} onOpenChange={setIsSuccessDialogOpen}>
                <DialogContent className="max-w-xl">
                    <DialogHeader className="flex flex-col items-center text-center space-y-2">
                        <div className="h-12 w-12 rounded-full bg-green-50 dark:bg-green-950/20 flex items-center justify-center text-green-500 animate-bounce shrink-0 mb-1">
                            <CheckCircle size={28} />
                        </div>
                        <DialogTitle className="text-xl font-black text-green-800 dark:text-green-400 tracking-tight">Import Completed</DialogTitle>
                        <DialogDescription className="text-xs text-[hsl(var(--muted-foreground))]">
                            Spreadsheet processing finished with the following results:
                        </DialogDescription>
                    </DialogHeader>

                    {importResult?.summary && (
                        <div className="space-y-4 py-2">
                            {/* Summary numbers grid */}
                            <div className="grid grid-cols-3 gap-3 text-center font-bold text-xs">
                                <div className="p-3 bg-muted/20 border border-[hsl(var(--border))] rounded-2xl">
                                    <p className="text-[10px] text-muted-foreground uppercase tracking-wide mb-1 font-black">Categories</p>
                                    <p className="text-lg text-[hsl(var(--brand))] font-black">{importResult.summary.categoriesCount}</p>
                                </div>
                                <div className="p-3 bg-muted/20 border border-[hsl(var(--border))] rounded-2xl">
                                    <p className="text-[10px] text-muted-foreground uppercase tracking-wide mb-1 font-black">Items Imported</p>
                                    <p className="text-lg text-green-600 font-black">{importResult.summary.itemsCount}</p>
                                </div>
                                <div className="p-3 bg-muted/20 border border-[hsl(var(--border))] rounded-2xl">
                                    <p className="text-[10px] text-muted-foreground uppercase tracking-wide mb-1 font-black">Failed Rows</p>
                                    <p className={`text-lg font-black ${importResult.summary.errorsCount > 0 ? "text-red-500" : "text-slate-400"}`}>
                                        {importResult.summary.errorsCount}
                                    </p>
                                </div>
                            </div>

                            {/* Details breakdown */}
                            {importResult.results && (
                                <div className="space-y-3 max-h-[180px] overflow-y-auto pr-1">
                                    {Object.entries(importResult.results).map(([catName, details]) => {
                                        const hasErrors = details.errors && details.errors.length > 0;
                                        return (
                                            <div key={catName} className="p-3 bg-muted/5 border border-[hsl(var(--border))] rounded-xl space-y-2">
                                                <div className="flex justify-between items-center text-xs font-semibold">
                                                    <span className="font-bold text-foreground">{catName}</span>
                                                    <span className="text-muted-foreground font-semibold">
                                                        {details.successCount} items imported
                                                    </span>
                                                </div>

                                                {hasErrors && (
                                                    <div className="bg-red-50/50 border border-red-100 p-2.5 rounded-lg text-xs space-y-1.5 dark:bg-red-950/10 dark:border-red-900/30">
                                                        <div className="font-bold text-red-800 dark:text-red-300 flex items-center gap-1">
                                                            <AlertCircle className="h-3 w-3" /> Parsing Errors ({details.errors.length}):
                                                        </div>
                                                        <ul className="list-disc pl-4 text-red-700 space-y-1 dark:text-red-400">
                                                            {details.errors.slice(0, 3).map((err: any, i: number) => (
                                                                <li key={i}>
                                                                    Row {err.row}: {err.error}
                                                                </li>
                                                            ))}
                                                            {details.errors.length > 3 && (
                                                                <li className="italic list-none pl-1 text-[10px] text-red-500">
                                                                    ...and {details.errors.length - 3} more errors
                                                                </li>
                                                            )}
                                                        </ul>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    <DialogFooter className="mt-4 flex flex-col sm:flex-row justify-end gap-2">
                        <Button variant="outline" onClick={() => setIsSuccessDialogOpen(false)} className="rounded-xl font-bold">
                            Close
                        </Button>
                        <Button asChild className="rounded-xl font-bold bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand))]/95">
                            <Link href={`${basePath}/categories`}>
                                View Categories <ArrowRight className="ml-1.5 h-4 w-4" />
                            </Link>
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
