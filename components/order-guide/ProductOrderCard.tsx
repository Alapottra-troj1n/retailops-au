"use client";

import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { OrderGuideItem, DailyOrderTask, OrderStatus, StockStatus } from "@/types/database";
import { calculateSuggestedQty } from "@/lib/order-guide-utils";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";

interface ProductOrderCardProps {
    item: OrderGuideItem;
    task: DailyOrderTask;
    onUpdateTask: (updates: Partial<DailyOrderTask>) => Promise<void>;
    onDeleteTask?: () => void;
    onCompleted?: (taskId: string) => void;
    isUpdating: boolean;
    disabled?: boolean;
}

export function ProductOrderCard({
    item,
    task,
    onUpdateTask,
    onDeleteTask,
    onCompleted,
    isUpdating,
    disabled = false,
}: ProductOrderCardProps) {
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

    // Synchronize reason when updated from parent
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
            if (currentStock === "") {
                setFinalQty("");
                setIsFinalQtyManuallyEdited(false);
            }
            return;
        }

        const res = calculateSuggestedQty(item, stockNum);
        setSuggested(res.suggestedQty);
        setStockState(res.stockStatus);

        if (!isFinalQtyManuallyEdited) {
            setFinalQty(res.suggestedQty !== null ? res.suggestedQty.toString() : "");
        }
    }, [currentStock, item, isFinalQtyManuallyEdited]);

    const handleSave = async (newStatus: OrderStatus) => {
        const stockNum = currentStock === "" ? null : Number(currentStock);
        const finalNum = finalQty === "" ? null : Number(finalQty);

        setStatus(newStatus);

        if (newStatus === "issue") {
            if (!reason.trim()) {
                setIsEditingReason(true);
                return;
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
            // Trigger auto-scroll on success if completed
            if (newStatus !== "pending" && onCompleted) {
                if (newStatus !== "issue" || reason.trim()) {
                    onCompleted(task.order_task_id);
                }
            }
        } catch (error) {
            // Handled globally
        }
    };

    const handleStockBlur = () => {
        if (currentStock === "") {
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
        <div
            id={`product-card-${task.order_task_id}`}
            className={`p-4 border rounded-2xl bg-white shadow-sm hover:shadow-md transition-all flex flex-col gap-3 relative ${
                status === "ordered"
                    ? "border-green-100 bg-green-50/5"
                    : status === "not_required"
                        ? "border-slate-100 opacity-70"
                        : status === "issue"
                            ? "border-red-100 bg-red-50/5"
                            : "border-slate-100"
            }`}
        >
            {/* Header info */}
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-sm text-slate-800 leading-snug">
                            {item.product_name}
                        </span>
                        {item.is_priority && (
                            <span className="text-amber-500 font-extrabold text-xs" title="Best Seller">★</span>
                        )}
                    </div>
                    {item.product_code && (
                        <div className="text-[10px] font-semibold text-slate-400 font-mono">
                            Code: {item.product_code}
                        </div>
                    )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black bg-slate-100 text-slate-600 uppercase">
                        {item.unit}
                    </span>
                    {onDeleteTask && (
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onDeleteTask}
                            className="h-6 w-6 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg"
                            disabled={isUpdating || disabled}
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                    )}
                </div>
            </div>

            {/* Min / Max Specs */}
            <div className="text-[10px] font-bold text-slate-500 flex items-center gap-3">
                <span>Min Stock: {min}</span>
                <span className="text-slate-300">&bull;</span>
                <span>Max Stock: {max}</span>
            </div>

            {/* Input panel grid */}
            <div className="grid grid-cols-3 gap-2.5 pt-1">
                <div className="space-y-1">
                    <Label className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">Stock</Label>
                    <Input
                        type="number"
                        min="0"
                        value={currentStock}
                        onChange={(e) => setCurrentStock(e.target.value)}
                        onBlur={handleStockBlur}
                        placeholder="Count"
                        className="h-9 text-center text-xs font-semibold rounded-xl bg-slate-50/50 border-slate-200 focus:bg-white"
                        disabled={isUpdating || disabled}
                    />
                </div>

                <div className="space-y-1 flex flex-col items-center justify-center">
                    <Label className="text-[10px] font-black text-slate-400 uppercase tracking-wider block text-center">Suggested</Label>
                    <div className="h-9 flex items-center justify-center px-3.5 rounded-xl bg-slate-100/80 text-slate-700 text-xs font-black min-w-[50px]">
                        {suggested !== null ? suggested : "—"}
                    </div>
                </div>

                <div className="space-y-1">
                    <Label className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">Order Qty</Label>
                    <Input
                        type="number"
                        min="0"
                        value={finalQty}
                        onChange={(e) => handleFinalQtyChange(e.target.value)}
                        onBlur={handleFinalBlur}
                        placeholder="Qty"
                        className="h-9 text-center text-xs font-semibold rounded-xl bg-slate-50/50 border-slate-200 focus:bg-white"
                        disabled={isUpdating || disabled}
                    />
                </div>
            </div>

            {/* Status Selector */}
            <div className="flex flex-col gap-1 pt-1">
                <Label className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">Order Status</Label>
                <select
                    value={status}
                    onChange={(e) => handleSave(e.target.value as OrderStatus)}
                    className={`h-9 w-full text-xs font-bold rounded-xl px-3 border focus:outline-none appearance-none cursor-pointer ${
                        status === "ordered"
                            ? "border-green-300 bg-green-50 text-green-700 font-extrabold"
                            : status === "not_required"
                                ? "border-slate-300 bg-slate-50 text-slate-600 font-semibold"
                                : status === "issue"
                                    ? "border-red-300 bg-red-50 text-red-700 font-extrabold"
                                    : "border-slate-200 bg-background text-muted-foreground font-semibold"
                    }`}
                    disabled={isUpdating || disabled}
                >
                    <option value="pending">⏳ Pending Check</option>
                    <option value="ordered" disabled={currentStock === ""}>✅ Mark as Ordered</option>
                    <option value="not_required" disabled={currentStock === ""}>❌ Not Required</option>
                    <option value="issue">⚠️ Flag Supply Issue</option>
                </select>
            </div>

            {/* Collapsible Issue Form */}
            {status === "issue" && (
                <div className="pt-2 border-t border-dashed border-red-200/50 space-y-1.5 animate-in slide-in-from-top-1 duration-200">
                    <Label className="text-[10px] font-black text-red-800 uppercase tracking-wider block">
                        Issue Description <span className="text-red-500">*</span>
                    </Label>
                    {isEditingReason ? (
                        <div className="flex flex-col gap-2">
                            <textarea
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                placeholder="Describe why this product couldn't be ordered..."
                                rows={2}
                                className="w-full rounded-xl border border-red-200 bg-white p-2.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-red-500/20 disabled:opacity-50"
                                disabled={isUpdating || disabled}
                            />
                            <Button
                                size="sm"
                                onClick={() => handleSave("issue")}
                                disabled={isUpdating || disabled || !reason.trim()}
                                className="w-full h-8 font-bold text-xs bg-red-600 hover:bg-red-700 text-white rounded-xl"
                            >
                                {isUpdating ? <Loader2 className="h-3 w-3 animate-spin mx-auto" /> : "Save Reason"}
                            </Button>
                        </div>
                    ) : (
                        <div className="flex items-center justify-between gap-3 bg-red-50/30 p-2.5 rounded-xl border border-red-100/30">
                            <p className="text-xs text-red-800 font-bold italic leading-relaxed">
                                Reason: "{reason}"
                            </p>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setIsEditingReason(true)}
                                disabled={isUpdating || disabled}
                                className="h-7 text-[10px] font-black border-red-200 hover:bg-red-50 text-red-700 rounded-lg px-2.5 shrink-0"
                            >
                                Edit
                            </Button>
                        </div>
                    )}
                    {isIssueInvalid && isEditingReason && (
                        <p className="text-[10px] text-red-600 font-semibold flex items-center gap-1">
                            <AlertTriangle className="h-3.5 w-3.5" /> Reason is required to flag this issue.
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}
