"use client";

import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { OrderGuideItem, DailyOrderTask, OrderStatus, StockStatus } from "@/types/database";
import { calculateSuggestedQty } from "@/lib/order-guide-utils";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";

interface ProductOrderRowProps {
    item: OrderGuideItem;
    task: DailyOrderTask;
    onUpdateTask: (updates: Partial<DailyOrderTask>) => Promise<void>;
    onDeleteTask?: () => void;
    isUpdating: boolean;
    disabled?: boolean;
}

export function ProductOrderRow({
    item,
    task,
    onUpdateTask,
    onDeleteTask,
    isUpdating,
    disabled = false,
}: ProductOrderRowProps) {
    const [currentStock, setCurrentStock] = useState<string>(
        task.current_stock_qty !== null && task.current_stock_qty !== undefined
            ? task.current_stock_qty.toString()
            : ""
    );
    const [finalQty, setFinalQty] = useState<string>(
        task.final_qty !== null && task.final_qty !== undefined
            ? task.final_qty.toString()
            : ""
    );
    const [isFinalQtyManuallyEdited, setIsFinalQtyManuallyEdited] = useState(
        task.final_qty !== null && task.final_qty !== undefined
    );
    const [status, setStatus] = useState<OrderStatus>(task.order_status || "pending");
    const [reason, setReason] = useState<string>(task.comment_reason || "");
    const [isEditingReason, setIsEditingReason] = useState(() => {
        return !task.comment_reason || task.comment_reason.trim() === "";
    });

    // Synchronize reason and edit mode when task.comment_reason is updated from database/parent
    useEffect(() => {
        setReason(task.comment_reason || "");
        setIsEditingReason(!task.comment_reason || task.comment_reason.trim() === "");
    }, [task.comment_reason]);

    const [suggested, setSuggested] = useState<number | null>(task.suggested_qty);
    const [stockState, setStockState] = useState<StockStatus>(task.stock_status || "not_checked");

    const min = Number(item.min_stock_qty);
    const max = Number(item.max_stock_qty);

    const handleFinalQtyChange = (val: string) => {
        setFinalQty(val);
        setIsFinalQtyManuallyEdited(val !== "");
    };

    // Calculate suggested quantity reactively when currentStock changes
    useEffect(() => {
        const stockNum = currentStock === "" ? null : Number(currentStock);
        if (stockNum === null || isNaN(stockNum)) {
            setSuggested(null);
            setStockState("not_checked");
            // If stock count is deleted/removed, clear the final quantity and manually edited state locally
            if (currentStock === "") {
                setFinalQty("");
                setIsFinalQtyManuallyEdited(false);
            }
            return;
        }

        const res = calculateSuggestedQty(item, stockNum);
        setSuggested(res.suggestedQty);
        setStockState(res.stockStatus);

        // Auto-fill finalQty with suggested qty if it hasn't been manually edited yet
        if (!isFinalQtyManuallyEdited) {
            setFinalQty(res.suggestedQty !== null ? res.suggestedQty.toString() : "");
        }
    }, [currentStock, item, isFinalQtyManuallyEdited]);

    const handleSave = async (newStatus: OrderStatus) => {
        const stockNum = currentStock === "" ? null : Number(currentStock);
        const finalNum = finalQty === "" ? null : Number(finalQty);

        // Always update local UI state first so the dropdown stays on the selected value
        // and the issue reason textarea becomes visible when "issue" is picked.
        setStatus(newStatus);

        if (newStatus === "issue") {
            if (!reason.trim()) {
                setIsEditingReason(true);
                return; // Don't save to API yet — wait until reason is provided
            }
        }

        try {
            await onUpdateTask({
                current_stock_qty: stockNum,
                final_qty: finalNum,
                order_status: newStatus,
                stock_status: stockState,
                comment_reason: newStatus === "issue" ? reason : null,
                suggested_qty: suggested,
            });
            if (newStatus === "issue") {
                setIsEditingReason(false);
                toast.success("Issue reason saved successfully");
            }
        } catch (error) {
            // Error is handled by query mutation / API Client
        }
    };

    const handleStockBlur = () => {
        if (currentStock === "") {
            // If stock count is deleted/removed after input, set status to not_required
            // and clear order qty, suggested qty, and comment reason
            setSuggested(null);
            setFinalQty("");
            setIsFinalQtyManuallyEdited(false);
            setStockState("not_checked");
            setStatus("not_required");
            setReason("");
            
            onUpdateTask({
                current_stock_qty: null,
                final_qty: null,
                order_status: "not_required",
                stock_status: "not_checked",
                comment_reason: null,
                suggested_qty: null,
            });
        } else {
            handleSave(status);
        }
    };

    const handleFinalBlur = () => {
        handleSave(status);
    };

    const isIssueInvalid = status === "issue" && !reason.trim();

    return (
        <>
            {/* Desktop Layout - Table Row Style */}
            <tr className={`hidden md:table-row border-b border-slate-100 hover:bg-slate-50/50 transition-colors ${
                status === "ordered"
                    ? "bg-green-50/10"
                    : status === "not_required"
                        ? "opacity-60"
                        : status === "issue"
                            ? "bg-red-50/10"
                            : ""
            }`}>
                {/* Product Info */}
                <td className="p-3 align-middle">
                    <div className="flex items-center gap-2">
                        <span className="font-bold text-black text-sm">{item.product_name}</span>
                        {item.product_code && (
                            <span className="text-[10px] font-semibold bg-slate-100 text-slate-500 font-mono px-1.5 py-0.5 rounded leading-none shrink-0">
                                {item.product_code}
                            </span>
                        )}
                        {item.is_priority && (
                            <span className="text-amber-500 font-extrabold text-xs" title="Best Seller">★</span>
                        )}
                    </div>
                    <div className="text-[10px] text-muted-foreground font-semibold mt-0.5">
                        Min: {min} &middot; Max: {max}
                    </div>
                </td>

                {/* Unit */}
                <td className="p-3 align-middle text-center w-16">
                    <span className="font-semibold text-slate-600 text-xs">{item.unit}</span>
                </td>

                {/* Stock Input */}
                <td className="p-3 align-middle text-center w-28">
                    <Input
                        type="number"
                        min="0"
                        value={currentStock}
                        onChange={(e) => setCurrentStock(e.target.value)}
                        onBlur={handleStockBlur}
                        placeholder="Count..."
                        className="h-8 text-center text-xs w-20 mx-auto bg-slate-50/50 border-slate-200 focus:bg-white"
                        disabled={isUpdating || disabled}
                    />
                </td>

                {/* Suggested Quantity */}
                <td className="p-3 align-middle text-center w-24">
                    <span className="inline-flex items-center justify-center px-2 py-1 rounded bg-slate-100 text-slate-600 text-[11px] font-bold min-w-[40px]">
                        {suggested !== null ? suggested : "—"}
                    </span>
                </td>

                {/* Order Quantity Input */}
                <td className="p-3 align-middle text-center w-28">
                    <Input
                        type="number"
                        min="0"
                        value={finalQty}
                        onChange={(e) => handleFinalQtyChange(e.target.value)}
                        onBlur={handleFinalBlur}
                        placeholder="Qty..."
                        className="h-8 text-center text-xs w-20 mx-auto bg-slate-50/50 border-slate-200 focus:bg-white"
                        disabled={isUpdating || disabled}
                    />
                </td>

                {/* Status Dropdown */}
                <td className="p-3 align-middle w-36">
                    <select
                        value={status}
                        onChange={(e) => handleSave(e.target.value as OrderStatus)}
                        className={`h-8 w-28 text-xs font-bold rounded-lg px-2 border focus:outline-none appearance-none cursor-pointer ${
                            status === "ordered"
                                ? "border-green-300 bg-green-50 text-green-700"
                                : status === "not_required"
                                    ? "border-slate-300 bg-slate-50 text-slate-600"
                                    : status === "issue"
                                        ? "border-red-300 bg-red-50 text-red-700"
                                        : "border-slate-200 bg-background text-muted-foreground"
                        }`}
                        disabled={isUpdating || disabled}
                    >
                        <option value="pending">⏳ Pending</option>
                        <option value="ordered" disabled={currentStock === ""}>✅ Ordered</option>
                        <option value="not_required" disabled={currentStock === ""}>❌ Not Req</option>
                        <option value="issue">⚠️ Issue</option>
                    </select>
                </td>

                {/* Action / Delete */}
                <td className="p-3 align-middle text-center w-16">
                    {onDeleteTask && (
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onDeleteTask}
                            className="h-7 w-7 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg shrink-0"
                            disabled={isUpdating || disabled}
                        >
                            <Trash2 className="h-4 w-4" />
                        </Button>
                    )}
                </td>
            </tr>

            {/* Desktop Issue Row - only shown when status === "issue" */}
            {status === "issue" && (
                <tr className="hidden md:table-row bg-red-50/5 border-b border-slate-100">
                    <td colSpan={7} className="px-3 py-2">
                        <div className="flex flex-col gap-1 max-w-2xl">
                            <Label htmlFor={`reason-desc-${item.item_id}`} className="text-[10px] font-bold text-red-800 uppercase tracking-wide">
                                Describe the Issue <span className="text-red-500">*</span>
                            </Label>
                            {isEditingReason ? (
                                <div className="flex gap-2 items-center">
                                    <textarea
                                        id={`reason-desc-${item.item_id}`}
                                        value={reason}
                                        onChange={(e) => setReason(e.target.value)}
                                        placeholder="Describe why this product couldn't be ordered (e.g. out of stock, supplier issues)..."
                                        rows={1}
                                        className="flex-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-red-500/20 disabled:opacity-50"
                                        disabled={isUpdating || disabled}
                                    />
                                    <Button
                                        size="sm"
                                        onClick={() => handleSave("issue")}
                                        disabled={isUpdating || disabled || !reason.trim()}
                                        className="h-8 font-bold text-xs bg-red-600 hover:bg-red-700 text-white rounded-lg px-3 shrink-0"
                                    >
                                        {isUpdating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save Reason"}
                                    </Button>
                                </div>
                            ) : (
                                <div className="flex gap-3 items-center justify-between bg-red-50/20 p-2.5 rounded-lg border border-red-100/30">
                                    <p className="text-xs text-red-800 font-medium italic">
                                        Reason: "{reason}"
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setIsEditingReason(true)}
                                        disabled={isUpdating || disabled}
                                        className="h-7 text-xs font-bold border-red-200 hover:bg-red-50 text-red-700 hover:text-red-800 rounded-lg px-3 shrink-0"
                                    >
                                        Edit Reason
                                    </Button>
                                </div>
                            )}
                            {isIssueInvalid && isEditingReason && (
                                <p className="text-[10px] text-red-600 font-semibold flex items-center gap-1 mt-0.5">
                                    <AlertTriangle className="h-3 w-3" /> Reason is required.
                                </p>
                            )}
                        </div>
                    </td>
                </tr>
            )}

            {/* Mobile Layout - Compact block */}
            <tr className={`md:hidden flex flex-col p-3 border-b border-slate-100 gap-2 ${
                status === "ordered"
                    ? "bg-green-50/10"
                    : status === "not_required"
                        ? "opacity-60"
                        : status === "issue"
                            ? "bg-red-50/10"
                            : ""
            }`}>
                <td className="p-0 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-xs text-black truncate max-w-[150px]">
                                {item.product_name}
                            </span>
                            {item.is_priority && (
                                <span className="text-amber-500 font-extrabold text-[10px]" title="Best Seller">★</span>
                            )}
                        </div>
                        <div className="text-[10px] text-muted-foreground font-semibold mt-0.5">
                            Min: {min} &middot; Max: {max} &middot; ({item.unit})
                        </div>
                    </div>
                    
                    {/* Delete button for mobile */}
                    {onDeleteTask && (
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onDeleteTask}
                            className="h-6 w-6 text-red-500 hover:text-red-700 shrink-0"
                            disabled={isUpdating || disabled}
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                    )}
                </td>

                <td className="p-0 flex items-center justify-between gap-3">
                    {/* Inputs */}
                    <div className="flex items-center gap-2">
                        <div className="flex flex-col gap-0.5">
                            <span className="text-[9px] font-bold text-muted-foreground uppercase">Stock</span>
                            <Input
                                type="number"
                                min="0"
                                value={currentStock}
                                onChange={(e) => setCurrentStock(e.target.value)}
                                onBlur={handleStockBlur}
                                placeholder="Stock"
                                className="h-7 text-center text-[11px] w-14 px-1"
                                disabled={isUpdating || disabled}
                            />
                        </div>

                        <div className="flex flex-col items-center justify-center min-w-[28px] mt-2">
                            <span className="text-[9px] font-bold text-slate-400">Sug.</span>
                            <span className="text-[10px] font-extrabold text-slate-600 leading-none">
                                {suggested !== null ? suggested : "—"}
                            </span>
                        </div>

                        <div className="flex flex-col gap-0.5">
                            <span className="text-[9px] font-bold text-muted-foreground uppercase">Order Qty</span>
                            <Input
                                type="number"
                                min="0"
                                value={finalQty}
                                onChange={(e) => handleFinalQtyChange(e.target.value)}
                                onBlur={handleFinalBlur}
                                placeholder="Qty"
                                className="h-7 text-center text-[11px] w-14 px-1"
                                disabled={isUpdating || disabled}
                            />
                        </div>
                    </div>

                    {/* Status dropdown */}
                    <div className="flex flex-col gap-0.5">
                        <span className="text-[9px] font-bold text-muted-foreground uppercase self-end">Status</span>
                        <select
                            value={status}
                            onChange={(e) => handleSave(e.target.value as OrderStatus)}
                            className={`h-7 w-24 text-[10px] font-bold rounded-lg px-1 border focus:outline-none appearance-none cursor-pointer self-end ${
                                status === "ordered"
                                    ? "border-green-300 bg-green-50 text-green-700"
                                    : status === "not_required"
                                        ? "border-slate-300 bg-slate-50 text-slate-600"
                                        : status === "issue"
                                            ? "border-red-300 bg-red-50 text-red-700"
                                            : "border-slate-200 bg-background text-muted-foreground"
                            }`}
                            disabled={isUpdating || disabled}
                        >
                            <option value="pending">⏳ Pending</option>
                            <option value="ordered" disabled={currentStock === ""}>✅ Ordered</option>
                            <option value="not_required" disabled={currentStock === ""}>❌ Not Req</option>
                            <option value="issue">⚠️ Issue</option>
                        </select>
                    </div>
                </td>

                {/* Collapsible Issue Row (Mobile) */}
                {status === "issue" && (
                    <td className="p-0 pt-1.5 border-t border-red-100 space-y-1">
                        {isEditingReason ? (
                            <div className="flex gap-2 items-center">
                                <textarea
                                    value={reason}
                                    onChange={(e) => setReason(e.target.value)}
                                    placeholder="Describe the issue..."
                                    rows={1}
                                    className="flex-1 rounded border border-red-200 bg-white px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-red-500"
                                    disabled={isUpdating || disabled}
                                />
                                <Button
                                    size="sm"
                                    onClick={() => handleSave("issue")}
                                    disabled={isUpdating || disabled || !reason.trim()}
                                    className="h-7 text-[10px] font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg px-2 shrink-0 animate-in fade-in"
                                >
                                    {isUpdating ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
                                </Button>
                            </div>
                        ) : (
                            <div className="flex gap-2 items-center justify-between bg-red-50/20 p-2 rounded border border-red-100/30 animate-in fade-in">
                                <p className="text-[11px] text-red-800 font-medium italic">
                                    Reason: "{reason}"
                                </p>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setIsEditingReason(true)}
                                    disabled={isUpdating || disabled}
                                    className="h-6 text-[10px] font-bold border-red-200 hover:bg-red-50 text-red-700 rounded-lg px-2 shrink-0"
                                >
                                    Edit
                                </Button>
                            </div>
                        )}
                        {isIssueInvalid && isEditingReason && (
                            <p className="text-[9px] text-red-600 font-semibold flex items-center gap-0.5">
                                <AlertTriangle className="h-2.5 w-2.5" /> Reason is required.
                            </p>
                        )}
                    </td>
                )}
            </tr>
        </>
    );
}
