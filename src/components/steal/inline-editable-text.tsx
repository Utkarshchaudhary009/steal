"use client";

import { useCallback, useEffect, useRef } from "react";
import { INLINE_FIELD_CLASS } from "./tactile";

export function InlineEditableText({
  value,
  onChange,
  onBlur,
  placeholder,
  ariaLabel,
  className = "",
  singleLine = false,
  spellCheck = false,
  autoFocus = false,
}: {
  value: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  singleLine?: boolean;
  spellCheck?: boolean;
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const syncHeight = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  useEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [autoFocus]);

  useEffect(() => {
    const el = ref.current;
    if (!el || value.length < 0) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useEffect(() => {
    window.addEventListener("resize", syncHeight);
    return () => window.removeEventListener("resize", syncHeight);
  }, [syncHeight]);

  return (
    <textarea
      ref={ref}
      rows={1}
      dir="auto"
      value={value}
      aria-label={ariaLabel}
      placeholder={placeholder}
      spellCheck={spellCheck}
      onBlur={onBlur}
      onChange={(e) =>
        onChange(
          singleLine ? e.target.value.replace(/\n/g, "") : e.target.value,
        )
      }
      onKeyDown={(e) => {
        if (singleLine && e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.blur();
        }
      }}
      className={`-mx-1 -my-0.5 block w-full resize-none overflow-hidden px-1 py-0.5 placeholder:text-[#756d61] ${INLINE_FIELD_CLASS} ${className}`}
    />
  );
}
