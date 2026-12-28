"use client";

import { Check, Palette, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  FOLDER_COLORS,
  hexToSpectrumXY,
  PICKABLE_COLORS,
  resolveCollectionColor,
  xyToSpectrumHex,
} from "@/lib/colors";
import type { FolderColorId, FolderIconId } from "@/lib/types";
import { FolderGlyph } from "./icons";
import { TACTILE_LIGHT } from "./tactile";

export function SpectrumColorPicker({
  colorId,
  customHex,
  onSelectPreset,
  onSelectCustomHex,
  previewName = "New",
  previewIcon = "Compass",
  defaultOpen = false,
}: {
  colorId: FolderColorId;
  customHex?: string;
  onSelectPreset: (id: FolderColorId) => void;
  onSelectCustomHex: (hex: string) => void;
  previewName?: string;
  previewIcon?: FolderIconId;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const draggingRef = useRef(false);
  const padRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const isCustom = Boolean(customHex);
  const activeHex = customHex ?? FOLDER_COLORS[colorId].front;
  const thumb = hexToSpectrumXY(activeHex);
  const liveTheme = resolveCollectionColor({ colorId, customHex: activeHex });

  const pickAt = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = (clientX - r.left) / Math.max(1, r.width);
    const y = (clientY - r.top) / Math.max(1, r.height);
    onSelectCustomHex(xyToSpectrumHex(x, y));
  };

  const copyHex = async () => {
    try {
      await navigator.clipboard?.writeText(activeHex.toUpperCase());
      setCopied(true);
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1100);
    } catch {
      // Ignore blocked clipboard.
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2.5 px-0.5 py-0.5">
        {PICKABLE_COLORS.map((cid) => {
          const active = !isCustom && colorId === cid;
          return (
            <button
              key={cid}
              type="button"
              onClick={() => {
                onSelectPreset(cid);
                setOpen(false);
              }}
              aria-label={`Color ${FOLDER_COLORS[cid].label}`}
              aria-pressed={active}
              className="group flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614] focus-visible:ring-offset-2"
            >
              <span
                aria-hidden="true"
                className={`h-7 w-7 rounded-full border border-black/10 border-b-2 border-b-black/20 shadow-[0_2px_5px_rgba(24,20,14,0.16)] transition-transform duration-150 ${
                  active
                    ? "scale-105 ring-2 ring-[#181614] ring-offset-2"
                    : "group-hover:-translate-y-0.5 group-hover:scale-105"
                }`}
                style={{ backgroundColor: FOLDER_COLORS[cid].front }}
              />
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-pressed={isCustom}
          aria-label={
            isCustom
              ? `Custom color ${activeHex.toUpperCase()}`
              : "Custom color spectrum"
          }
          className="group flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614] focus-visible:ring-offset-2"
        >
          <span
            aria-hidden="true"
            className={`flex h-7 w-7 items-center justify-center rounded-full border border-black/15 border-b-2 border-b-black/25 p-0 shadow-[0_2px_6px_rgba(24,20,14,0.18)] transition-transform duration-150 ${
              isCustom
                ? "scale-105 ring-2 ring-[#181614] ring-offset-2"
                : "group-hover:-translate-y-0.5 group-hover:scale-105"
            }`}
            style={{
              background: isCustom
                ? activeHex
                : "conic-gradient(from 90deg, #ff6b6b, #ffd428, #48d292, #4dabf7, #b197fc, #ff6b9d, #ff6b6b)",
            }}
          >
            {isCustom ? (
              <Palette
                className="h-3.5 w-3.5 shrink-0"
                strokeWidth={2.3}
                style={{ color: liveTheme.textInk }}
              />
            ) : open ? (
              <X
                className="h-3.5 w-3.5 shrink-0 text-white"
                strokeWidth={2.8}
                style={{
                  filter: "drop-shadow(0 1px 1.5px rgba(0,0,0,0.45))",
                }}
              />
            ) : (
              <Plus
                className="h-3.5 w-3.5 shrink-0 text-white"
                strokeWidth={2.8}
                style={{
                  filter: "drop-shadow(0 1px 1.5px rgba(0,0,0,0.45))",
                }}
              />
            )}
          </span>
        </button>
      </div>

      {open && (
        <div className="steal-pop rounded-[20px] border border-[#e6dfd1] bg-[#faf7f1] p-2.5 shadow-[0_8px_22px_-14px_rgba(24,20,14,0.22)]">
          <div
            ref={padRef}
            role="slider"
            tabIndex={0}
            aria-label="Color spectrum pad"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(thumb.x * 100)}
            aria-valuetext={activeHex}
            onPointerDown={(e) => {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Synthetic/unsupported pointer capture.
              }
              draggingRef.current = true;
              setDragging(true);
              pickAt(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              pickAt(e.clientX, e.clientY);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
              setDragging(false);
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
              setDragging(false);
            }}
            onKeyDown={(e) => {
              const step = 0.04;
              if (e.key === "ArrowRight") {
                e.preventDefault();
                onSelectCustomHex(xyToSpectrumHex(thumb.x + step, thumb.y));
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                onSelectCustomHex(xyToSpectrumHex(thumb.x - step, thumb.y));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                onSelectCustomHex(xyToSpectrumHex(thumb.x, thumb.y - step));
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                onSelectCustomHex(xyToSpectrumHex(thumb.x, thumb.y + step));
              }
            }}
            className="relative h-32 w-full cursor-crosshair touch-none rounded-[14px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614] focus-visible:ring-offset-2"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 overflow-hidden rounded-[14px] border border-black/10 shadow-inner"
              style={{
                backgroundImage:
                  "linear-gradient(to bottom, rgba(255,255,255,0.68) 0%, rgba(255,255,255,0) 50%, rgba(18,16,14,0.52) 100%), linear-gradient(to right, hsl(0,86%,58%), hsl(60,86%,58%), hsl(120,86%,58%), hsl(180,86%,58%), hsl(240,86%,58%), hsl(300,86%,58%), hsl(360,86%,58%))",
              }}
            />
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute z-10 -translate-x-1/2 rounded-full border-[3px] border-white shadow-[0_4px_12px_rgba(24,20,14,0.38)] transition-[width,height,transform] duration-75 ${
                dragging
                  ? "h-8 w-8 -translate-y-[135%] scale-105"
                  : "h-5 w-5 -translate-y-1/2"
              }`}
              style={{
                left: `${thumb.x * 100}%`,
                top: `${thumb.y * 100}%`,
                backgroundColor: activeHex,
              }}
            />
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="relative h-10 w-13 shrink-0">
                <svg
                  viewBox="0 0 60 44"
                  className="h-full w-full drop-shadow-[0_3px_6px_rgba(24,20,14,0.16)]"
                  aria-hidden="true"
                >
                  <path
                    d="M0 9 Q0 4 5 4 H20 Q23 4 25 7 L27 9 Q29 11 32 11 H55 Q60 11 60 16 V39 Q60 44 55 44 H5 Q0 44 0 39 Z"
                    fill={liveTheme.back}
                  />
                  <rect
                    x="14"
                    y="2"
                    width="26"
                    height="16"
                    rx="4"
                    fill="#ffffff"
                    transform="rotate(-6 27 10)"
                  />
                  <path
                    d="M0 21 Q0 16 5 16 H22 Q26 16 29 13 L31 11 Q33 9 37 9 H55 Q60 9 60 14 V39 Q60 44 55 44 H5 Q0 44 0 39 Z"
                    fill={liveTheme.front}
                  />
                </svg>
                <span className="absolute right-1 bottom-1 flex h-5 w-5 items-center justify-center rounded-full bg-white/95 shadow-2xs">
                  <FolderGlyph
                    icon={previewIcon}
                    className="h-3 w-3"
                    color={liveTheme.badgeInk}
                  />
                </span>
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[#181614]">
                  {previewName.trim() || "Collection"}
                </p>
                <p className="whitespace-nowrap text-[10.5px] text-[#6a6359]">
                  Drag anywhere
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void copyHex()}
              aria-label={`Copy color code ${activeHex.toUpperCase()}`}
              className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full px-2.5 font-mono text-[11px] font-semibold uppercase ${TACTILE_LIGHT}`}
            >
              <span
                className="h-3 w-3 rounded-full border border-black/15"
                style={{ backgroundColor: activeHex }}
              />
              {copied ? "Copied" : activeHex.toUpperCase()}
              {copied && <Check className="h-3 w-3 text-emerald-600" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
