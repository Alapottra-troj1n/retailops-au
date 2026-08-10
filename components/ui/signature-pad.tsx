"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/**
 * SignaturePad — a canvas someone signs with a mouse, pen or finger.
 *
 * Extracted from the inline implementation in components/compliance/form-runner.tsx
 * so the visitor log does not carry a second copy of it. form-runner.tsx has
 * NOT been switched over: it is a working compliance flow with no component
 * test coverage, and rewiring it is unrelated risk. Doing so is a worthwhile
 * follow-up.
 *
 * Beyond extraction it fixes one real defect in the original: the canvas was
 * sized in CSS pixels only, so on a high-DPI tablet — the device most likely to
 * be used for signing — strokes rendered blurry and offset. This scales the
 * backing store by devicePixelRatio.
 *
 * Usage:
 *   const pad = useRef<SignaturePadHandle>(null);
 *   <SignaturePad ref={pad} onChange={setHasSignature} />
 *   const blob = await pad.current?.toBlob();
 */

export interface SignaturePadHandle {
    /** PNG blob of the drawn signature, or null when nothing has been drawn. */
    toBlob: () => Promise<Blob | null>;
    clear: () => void;
    isEmpty: () => boolean;
}

interface SignaturePadProps {
    /** Fires whenever the pad goes from empty to signed or back. */
    onChange?: (hasSignature: boolean) => void;
    disabled?: boolean;
    className?: string;
    height?: number;
    label?: string;
}

export const SignaturePad = React.forwardRef<SignaturePadHandle, SignaturePadProps>(
    function SignaturePad({ onChange, disabled = false, className, height = 160, label }, ref) {
        const canvasRef = React.useRef<HTMLCanvasElement>(null);
        const isDrawingRef = React.useRef(false);
        const hasDrawnRef = React.useRef(false);
        const [hasDrawn, setHasDrawn] = React.useState(false);

        // Match the backing store to the device pixel ratio, or strokes are
        // blurry and land off-cursor on exactly the tablets people sign on.
        React.useEffect(() => {
            const canvas = canvasRef.current;
            if (!canvas) return;

            const resize = () => {
                const ratio = window.devicePixelRatio || 1;
                const rect = canvas.getBoundingClientRect();
                if (rect.width === 0) return;

                canvas.width = rect.width * ratio;
                canvas.height = rect.height * ratio;

                const ctx = canvas.getContext("2d");
                if (!ctx) return;
                ctx.scale(ratio, ratio);
                ctx.lineCap = "round";
                ctx.lineJoin = "round";
                ctx.strokeStyle = "#0f172a";
                ctx.lineWidth = 2;
            };

            resize();
            window.addEventListener("resize", resize);
            return () => window.removeEventListener("resize", resize);
        }, []);

        const markDrawn = React.useCallback(() => {
            if (hasDrawnRef.current) return;
            hasDrawnRef.current = true;
            setHasDrawn(true);
            onChange?.(true);
        }, [onChange]);

        const getCoordinates = (e: React.MouseEvent | React.TouchEvent) => {
            const canvas = canvasRef.current;
            if (!canvas) return { x: 0, y: 0 };
            const rect = canvas.getBoundingClientRect();

            let clientX = 0;
            let clientY = 0;
            if ("touches" in e) {
                if (e.touches.length === 0) return { x: 0, y: 0 };
                clientX = e.touches[0].clientX;
                clientY = e.touches[0].clientY;
            } else {
                clientX = e.clientX;
                clientY = e.clientY;
            }
            return { x: clientX - rect.left, y: clientY - rect.top };
        };

        const startDrawing = (e: React.MouseEvent | React.TouchEvent) => {
            if (disabled) return;
            e.preventDefault();
            const ctx = canvasRef.current?.getContext("2d");
            if (!ctx) return;
            const { x, y } = getCoordinates(e);
            ctx.beginPath();
            ctx.moveTo(x, y);
            isDrawingRef.current = true;
        };

        const draw = (e: React.MouseEvent | React.TouchEvent) => {
            if (!isDrawingRef.current || disabled) return;
            e.preventDefault();
            const ctx = canvasRef.current?.getContext("2d");
            if (!ctx) return;
            const { x, y } = getCoordinates(e);
            ctx.lineTo(x, y);
            ctx.stroke();
            markDrawn();
        };

        const stopDrawing = () => {
            isDrawingRef.current = false;
        };

        const clear = React.useCallback(() => {
            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            if (!canvas || !ctx) return;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            hasDrawnRef.current = false;
            setHasDrawn(false);
            onChange?.(false);
        }, [onChange]);

        React.useImperativeHandle(ref, () => ({
            isEmpty: () => !hasDrawnRef.current,
            clear,
            toBlob: () =>
                new Promise<Blob | null>((resolve) => {
                    const canvas = canvasRef.current;
                    if (!canvas || !hasDrawnRef.current) return resolve(null);
                    canvas.toBlob((blob) => resolve(blob), "image/png");
                }),
        }), [clear]);

        return (
            <div className={cn("space-y-2", className)}>
                <div
                    className={cn(
                        "rounded-xl border border-[hsl(var(--border))] bg-white p-2 shadow-inner",
                        disabled && "opacity-60"
                    )}
                >
                    <canvas
                        ref={canvasRef}
                        style={{ height, touchAction: "none" }}
                        className="w-full cursor-crosshair rounded-lg bg-white"
                        onMouseDown={startDrawing}
                        onMouseMove={draw}
                        onMouseUp={stopDrawing}
                        onMouseLeave={stopDrawing}
                        onTouchStart={startDrawing}
                        onTouchMove={draw}
                        onTouchEnd={stopDrawing}
                    />
                </div>
                <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))]">
                    <span>{label ?? "Sign inside the box above"}</span>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={clear}
                        disabled={disabled || !hasDrawn}
                        className="h-6 text-[10px]"
                    >
                        Clear
                    </Button>
                </div>
            </div>
        );
    }
);
