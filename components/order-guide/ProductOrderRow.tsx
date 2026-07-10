"use client";

import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { OrderGuideItem, DailyOrderTask, OrderStatus, StockStatus } from "@/types/database";
import { calculateSuggestedQty } from "@/lib/order-guide-utils";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";

interface ProductOrderRowProps {
    item: OrderGuideItem;
    task: DailyOrderTask;
    onUpdateTask: (updates: Partial<DailyOrderTask>) => Promise<void>;
    isUpdating: boolean;
    disabled?: boolean;
    isSelected: boolean;
    onSelectChange: (selected: boolean) => void;
    isFinalized?: boolean;
}

export function ProductOrderRow({
    item,
    task,
    onUpdateTask,
    isUpdating,
    disabled = false,
    isSelected,
    onSelectChange,
    isFinalized = false,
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
    const [suggested, setSuggested] = useState<number | null>(task.suggested_qty);
    const [stockState, setStockState] = useState<StockStatus>(task.stock_status || "not_checked");

    const min = Number(item.min_stock_qty);
    const max = Number(item.max_stock_qty);

    const stockNum = currentStock === "" ? 0 : Number(currentStock);
    const orderNum = finalQty === "" ? (suggested !== null ? suggested : 0) : Number(finalQty);
    const hasOverstock = (stockNum + orderNum) > max;
    const isStockOver = currentStock !== "" && Number(currentStock) > max;

    const warningMessage = isStockOver
        ? "Warning: Stock Count exceeds the Max Stock limit."
        : "Warning: Total stock (Stock + Order) exceeds the Max Stock limit.";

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

        // Auto-fill finalQty with suggested qty if it hasn't been manually edited yet
        if (!isFinalQtyManuallyEdited) {
            const nextQty = res.suggestedQty !== null ? res.suggestedQty.toString() : "";
            setFinalQty(nextQty);
        }
    }, [currentStock, item, isFinalQtyManuallyEdited]);

    const handleSave = async (newStatus: OrderStatus) => {
        const stockNum = currentStock === "" ? null : Number(currentStock);
        const finalNum = finalQty !== "" ? Number(finalQty) : null;

        setStatus(newStatus);

        try {
            await onUpdateTask({
                current_stock_qty: stockNum,
                final_qty: finalNum,
                order_status: newStatus,
                stock_status: stockState,
                suggested_qty: suggested,
            });
        } catch (error) {
            // Handled in parent query mutation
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

    const finalQ = finalQty !== "" ? Number(finalQty) : (suggested !== null ? suggested : (item.default_order_qty !== null ? Number(item.default_order_qty) : 0));
    const isValidQty = finalQ > 0 && !isNaN(finalQ);

    useEffect(() => {
        if (!isValidQty && isSelected) {
            onSelectChange(false);
        }
    }, [isValidQty, isSelected, onSelectChange]);

    const handleCheckboxClick = (e: React.MouseEvent<HTMLInputElement>) => {
        if (isLocked) return;
        if (!isValidQty) {
            e.preventDefault();
            toast.warning(`Please enter a valid quantity greater than 0 before selecting "${item.product_name}".`);
            return;
        }
    };

    return (
        <>
            {/* Desktop Layout - Table Row Style */}
            <tr className={`hidden md:table-row border-b border-slate-100 hover:bg-slate-50/50 transition-colors ${status === "ordered"
                    ? "bg-green-50/10"
                    : status === "not_required"
                        ? "opacity-60"
                        : status === "issue"
                            ? "bg-red-50/10"
                            : ""
                }`}>
                {/* Select Checkbox Column */}
                <td className="p-3 align-middle text-center w-12">
                    <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => onSelectChange(e.target.checked)}
                        onClick={handleCheckboxClick}
                        disabled={isLocked}
                        className={`h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer disabled:opacity-50 ${!isValidQty ? "opacity-40" : ""}`}
                    />
                </td>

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
                    <div className="text-[11px] text-slate-500 font-medium mt-1 flex items-center gap-x-2 flex-wrap">
                        <span>Min Stock: <strong className="text-slate-700 font-bold">{min}</strong></span>
                        <span>&middot;</span>
                        <span className={hasOverstock ? "text-rose-600 font-black animate-pulse" : ""}>
                            Max Stock: <strong className={hasOverstock ? "text-rose-600 font-black" : "text-slate-700 font-bold"}>{max}</strong>
                        </span>
                    </div>
                    {hasOverstock && (
                        <div className="text-[10px] text-rose-600 font-extrabold mt-1.5 flex items-center gap-1.5 animate-in fade-in duration-300">
                            <AlertTriangle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                            <span>{warningMessage}</span>
                        </div>
                    )}
                </td>

                {/* Stock Input */}
                <td className="p-3 align-middle text-center w-28">
                    <Input
                        type="number"
                        min="0"
                        value={currentStock}
                        onChange={(e) => setCurrentStock(e.target.value)}
                        onBlur={handleStockBlur}
                        className={`h-8 text-center text-xs w-20 mx-auto focus:bg-white ${
                            isStockOver
                                ? "bg-rose-50 border-rose-300 text-rose-700 focus:border-rose-500 focus:ring-rose-500/20 font-bold"
                                : "bg-slate-50/55 border-slate-200"
                        }`}
                        disabled={isUpdating || isLocked}
                    />
                </td>

                {/* Suggested Quantity */}
                <td className="p-3 align-middle text-center w-24">
                    <span className="inline-flex items-center justify-center px-2 py-1 rounded bg-slate-100 text-slate-600 text-[11px] font-bold min-w-[40px]">
                        {suggested !== null ? suggested : ""}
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
                        className={`h-8 text-center text-xs w-20 mx-auto focus:bg-white ${
                            hasOverstock
                                ? "bg-rose-50 border-rose-300 text-rose-700 focus:border-rose-500 focus:ring-rose-500/20 font-bold"
                                : "bg-slate-50/50 border-slate-200"
                        }`}
                        disabled={isUpdating || isLocked}
                    />
                </td>

                {/* Unit Column (Moved to Last) */}
                <td className="p-3 align-middle text-center w-16">
                    <span className="font-semibold text-slate-600 text-xs">{item.unit}</span>
                </td>
            </tr>

            {/* Mobile Layout - Compact block */}
            <tr className={`md:hidden flex flex-col p-3 border-b border-slate-100 gap-2 ${status === "ordered"
                    ? "bg-green-50/10"
                    : status === "not_required"
                        ? "opacity-60"
                        : status === "issue"
                            ? "bg-red-50/10"
                            : ""
                }`}>
                <td className="p-0 flex items-center gap-2.5">
                    {/* Checkbox for Mobile */}
                    <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => onSelectChange(e.target.checked)}
                        onClick={handleCheckboxClick}
                        disabled={isLocked}
                        className={`h-4.5 w-4.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer disabled:opacity-50 shrink-0 ${!isValidQty ? "opacity-40" : ""}`}
                    />

                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-xs text-black truncate max-w-[180px]">
                                {item.product_name}
                            </span>
                            {item.is_priority && (
                                <span className="text-amber-500 font-extrabold text-[10px]" title="Best Seller">★</span>
                            )}
                        </div>
                        <div className="text-[10.5px] text-slate-500 font-semibold mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>Min Stock: <strong className="text-slate-700 font-bold">{min}</strong></span>
                            <span>&middot;</span>
                            <span className={hasOverstock ? "text-rose-600 font-black animate-pulse" : ""}>
                                Max Stock: <strong className={hasOverstock ? "text-rose-600 font-black" : "text-slate-700 font-bold"}>{max}</strong>
                            </span>
                            <span>&middot;</span>
                            <span>({item.unit})</span>
                        </div>
                        {hasOverstock && (
                            <div className="text-[9.5px] text-rose-600 font-extrabold mt-1.5 flex items-center gap-1 animate-in fade-in duration-300">
                                <AlertTriangle className="h-3 w-3 text-rose-500 shrink-0" />
                                <span>{warningMessage}</span>
                            </div>
                        )}
                    </div>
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
                                className={`h-7 text-center text-[11px] w-14 px-1 ${
                                    isStockOver
                                        ? "bg-rose-50 border-rose-350 text-rose-700 focus:border-rose-500 focus:ring-rose-500/20 font-bold"
                                        : ""
                                }`}
                                disabled={isUpdating || isLocked}
                            />
                        </div>

                        <div className="flex flex-col items-center justify-center min-w-[28px] mt-2">
                            <span className="text-[9px] font-bold text-slate-400">Sug.</span>
                            <span className="text-[10px] font-extrabold text-slate-600 leading-none">
                                {suggested !== null ? suggested : ""}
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
                                className={`h-7 text-center text-[11px] w-14 px-1 ${
                                    hasOverstock
                                        ? "bg-rose-50 border-rose-350 text-rose-700 focus:border-rose-500 focus:ring-rose-500/20 font-bold"
                                        : ""
                                }`}
                                disabled={isUpdating || isLocked}
                            />
                        </div>
                    </div>
                </td>
            </tr>
        </>
    );
}
