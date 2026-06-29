"use client";

import React, { useState, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { OrderGuideItem, DailyOrderTask, OrderStatus, StockStatus } from "@/types/database";
import { calculateSuggestedQty } from "@/lib/order-guide-utils";
import { HelpCircle, AlertTriangle, Check, Loader2, Trash2, X } from "lucide-react";
import { StockStatusBadge } from "./StockStatusBadge";
import { OrderStatusBadge } from "./OrderStatusBadge";
import { Badge } from "@/components/ui/badge";

interface ProductOrderCardProps {
    item: OrderGuideItem;
    task: DailyOrderTask;
    onUpdateTask: (updates: Partial<DailyOrderTask>) => Promise<void>;
    onDeleteTask?: () => void;
    onShowInstructions: () => void;
    isUpdating: boolean;
    disabled?: boolean;
    showDateBadge?: boolean;
}

export function ProductOrderCard({
    item,
    task,
    onUpdateTask,
    onDeleteTask,
    onShowInstructions,
    isUpdating,
    disabled = false,
    showDateBadge = false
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
    const [refNumber, setRefNumber] = useState<string>(task.order_reference || "");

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

        if (newStatus === "issue" && !reason.trim()) {
            return; // Enforce reason on issue
        }

        setStatus(newStatus);
        await onUpdateTask({
            current_stock_qty: stockNum,
            final_qty: finalNum,
            order_status: newStatus,
            stock_status: stockState,
            comment_reason: newStatus === "issue" ? reason : null,
            order_reference: newStatus === "ordered" ? refNumber : null,
            suggested_qty: suggested,
        });
    };

    const handleStockBlur = () => {
        // Auto-save changes on focus loss if status isn't pending
        if (status !== "pending") {
            handleSave(status);
        }
    };

    const handleFinalBlur = () => {
        if (status !== "pending") {
            handleSave(status);
        }
    };

    const isIssueInvalid = status === "issue" && !reason.trim();

    return (
        <Card className={`transition-all duration-200 rounded-none border-t-0 border-x-0 border-b border-slate-100 dark:border-slate-800 sm:rounded-2xl sm:border bg-transparent sm:bg-card shadow-none sm:shadow-sm ${status === "ordered"
                ? "sm:border-green-200 sm:bg-green-50/10 dark:sm:border-green-900/30 bg-green-500/2"
                : status === "not_required"
                    ? "sm:border-slate-200 sm:bg-slate-50/10 opacity-75 dark:sm:border-slate-800"
                    : status === "issue"
                        ? "sm:border-red-200 sm:bg-red-50/10 dark:sm:border-red-900/30 bg-red-500/2"
                        : item.is_priority
                            ? "sm:border-amber-300 sm:bg-amber-50/5 sm:shadow-sm sm:shadow-amber-100/10 dark:sm:border-amber-900/40"
                            : "sm:border-border"
            }`}>
            {/* Desktop Layout */}
            <div className="hidden sm:block">
                <CardContent className="p-5 space-y-4">
                    {/* Product Name, Min/Max info, Stock Status */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="font-bold text-base text-foreground">{item.product_name}</h4>
                                {item.product_code && (
                                    <span className="text-[11px] font-semibold bg-muted text-muted-foreground px-1.5 py-0.5 rounded">
                                        {item.product_code}
                                    </span>
                                )}
                                {item.is_priority && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 uppercase tracking-wide">
                                        ★ Best Seller
                                    </span>
                                )}
                                {showDateBadge && (
                                    <Badge variant="default" className="text-[10px] font-bold uppercase tracking-wider h-5 px-2">
                                        {task.order_date}
                                    </Badge>
                                )}
                            </div>
                            <div className="flex items-center gap-3 text-xs text-muted-foreground font-medium">
                                <span>Min Stock: <strong className="text-foreground">{min}</strong></span>
                                <span>Max Target: <strong className="text-foreground">{max}</strong></span>
                                <span>Unit: <strong className="text-foreground">{item.unit}</strong></span>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <StockStatusBadge status={stockState} />
                            <OrderStatusBadge status={status} />
                        </div>
                    </div>

                    {/* Stock Check Section */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-dashed">
                        {/* Current Stock Input */}
                        <div className="space-y-1.5">
                            <Label htmlFor={`stock-${item.item_id}`} className="text-xs font-semibold text-muted-foreground uppercase">
                                Current Stock
                            </Label>
                            <div className="relative">
                                <Input
                                    id={`stock-${item.item_id}`}
                                    type="number"
                                    min="0"
                                    value={currentStock}
                                    onChange={(e) => setCurrentStock(e.target.value)}
                                    onBlur={handleStockBlur}
                                    placeholder="Enter count..."
                                    className="pr-12"
                                    disabled={isUpdating || disabled}
                                />
                                <span className="absolute right-3 top-2.5 text-xs text-muted-foreground font-medium">
                                    {item.unit}
                                </span>
                            </div>
                        </div>

                        {/* Suggested Qty Display */}
                        <div className="space-y-1.5 bg-muted/30 p-2.5 rounded-lg border border-dashed flex flex-col justify-center">
                            <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide">
                                Suggested Order Qty
                            </span>
                            <div className="text-lg font-extrabold text-foreground mt-0.5">
                                {suggested !== null ? `${suggested} ${item.unit}` : "--"}
                            </div>
                        </div>

                        {/* Final Ordered Qty Input */}
                        <div className="space-y-1.5">
                            <Label htmlFor={`final-${item.item_id}`} className="text-xs font-semibold text-muted-foreground uppercase">
                                Final Order Qty
                            </Label>
                            <div className="relative">
                                <Input
                                    id={`final-${item.item_id}`}
                                    type="number"
                                    min="0"
                                    value={finalQty}
                                    onChange={(e) => handleFinalQtyChange(e.target.value)}
                                    onBlur={handleFinalBlur}
                                    placeholder="Adjust qty..."
                                    className="pr-12"
                                    disabled={isUpdating || disabled}
                                />
                                <span className="absolute right-3 top-2.5 text-xs text-muted-foreground font-medium">
                                    {item.unit}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Issue Reason / Order Ref block */}
                    {status === "issue" && (
                        <div className="space-y-2 p-3 rounded-lg border border-red-200 bg-red-50/20 dark:border-red-900/30 dark:bg-red-950/10">
                            <Label htmlFor={`reason-${item.item_id}`} className="text-xs font-semibold text-red-800 dark:text-red-300">
                                Describe the Issue <span className="text-red-500">*</span>
                            </Label>
                            <textarea
                                id={`reason-${item.item_id}`}
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                onBlur={() => handleSave("issue")}
                                placeholder="e.g. Supplier out of stock, delivery delayed, price too high..."
                                rows={2}
                                className="flex w-full rounded-lg border border-red-200 bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                                disabled={isUpdating || disabled}
                            />
                            {isIssueInvalid && (
                                <p className="text-[11px] text-red-600 font-semibold flex items-center gap-1">
                                    <AlertTriangle className="h-3 w-3" /> Reason is required to flag as an issue.
                                </p>
                            )}
                        </div>
                    )}

                    {status === "ordered" && (
                        <div className="space-y-1.5 p-3 rounded-lg border border-green-200 bg-green-50/20 dark:border-green-900/30 dark:bg-green-950/10">
                            <Label htmlFor={`ref-${item.item_id}`} className="text-xs font-semibold text-green-800 dark:text-green-300">
                                Order Reference Number (Optional)
                            </Label>
                            <Input
                                id={`ref-${item.item_id}`}
                                value={refNumber}
                                onChange={(e) => setRefNumber(e.target.value)}
                                onBlur={() => handleSave("ordered")}
                                placeholder="e.g. PO-883921"
                                disabled={isUpdating || disabled}
                            />
                        </div>
                    )}

                    {/* Footer Action buttons */}
                    <div className="flex flex-col sm:flex-row justify-between items-center gap-3 pt-2">
                        {/* View instructions & Delete */}
                        <div className="flex items-center gap-2 w-full sm:w-auto">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={onShowInstructions}
                                className="text-xs gap-1.5 h-8 font-medium w-full sm:w-auto"
                            >
                                <HelpCircle className="h-3.5 w-3.5" />
                                How to Order
                            </Button>
                            {onDeleteTask && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                        onDeleteTask();
                                    }}
                                    className="text-xs gap-1.5 h-8 font-medium text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/20 border-red-200 dark:border-red-900/30 w-full sm:w-auto"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    Delete
                                </Button>
                            )}
                        </div>

                        {/* Action buttons */}
                        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                            <Button
                                variant={status === "not_required" ? "secondary" : "ghost"}
                                size="sm"
                                onClick={() => handleSave(status === "not_required" ? "pending" : "not_required")}
                                disabled={isUpdating || disabled || currentStock === ""}
                                className="h-8 text-xs font-semibold"
                            >
                                Not Required
                            </Button>
                            <Button
                                variant={status === "issue" ? "danger" : "ghost"}
                                size="sm"
                                onClick={() => handleSave(status === "issue" ? "pending" : "issue")}
                                disabled={isUpdating || disabled || currentStock === ""}
                                className="h-8 text-xs font-semibold"
                            >
                                Flag Issue
                            </Button>
                            <Button
                                variant={status === "ordered" ? "success" : "default"}
                                size="sm"
                                onClick={() => handleSave(status === "ordered" ? "pending" : "ordered")}
                                disabled={isUpdating || disabled || currentStock === "" || (status !== "ordered" && (finalQty === "" || Number(finalQty) <= 0))}
                                className="h-8 text-xs font-semibold gap-1"
                            >
                                {isUpdating ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : status === "ordered" ? (
                                    <Check className="h-3.5 w-3.5" />
                                ) : null}
                                Mark Ordered
                            </Button>
                        </div>
                    </div>
                </CardContent>
            </div>

            {/* Mobile Layout (Responsive App-Style List Item) */}
            <div className="sm:hidden block py-3 px-1 space-y-2">
                <div className="flex items-center justify-between gap-2.5">
                    {/* Left: Info */}
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-xs text-foreground truncate max-w-[110px]" title={item.product_name}>
                                {item.product_name}
                            </span>
                            {item.is_priority && (
                                <span className="text-[10px] text-amber-500 font-extrabold" title="Best Seller">★</span>
                            )}
                            {showDateBadge && (
                                <span className="text-[9px] font-bold bg-primary/10 text-primary px-1 py-0.5 rounded leading-none shrink-0">
                                    {task.order_date}
                                </span>
                            )}
                        </div>
                        <div className="text-[10px] text-muted-foreground flex gap-1 items-center mt-0.5">
                            {item.product_code && (
                                <span className="bg-muted px-1 py-0.5 rounded font-mono text-[8px] leading-none shrink-0">
                                    {item.product_code}
                                </span>
                            )}
                            <span className="truncate">Min:{min} Max:{max} ({item.unit})</span>
                        </div>
                    </div>

                    {/* Middle: Inputs */}
                    <div className="flex items-center gap-1 shrink-0">
                        {/* Stock Input */}
                        <div className="w-[44px]">
                            <Input
                                type="number"
                                min="0"
                                value={currentStock}
                                onChange={(e) => setCurrentStock(e.target.value)}
                                onBlur={handleStockBlur}
                                placeholder="Stock"
                                className="h-7 text-center text-[11px] px-0.5 bg-muted/20 border-slate-200 dark:border-slate-800"
                                disabled={isUpdating || disabled}
                            />
                        </div>

                        {/* Suggested Count */}
                        <div className="text-center min-w-[28px] text-[10px] font-extrabold text-slate-500" title="Suggested Qty">
                            S:{suggested !== null ? suggested : "-"}
                        </div>

                        {/* Final Qty Input */}
                        <div className="w-[44px]">
                            <Input
                                type="number"
                                min="0"
                                value={finalQty}
                                onChange={(e) => handleFinalQtyChange(e.target.value)}
                                onBlur={handleFinalBlur}
                                placeholder="Qty"
                                className="h-7 text-center text-[11px] px-0.5 bg-muted/20 border-slate-200 dark:border-slate-800"
                                disabled={isUpdating || disabled}
                            />
                        </div>
                    </div>

                    {/* Right: Actions */}
                    <div className="flex items-center gap-1 shrink-0">
                        {/* Native Status Select Dropdown */}
                        <select
                            value={status}
                            onChange={(e) => handleSave(e.target.value as OrderStatus)}
                            className={`h-7 text-[10px] font-bold rounded-lg px-1 border focus:outline-none appearance-none cursor-pointer ${status === "ordered"
                                    ? "border-green-300 bg-green-50 text-green-700 dark:bg-green-950/20 dark:text-green-400"
                                    : status === "not_required"
                                        ? "border-slate-300 bg-slate-50 text-slate-600 dark:bg-slate-850 dark:text-slate-400"
                                        : status === "issue"
                                            ? "border-red-300 bg-red-50 text-red-700 dark:bg-red-950/20 dark:text-red-400"
                                            : "border-slate-200 bg-background text-muted-foreground dark:border-slate-800"
                                }`}
                            disabled={isUpdating || disabled || currentStock === ""}
                        >
                            <option value="pending">⏳ Pending</option>
                            <option value="ordered">✅ Ordered</option>
                            <option value="not_required">❌ Not Req</option>
                            <option value="issue">⚠️ Issue</option>
                        </select>

                        {/* Help / Instructions Button */}
                        <Button
                            size="icon"
                            variant="ghost"
                            onClick={onShowInstructions}
                            className="h-7 w-7 text-muted-foreground hover:bg-slate-100"
                            title="How to Order"
                        >
                            <HelpCircle className="h-4 w-4" />
                        </Button>
                    </div>
                </div>

                {/* Collapsible Issue Input Row */}
                {status === "issue" && (
                    <div className="pt-1.5 border-t border-red-100 dark:border-red-950/20 space-y-1">
                        <textarea
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            onBlur={() => handleSave("issue")}
                            placeholder="Describe the issue..."
                            rows={1}
                            className="w-full rounded border border-red-200 dark:border-red-900/30 bg-transparent px-2.5 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-red-500"
                            disabled={isUpdating || disabled}
                        />
                        {isIssueInvalid && (
                            <p className="text-[9px] text-red-600 font-semibold flex items-center gap-0.5">
                                <AlertTriangle className="h-2.5 w-2.5" /> Reason is required.
                            </p>
                        )}
                    </div>
                )}

                {status === "ordered" && (
                    <div className="flex items-center gap-1.5 pt-1 border-t border-green-100 dark:border-green-950/20 text-[10px]">
                        <span className="text-muted-foreground font-semibold">PO Ref:</span>
                        <input
                            value={refNumber}
                            onChange={(e) => setRefNumber(e.target.value)}
                            onBlur={() => handleSave("ordered")}
                            placeholder="PO Ref"
                            className="bg-transparent border-b border-green-200 dark:border-green-900/30 focus:outline-none text-[10px] w-24 px-0.5"
                            disabled={isUpdating || disabled}
                        />
                    </div>
                )}
            </div>
        </Card>
    );
}
