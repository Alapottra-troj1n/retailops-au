"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * A single-line-looking field that grows to fit what is typed.
 *
 * For inline-editable titles — a checklist task's name — where an `<input>`
 * clips anything longer than the box. On a phone that box is ~200px, so
 * "Check the cool room temperature and record it on the sheet" showed as
 * "Check the cool room tem" with no way to read the rest short of tapping
 * in and scrolling the caret. A textarea wraps; this one also sizes itself
 * to its content so it never shows a scrollbar or an empty second line.
 *
 * Enter commits (blurs) rather than inserting a newline, matching the input
 * it replaces: these are names, not paragraphs. Shift+Enter still breaks a
 * line for the rare case that wants one.
 */
export const AutoTextarea = React.forwardRef<
    HTMLTextAreaElement,
    React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(function AutoTextarea({ className, onInput, onKeyDown, rows = 1, ...props }, ref) {
    const innerRef = React.useRef<HTMLTextAreaElement | null>(null);

    const fit = React.useCallback((el: HTMLTextAreaElement | null) => {
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
    }, []);

    // Fit on mount and whenever the value arrives from outside (a rename
    // saved elsewhere, a template switch).
    React.useLayoutEffect(() => { fit(innerRef.current); }, [fit, props.value, props.defaultValue]);

    // And whenever the box changes width: a phone turning sideways, a sidebar
    // opening. The same text needs a different number of lines, and a height
    // measured at the old width would clip or leave a gap.
    React.useEffect(() => {
        const el = innerRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        let lastWidth = el.clientWidth;
        const observer = new ResizeObserver(() => {
            if (el.clientWidth !== lastWidth) {
                lastWidth = el.clientWidth;
                fit(el);
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [fit]);

    return (
        <textarea
            ref={el => {
                innerRef.current = el;
                if (typeof ref === "function") ref(el);
                else if (ref) ref.current = el;
            }}
            rows={rows}
            onInput={e => { fit(e.currentTarget); onInput?.(e); }}
            onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    e.currentTarget.blur();
                }
                onKeyDown?.(e);
            }}
            className={cn(
                "block w-full resize-none overflow-hidden break-words whitespace-pre-wrap",
                className
            )}
            {...props}
        />
    );
});
