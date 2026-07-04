"use client";

import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OrderGuideItem, DailyOrderTask, OrderStatus, StockStatus } from "@/types/database";
import { calculateSuggestedQty } from "@/lib/order-guide-utils";
import { toast } from "sonner";

interface ProductOrderCardProps {
    item: OrderGuideItem;
    task: DailyOrderTask;
    onUpdateTask: (updates: Partial<DailyOrderTask>) => Promise<void>;
    onCompleted?: (taskId: string) => void;
    isUpdating: boolean;
    disabled?: boolean;
    isSelected: boolean;
    onSelectChange: (selected: boolean) => void;
    isFinalized?: boolean;
}

export function ProductOrderCard({
    item,
    task,
    onUpdateTask,
    onCompleted,
    isUpdating,
    disabled = false,
    isSelected,
    onSelectChange,
    isFinalized = false,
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
    const [suggested, setSuggested] = useState<number | null>(task.suggested_qty);
    const [stockState, setStockState] = useState<StockStatus>(task.stock_status || "not_checked");

    const min = Number(item.min_stock_qty);
    const max = Number(item.max_stock_qty);

    useEffect(() => {
        const curStock = task.current_stock_qty !== null && task.current_stock_qty !== undefined
            ? task.current_stock_qty.toString()
            : "";
        setCurrentStock(curStock);

        const finQty = task.final_qty !== null && task.final_qty !== undefined
            ? task.final_qty.toString()
            : "";
        setFinalQty(finQty);
        setIsFinalQtyManuallyEdited(task.final_qty !== null && task.final_qty !== undefined);

        setStatus(task.order_status || "pending");
        setSuggested(task.suggested_qty);
        setStockState(task.stock_status || "not_checked");
    }, [task]);

    const finalQ = finalQty !== "" ? Number(finalQty) : (suggested !== null ? suggested : (item.default_order_qty !== null ? Number(item.default_order_qty) : 0));
    const isValidQty = finalQ > 0 && !isNaN(finalQ);

    useEffect(() => {
        if (!isValidQty && isSelected) {
            onSelectChange(false);
        }
    }, [isValidQty, isSelected, onSelectChange]);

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
            const nextQty = res.suggestedQty !== null ? res.suggestedQty.toString() : "";
            setFinalQty(nextQty);
        }
    }, [currentStock, item, isFinalQtyManuallyEdited]);

    const handleSave = async (newStatus: OrderStatus) => {
        const stockNum = currentStock === "" ? null : Number(currentStock);
        const finalNum = isFinalQtyManuallyEdited && finalQty !== "" ? Number(finalQty) : null;

        setStatus(newStatus);

        try {
            await onUpdateTask({
                current_stock_qty: stockNum,
                final_qty: finalNum,
                order_status: newStatus,
                stock_status: stockState,
                suggested_qty: suggested,
            });
            if (newStatus !== "pending" && onCompleted) {
                onCompleted(task.order_task_id);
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
            setStatus("pending");
            onSelectChange(false);
            
            onUpdateTask({
                current_stock_qty: null,
                final_qty: null,
                order_status: "pending",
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

    const isLocked = disabled || isFinalized;

    const handleCheckboxClick = (e: React.MouseEvent<HTMLInputElement>) => {
        if (isLocked) return;
        if (!isValidQty) {
            e.preventDefault();
            toast.warning(`Please enter a valid quantity greater than 0 before selecting "${item.product_name}".`);
            return;
        }
    };

    return (
        <div
            id={`product-card-${task.order_task_id}`}
            className={`flex items-center justify-between gap-2.5 p-3 border border-slate-100 rounded-2xl bg-white shadow-sm hover:shadow-md transition-all ${
                status === "ordered"
                    ? "border-green-100 bg-green-50/5"
                    : status === "not_required"
                        ? "opacity-65"
                        : status === "issue"
                            ? "border-red-100 bg-red-50/5"
                            : ""
            }`}
        >
            {/* Left side: Checkbox + Info */}
            <div className="flex items-center gap-2 min-w-0 flex-1">
                <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={(e) => onSelectChange(e.target.checked)}
                    onClick={handleCheckboxClick}
                    disabled={isLocked}
                    className={`h-4 w-4 rounded border-slate-350 text-emerald-600 focus:ring-emerald-500 cursor-pointer disabled:opacity-50 shrink-0 ${!isValidQty ? "opacity-45" : ""}`}
                />

                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                        <span className="font-bold text-xs text-slate-800 truncate block">
                            {item.product_name}
                        </span>
                        {item.is_priority && (
                            <span className="text-amber-500 font-extrabold text-[10px] shrink-0" title="Best Seller">★</span>
                        )}
                    </div>
                    <div className="text-[9px] font-bold text-slate-400 mt-0.5 uppercase tracking-wide">
                        {item.product_code ? `${item.product_code} • ` : ""}Min:{min} Max:{max} • {item.unit}
                    </div>
                </div>
            </div>

            {/* Right side: Stock input, Suggested, Order input */}
            <div className="flex items-center gap-2 shrink-0">
                {/* Stock Count */}
                <div className="flex flex-col items-center">
                    <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Stock</span>
                    <input
                        type="number"
                        min="0"
                        value={currentStock}
                        onChange={(e) => setCurrentStock(e.target.value)}
                        onBlur={handleStockBlur}
                        className="w-11 h-7 text-center text-xs font-bold rounded-lg bg-slate-50 border border-slate-250 focus:bg-white focus:border-[hsl(var(--brand))] outline-none transition-colors"
                        disabled={isUpdating || isLocked}
                    />
                </div>

                {/* Suggested */}
                <div className="flex flex-col items-center">
                    <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Sugg</span>
                    <div className="w-8 h-7 flex items-center justify-center rounded-lg bg-slate-100 text-slate-700 text-[10px] font-black">
                        {suggested !== null ? suggested : ""}
                    </div>
                </div>

                {/* Order Qty */}
                <div className="flex flex-col items-center">
                    <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Order</span>
                    <input
                        type="number"
                        min="0"
                        value={finalQty}
                        onChange={(e) => handleFinalQtyChange(e.target.value)}
                        onBlur={handleFinalBlur}
                        className="w-11 h-7 text-center text-xs font-bold rounded-lg bg-slate-50 border border-slate-250 focus:bg-white focus:border-[hsl(var(--brand))] outline-none transition-colors"
                        disabled={isUpdating || isLocked}
                    />
                </div>
            </div>
        </div>
    );
}
