"use client";

import { ChevronRight, Files, Mic } from "lucide-react";
import type React from "react";
import { resolveCollectionColor } from "@/lib/colors";
import { formatTimer } from "@/lib/items";
import type { Collection, SavedItem } from "@/lib/types";
import { KindGlyph } from "./icons";

export function ItemCard({
  item,
  layout,
  collection,
  hideCollectionPill,
  isFlash,
  selecting,
  selectedIndex,
  onPress,
  onPointerDown,
  onPointerMove,
  onPointerUpOrCancel,
  onContextMenu,
}: {
  item: SavedItem;
  layout: "rail" | "list";
  collection?: Collection;
  hideCollectionPill?: boolean;
  isFlash?: boolean;
  selecting: boolean;
  selectedIndex: number;
  onPress: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUpOrCancel: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const images =
    item.attachments?.filter((a) => a.kind === "image" && a.previewUrl) ?? [];
  const extraFiles =
    item.attachments?.filter((a) => a.kind === "file").length ?? 0;
  const colDot = resolveCollectionColor(collection).dot;
  const hasStrip =
    images.length > 0 || Boolean(item.voiceMemo) || extraFiles > 0;
  const isSelected = selectedIndex >= 0;

  return (
    <article
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUpOrCancel}
      onPointerCancel={onPointerUpOrCancel}
      onPointerLeave={onPointerUpOrCancel}
      onContextMenu={onContextMenu}
      className={`relative select-none rounded-[20px] border p-3.5 transition-all duration-150 ${
        isSelected
          ? "border-[#181614] border-b-[2.5px] border-b-black bg-[#fdf9ee] ring-2 ring-[#d6b22d]/65 shadow-[0_6px_16px_-10px_rgba(24,20,14,0.28)]"
          : "border-[#e8e1d4] border-b-[2.5px] border-b-[#dcd2c0] bg-white/95 shadow-[0_6px_16px_-12px_rgba(24,20,14,0.2)] hover:border-[#d3c8b4] active:translate-y-[1px] active:border-b"
      } ${
        layout === "rail"
          ? "w-[228px] shrink-0 snap-start sm:w-[244px]"
          : "w-full"
      } ${isFlash ? "steal-flash-card" : ""}`}
    >
      {selecting && (
        <span
          aria-hidden="true"
          className={`steal-pop absolute top-2.5 right-2.5 z-10 flex h-6 min-w-[24px] items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums shadow-[0_3px_8px_-2px_rgba(24,20,14,0.28)] ${
            isSelected
              ? "border border-[#181614] border-b-2 border-b-black bg-[#1b1a17] text-[#ffd428]"
              : "border border-[#cfc4b0] border-b-2 border-b-[#b8ab94] bg-white text-transparent"
          }`}
        >
          {isSelected ? selectedIndex + 1 : ""}
        </span>
      )}
      <button
        type="button"
        aria-pressed={selecting ? isSelected : undefined}
        onClick={onPress}
        className="flex h-full w-full flex-col justify-between rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
      >
        <div>
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#6a6359]">
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <KindGlyph
                kind={item.kind}
                className="h-3.5 w-3.5 shrink-0 text-[#5b554c]"
              />
              <span className={`truncate ${item.domain ? "" : "capitalize"}`}>
                {item.domain || item.kind}
              </span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{item.createdAt}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              {item.status === "queued" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#f6e8ae]/75 px-1.5 py-0.5 text-[10px] font-medium text-[#5c4e19]">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#b7941a]" />
                  Queued
                </span>
              )}
              {item.status === "failed" && (
                <span className="inline-flex items-center rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-800">
                  Failed
                </span>
              )}
              {layout === "rail" && collection ? (
                <span
                  title={collection.name}
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: colDot }}
                >
                  <span className="sr-only">In {collection.name}</span>
                </span>
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[#8c8477]" />
              )}
            </span>
          </div>

          <h3 className="mt-1.5 line-clamp-1 text-[14.5px] font-semibold leading-snug text-[#181614]">
            {item.title}
          </h3>
          {item.note && (
            <p className="mt-0.5 line-clamp-1 text-[12.5px] text-[#5e574c]">
              {item.note}
            </p>
          )}
        </div>

        {!hasStrip && item.status === "queued" && (
          <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
            <span className="h-7 w-12 animate-pulse rounded-lg bg-[#f0e9db]" />
            <span className="h-2.5 flex-1 animate-pulse rounded-full bg-[#f4eee2]" />
          </div>
        )}

        {hasStrip && (
          <div className="mt-2.5 flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1 overflow-hidden">
              {images.slice(0, layout === "rail" ? 2 : 4).map((img) => (
                <img
                  key={img.id}
                  src={img.previewUrl}
                  alt=""
                  className={`${
                    layout === "rail" ? "h-8 w-10" : "h-9 w-12"
                  } shrink-0 rounded-lg border border-[#e8e1d4] bg-[#f4efe6] object-cover`}
                />
              ))}
              {images.length > (layout === "rail" ? 2 : 4) && (
                <span className="flex h-8 shrink-0 items-center justify-center rounded-lg border border-[#e8e1d4] bg-[#faf7f1] px-1.5 text-[10px] font-semibold text-[#5c554a] tabular-nums">
                  +{images.length - (layout === "rail" ? 2 : 4)}
                </span>
              )}
              {item.voiceMemo && (
                <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[#e6dfd1] bg-[#faf7f1] px-2 text-[10.5px] font-medium text-[#4a443b] tabular-nums">
                  <Mic className="h-3 w-3 text-[#6a6359]" />
                  {formatTimer(item.voiceMemo.durationSec)}
                </span>
              )}
              {extraFiles > 0 && (
                <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[#e6dfd1] bg-[#faf7f1] px-2 text-[10.5px] font-medium text-[#4a443b]">
                  <Files className="h-3 w-3 text-[#6a6359]" />
                  {extraFiles}
                </span>
              )}
            </div>

            {layout === "list" && !hideCollectionPill && collection && (
              <span className="inline-flex max-w-[100px] shrink-0 items-center gap-1 rounded-full border border-[#ece5d7] bg-[#faf7f1] px-2 py-0.5 text-[10px] font-medium text-[#4a443b]">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: colDot }}
                />
                <span className="truncate">{collection.name}</span>
              </span>
            )}
          </div>
        )}
      </button>
    </article>
  );
}
