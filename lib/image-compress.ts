/**
 * Shrinks a photo on the device before it is uploaded.
 *
 * A phone camera hands back 3–12 MB; the proof upload route refuses anything
 * over 5 MB and anything that is not JPEG, PNG or WebP. Scaling to at most
 * 1200px on the long edge and re-encoding as JPEG covers both, and converts
 * a HEIC from an iPhone gallery for free wherever the browser can decode it.
 *
 * The decode goes through `createImageBitmap` first, which applies the EXIF
 * rotation so a portrait photo is not stored on its side, and falls back to
 * an <img> where that API is missing or refuses the format. If neither can
 * read the file, the original is passed through when the server would accept
 * it and an error is raised when it would not — the user is told the photo
 * could not be read rather than seeing a server-side "must be JPEG" reply.
 */

const SERVER_ACCEPTS = new Set(["image/jpeg", "image/png", "image/webp"]);
const SERVER_LIMIT_BYTES = 5 * 1024 * 1024;

/** Already small and in a format the server takes: nothing to gain. */
const SKIP_BELOW_BYTES = 200 * 1024;

type Decoded = {
    source: CanvasImageSource;
    width: number;
    height: number;
    release: () => void;
};

async function decode(file: File): Promise<Decoded | null> {
    if (typeof createImageBitmap === "function") {
        try {
            const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
            return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
        } catch {
            // Some browsers decode more formats through <img> than through
            // createImageBitmap; try that before giving up.
        }
    }

    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("decode"));
            el.src = url;
        });
        return {
            source: img,
            width: img.naturalWidth,
            height: img.naturalHeight,
            release: () => URL.revokeObjectURL(url),
        };
    } catch {
        URL.revokeObjectURL(url);
        return null;
    }
}

function passThrough(file: File): File {
    if (SERVER_ACCEPTS.has(file.type) && file.size <= SERVER_LIMIT_BYTES) return file;
    throw new Error("That photo could not be read on this device. Try taking it again.");
}

function jpegName(name: string): string {
    const base = name.replace(/\.[^.]+$/, "") || `photo-${Date.now()}`;
    return `${base}.jpg`;
}

export async function compressImage(
    file: File,
    maxWidth = 1200,
    maxHeight = 1200,
    quality = 0.75
): Promise<File> {
    if (!file.type.startsWith("image/")) return file;
    if (file.size < SKIP_BELOW_BYTES && SERVER_ACCEPTS.has(file.type)) return file;

    const decoded = await decode(file);
    if (!decoded) return passThrough(file);

    try {
        if (decoded.width === 0 || decoded.height === 0) return passThrough(file);

        const scale = Math.min(1, maxWidth / decoded.width, maxHeight / decoded.height);
        const width = Math.max(1, Math.round(decoded.width * scale));
        const height = Math.max(1, Math.round(decoded.height * scale));

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return passThrough(file);

        ctx.drawImage(decoded.source, 0, 0, width, height);

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (!blob) return passThrough(file);

        return new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: Date.now() });
    } finally {
        decoded.release();
    }
}
