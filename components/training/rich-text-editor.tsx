"use client";

import * as React from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import {
    Bold, Italic, Underline as UnderlineIcon, Heading2, Heading3, List, ListOrdered, Quote,
    Link2, ImagePlus, Undo2, Redo2, Loader2, Minus,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiUpload } from "@/lib/api-client";
import { isRichText, looksLikeList, plainToHtml } from "@/lib/training-rich-text";

/* ============================================
   RichTextEditor — training guides and notes (2026-11-18)

   Headings, bold, italic, underline, lists, quotes, links and images. Pasting
   from ChatGPT keeps its formatting: ChatGPT copies HTML (lists, bold,
   headings, emoji), which the editor reads as-is. Text that arrives without
   its formatting but with "-", "•" or "1." lines is turned into real lists.

   Images are uploaded (/api/training/media) and stored as links — from the
   toolbar, or by pasting or dropping an image into the text.

   The value is HTML. It is cleaned again on the server before it is saved
   (lib/training-html.ts), so this editor is not the safety boundary.
   ============================================ */

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

async function uploadImage(file: File): Promise<string> {
    if (!IMAGE_TYPES.includes(file.type)) throw new Error("Images must be JPEG, PNG, WebP or GIF.");
    if (file.size > 5 * 1024 * 1024) throw new Error("Images must be 5 MB or smaller.");
    const form = new FormData();
    form.append("file", file);
    const { url } = await apiUpload<{ url: string }>("/training/media", form);
    return url;
}

function ToolButton({
    onClick, active, disabled, label, children,
}: {
    onClick: () => void;
    active?: boolean;
    disabled?: boolean;
    label: string;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            onMouseDown={e => e.preventDefault()} // keep the editor's selection
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            aria-pressed={active}
            title={label}
            className={cn(
                "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/20",
                "disabled:pointer-events-none disabled:opacity-40",
                active
                    ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
            )}
        >
            {children}
        </button>
    );
}

const Divider = () => <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-[hsl(var(--border))]" />;

export function RichTextEditor({
    id,
    value,
    onChange,
    placeholder,
    minHeight = "10rem",
    ariaLabelledBy,
}: {
    id?: string;
    /** HTML, or older plain text (opened as paragraphs and lists). */
    value: string;
    onChange: (html: string) => void;
    placeholder?: string;
    minHeight?: string;
    ariaLabelledBy?: string;
}) {
    const [uploading, setUploading] = React.useState(0);
    const fileRef = React.useRef<HTMLInputElement>(null);
    const editorRef = React.useRef<Editor | null>(null);

    const insertImages = React.useCallback(async (files: File[], at?: number) => {
        const images = files.filter(f => f.type.startsWith("image/"));
        if (!images.length) return false;
        for (const file of images) {
            setUploading(n => n + 1);
            try {
                const src = await uploadImage(file);
                const editor = editorRef.current;
                if (!editor) continue;
                const chain = editor.chain().focus();
                (at !== undefined ? chain.insertContentAt(at, { type: "image", attrs: { src, alt: file.name.replace(/\.[^.]+$/, "") } }) : chain.setImage({ src, alt: file.name.replace(/\.[^.]+$/, "") })).run();
            } catch (err) {
                toast.error(err instanceof Error ? err.message : "The image could not be added.");
            } finally {
                setUploading(n => n - 1);
            }
        }
        return true;
    }, []);

    const editor = useEditor({
        immediatelyRender: false,
        shouldRerenderOnTransaction: true,
        extensions: [
            StarterKit.configure({
                heading: { levels: [2, 3] },
                link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
            }),
            Image.configure({ inline: false, allowBase64: false }),
        ],
        content: isRichText(value) ? value : plainToHtml(value),
        editorProps: {
            attributes: {
                ...(id ? { id } : {}),
                ...(ariaLabelledBy ? { "aria-labelledby": ariaLabelledBy } : {}),
                role: "textbox",
                "aria-multiline": "true",
                class: "rich-text min-h-[var(--rte-min)] px-3 py-2.5 text-base md:text-sm focus:outline-none",
                ...(placeholder ? { "data-placeholder": placeholder } : {}),
            },
            handlePaste: (_view, event) => {
                const data = event.clipboardData;
                if (!data) return false;
                const files = Array.from(data.files ?? []);
                if (files.some(f => f.type.startsWith("image/"))) {
                    void insertImages(files);
                    return true;
                }
                // Formatted paste (ChatGPT, Docs, web pages): let the editor read the HTML.
                if (data.getData("text/html")) return false;
                const text = data.getData("text/plain");
                if (text && looksLikeList(text)) {
                    editorRef.current?.chain().focus().insertContent(plainToHtml(text)).run();
                    return true;
                }
                return false;
            },
            handleDrop: (view, event, _slice, moved) => {
                if (moved) return false;
                const files = Array.from(event.dataTransfer?.files ?? []);
                if (!files.some(f => f.type.startsWith("image/"))) return false;
                event.preventDefault();
                const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
                void insertImages(files, pos);
                return true;
            },
        },
        onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
    });

    React.useEffect(() => {
        editorRef.current = editor;
    }, [editor]);

    const setLink = () => {
        if (!editor) return;
        const previous = editor.getAttributes("link").href as string | undefined;
        const raw = window.prompt("Link address (leave empty to remove the link)", previous ?? "https://");
        if (raw === null) return;
        const href = raw.trim();
        if (!href || href === "https://") {
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
            return;
        }
        editor.chain().focus().extendMarkRange("link").setLink({ href: /^(https?:|mailto:|tel:)/i.test(href) ? href : `https://${href}` }).run();
    };

    const empty = !editor || editor.isEmpty;

    return (
        <div
            // min-w-0: inside a grid or flex column the toolbar's row of
            // buttons would otherwise set the width and push past a phone screen.
            className="w-full min-w-0 rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] transition-colors focus-within:border-[hsl(var(--brand))] focus-within:ring-2 focus-within:ring-[hsl(var(--ring))]/20"
            style={{ ["--rte-min" as string]: minHeight }}
        >
            <div
                role="toolbar"
                aria-label="Formatting"
                className="flex items-center gap-0.5 overflow-x-auto border-b border-[hsl(var(--border))] px-1.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
                <ToolButton label="Bold" active={editor?.isActive("bold")} onClick={() => editor?.chain().focus().toggleBold().run()}><Bold size={16} /></ToolButton>
                <ToolButton label="Italic" active={editor?.isActive("italic")} onClick={() => editor?.chain().focus().toggleItalic().run()}><Italic size={16} /></ToolButton>
                <ToolButton label="Underline" active={editor?.isActive("underline")} onClick={() => editor?.chain().focus().toggleUnderline().run()}><UnderlineIcon size={16} /></ToolButton>
                <Divider />
                <ToolButton label="Heading" active={editor?.isActive("heading", { level: 2 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={16} /></ToolButton>
                <ToolButton label="Subheading" active={editor?.isActive("heading", { level: 3 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 size={16} /></ToolButton>
                <Divider />
                <ToolButton label="Bulleted list" active={editor?.isActive("bulletList")} onClick={() => editor?.chain().focus().toggleBulletList().run()}><List size={16} /></ToolButton>
                <ToolButton label="Numbered list" active={editor?.isActive("orderedList")} onClick={() => editor?.chain().focus().toggleOrderedList().run()}><ListOrdered size={16} /></ToolButton>
                <ToolButton label="Quote" active={editor?.isActive("blockquote")} onClick={() => editor?.chain().focus().toggleBlockquote().run()}><Quote size={16} /></ToolButton>
                <ToolButton label="Divider line" onClick={() => editor?.chain().focus().setHorizontalRule().run()}><Minus size={16} /></ToolButton>
                <Divider />
                <ToolButton label="Link" active={editor?.isActive("link")} onClick={setLink}><Link2 size={16} /></ToolButton>
                <ToolButton label={uploading ? "Uploading image…" : "Add image"} disabled={uploading > 0} onClick={() => fileRef.current?.click()}>
                    {uploading ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}
                </ToolButton>
                <Divider />
                <ToolButton label="Undo" disabled={!editor?.can().undo()} onClick={() => editor?.chain().focus().undo().run()}><Undo2 size={16} /></ToolButton>
                <ToolButton label="Redo" disabled={!editor?.can().redo()} onClick={() => editor?.chain().focus().redo().run()}><Redo2 size={16} /></ToolButton>
                <input
                    ref={fileRef}
                    type="file"
                    accept={IMAGE_TYPES.join(",")}
                    multiple
                    className="hidden"
                    onChange={e => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        void insertImages(files);
                    }}
                />
            </div>

            <div className="relative max-h-[60vh] overflow-y-auto">
                {empty && placeholder && (
                    <p aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 text-base text-[hsl(var(--muted-foreground))] md:text-sm">
                        {placeholder}
                    </p>
                )}
                <EditorContent editor={editor} />
            </div>
        </div>
    );
}
