"use client";

import * as React from "react";
import { Camera, Upload, RefreshCcw, Check, Loader2, AlertTriangle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/* ============================================
   PhotoCapture — take a photo now, or pick one already taken

   A compliance photo is evidence of the thing in front of you: the cool room
   gauge, the cleaned bench. The field offered only a file picker, which on a
   phone means digging through the camera roll and on the kiosk tablet means
   nothing useful at all. Two actions now, named for what they do:

   - Take photo: on anything with a touch screen (staff phones, the kiosk
     tablet) this opens the device camera directly through the file input's
     `capture` attribute — the native camera UI, its permissions, its quality.
     On a desktop browser, which ignores `capture`, it opens a live webcam
     preview instead and snaps a frame to a JPEG.
   - Upload: the plain file picker, for a photo already on the device.

   Either path hands the runner the same `File`, so compression, upload and
   the stored URL are unchanged.
   ============================================ */

interface PhotoCaptureProps {
    onFile: (file: File) => void;
    onRemove?: () => void;
    isRemoving?: boolean;
    disabled?: boolean;
    hasPhoto?: boolean;
    /** Names the thing being photographed in the dialog's title. */
    label?: string;
}

/** Touch devices get the native camera; the mouse-and-webcam desktop gets the dialog. */
function prefersNativeCamera(): boolean {
    if (typeof navigator === "undefined") return true;
    return navigator.maxTouchPoints > 0 || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function PhotoCapture({ onFile, onRemove, isRemoving, disabled, hasPhoto, label }: PhotoCaptureProps) {
    const captureRef = React.useRef<HTMLInputElement>(null);
    const uploadRef = React.useRef<HTMLInputElement>(null);
    const [webcamOpen, setWebcamOpen] = React.useState(false);

    const pick = (input: HTMLInputElement | null, e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) onFile(file);
        // Cleared so re-picking the same file fires change again.
        if (input) input.value = "";
    };

    const takePhoto = () => {
        if (prefersNativeCamera() || !navigator.mediaDevices?.getUserMedia) {
            captureRef.current?.click();
        } else {
            setWebcamOpen(true);
        }
    };

    const buttonClass =
        "flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 text-[11px] font-bold transition-all sm:h-9";

    return (
        <>
            <input
                ref={captureRef}
                type="file"
                accept="image/*"
                // The camera, not the library. Ignored by desktop browsers,
                // which is why those get the webcam dialog instead.
                capture="environment"
                className="hidden"
                onChange={e => pick(captureRef.current, e)}
            />
            <input
                ref={uploadRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={e => pick(uploadRef.current, e)}
            />

            <div className="flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    disabled={disabled || isRemoving}
                    onClick={takePhoto}
                    className={cn(
                        buttonClass,
                        "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/60 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]",
                        (disabled || isRemoving) && "cursor-not-allowed opacity-60"
                    )}
                >
                    <Camera size={14} aria-hidden="true" />
                    {hasPhoto ? "Retake photo" : "Take photo"}
                </button>
                <button
                    type="button"
                    disabled={disabled || isRemoving}
                    onClick={() => uploadRef.current?.click()}
                    className={cn(
                        buttonClass,
                        "border-dashed border-slate-250 text-slate-550 hover:border-[hsl(var(--brand))]/40 hover:text-[hsl(var(--brand))]",
                        (disabled || isRemoving) && "cursor-not-allowed opacity-60"
                    )}
                >
                    <Upload size={14} aria-hidden="true" />
                    {hasPhoto ? "Replace from device" : "Upload"}
                </button>
                {hasPhoto && onRemove && (
                    <button
                        type="button"
                        disabled={disabled || isRemoving}
                        onClick={onRemove}
                        className={cn(
                            buttonClass,
                            "border-rose-200 bg-rose-50/60 text-rose-600 hover:bg-rose-100 hover:text-rose-700 hover:border-rose-300",
                            (disabled || isRemoving) && "cursor-not-allowed opacity-60"
                        )}
                    >
                        {isRemoving ? (
                            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                        ) : (
                            <Trash2 size={14} aria-hidden="true" />
                        )}
                        Remove photo
                    </button>
                )}
            </div>

            {webcamOpen && (
                <WebcamDialog
                    label={label}
                    onClose={() => setWebcamOpen(false)}
                    onCaptured={file => { setWebcamOpen(false); onFile(file); }}
                    // No camera, or permission refused: fall back to whatever
                    // the browser's own picker can do rather than a dead end.
                    onUnavailable={() => { setWebcamOpen(false); captureRef.current?.click(); }}
                />
            )}
        </>
    );
}

/* ── Desktop webcam ─────────────────────────────────────── */

interface WebcamDialogProps {
    label?: string;
    onClose: () => void;
    onCaptured: (file: File) => void;
    onUnavailable: () => void;
}

function WebcamDialog({ label, onClose, onCaptured, onUnavailable }: WebcamDialogProps) {
    const videoRef = React.useRef<HTMLVideoElement>(null);
    const streamRef = React.useRef<MediaStream | null>(null);
    const [status, setStatus] = React.useState<"starting" | "live" | "error">("starting");
    const [error, setError] = React.useState<string | null>(null);
    /** A frame has been snapped and is being reviewed. */
    const [shot, setShot] = React.useState<{ url: string; file: File } | null>(null);

    const stop = React.useCallback(() => {
        streamRef.current?.getTracks().forEach(t => t.stop());
        streamRef.current = null;
    }, []);

    React.useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
                    audio: false,
                });
                if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }
                streamRef.current = stream;
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    await videoRef.current.play().catch(() => undefined);
                }
                setStatus("live");
            } catch (err) {
                const name = (err as { name?: string })?.name;
                setError(
                    name === "NotAllowedError"
                        ? "Camera access was refused. Allow the camera in your browser, or upload a photo instead."
                        : name === "NotFoundError"
                            ? "No camera was found on this device."
                            : "The camera could not be started."
                );
                setStatus("error");
            }
        })();
        return () => { cancelled = true; stop(); };
    }, [stop]);

    React.useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

    const snap = () => {
        const video = videoRef.current;
        if (!video || video.videoWidth === 0) return;
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d")?.drawImage(video, 0, 0);
        canvas.toBlob(blob => {
            if (!blob) return;
            const file = new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" });
            setShot({ url: URL.createObjectURL(blob), file });
        }, "image/jpeg", 0.92);
    };

    return (
        <Dialog open onOpenChange={open => { if (!open) { stop(); onClose(); } }}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                <DialogHeader className="border-b border-[hsl(var(--border))]/40">
                    <DialogTitle>{shot ? "Use this photo?" : "Take a photo"}</DialogTitle>
                    <DialogDescription>
                        {label ? `For ${label}. ` : ""}
                        {shot ? "Retake if it is blurry or the reading is not in frame." : "Line up the reading and press Capture."}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-3">
                    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
                        {/* The live view stays mounted behind the still, so Retake
                            is instant and the camera is never re-requested. */}
                        <video
                            ref={videoRef}
                            autoPlay
                            playsInline
                            muted
                            className={cn("h-full w-full object-cover", shot && "invisible")}
                        />
                        {shot && (
                            <img src={shot.url} alt="Captured photo" className="absolute inset-0 h-full w-full object-cover" />
                        )}
                        {status === "starting" && (
                            <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white/80">
                                <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Starting camera…
                            </div>
                        )}
                        {status === "error" && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-white">
                                <AlertTriangle size={20} className="text-[hsl(var(--warning))]" aria-hidden="true" />
                                <p>{error}</p>
                            </div>
                        )}
                    </div>
                </DialogBody>

                <DialogFooter>
                    <Button variant="outline" onClick={() => { stop(); onClose(); }}>Cancel</Button>
                    {status === "error" ? (
                        <Button onClick={() => { stop(); onUnavailable(); }}>
                            <Upload size={16} aria-hidden="true" /> Upload instead
                        </Button>
                    ) : shot ? (
                        <>
                            <Button variant="outline" onClick={() => setShot(null)}>
                                <RefreshCcw size={16} aria-hidden="true" /> Retake
                            </Button>
                            <Button onClick={() => { stop(); onCaptured(shot.file); }}>
                                <Check size={16} aria-hidden="true" /> Use photo
                            </Button>
                        </>
                    ) : (
                        <Button onClick={snap} disabled={status !== "live"}>
                            <Camera size={16} aria-hidden="true" /> Capture
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
