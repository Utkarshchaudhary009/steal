"use client";

import {
  Check,
  ChevronRight,
  Files,
  FileText,
  ImageOff,
  Link2,
  Mic,
  Play,
} from "lucide-react";
import type React from "react";
import { useState } from "react";
import { resolveCollectionColor } from "@/lib/colors";
import { formatTimer, getAllItemUrls, getDomain } from "@/lib/items";
import type { Collection, SavedItem } from "@/lib/types";
import { KindGlyph } from "./icons";

function getFileExt(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "FILE";
  return name
    .slice(dot + 1)
    .toUpperCase()
    .slice(0, 5);
}

function GridCardCover({ item }: { item: SavedItem }) {
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  const imageAttachments =
    item.attachments?.filter((a) => a.kind === "image") ?? [];
  const images = imageAttachments.filter(
    (a) => a.previewUrl && !failedUrls[a.previewUrl],
  );
  const files = item.attachments?.filter((a) => a.kind === "file") ?? [];
  const allUrls = getAllItemUrls(item);
  const markFailed = (url: string | undefined) => {
    if (!url) return;
    setFailedUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  };

  if (
    (imageAttachments.length > 0 || item.kind === "image") &&
    images.length === 0
  ) {
    return (
      <div className="flex h-[138px] w-full flex-col items-center justify-center gap-1.5 border-b border-[#ece5d7] bg-[#f4efe6] text-[#7a7266] sm:h-[154px]">
        <ImageOff className="h-5 w-5" />
        <span className="text-[11px] font-medium">Preview unavailable</span>
      </div>
    );
  }

  if (images.length === 1) {
    const img = images[0];
    const isSvg =
      img.previewUrl?.startsWith("data:image/svg") ||
      img.name?.toLowerCase().endsWith(".svg");
    return (
      <div
        className={`relative flex h-[138px] w-full items-center justify-center overflow-hidden border-b border-[#e8e1d4] sm:h-[158px] ${
          isSvg ? "bg-[#f4efe6] p-4" : "bg-[#f4efe6]"
        }`}
      >
        <img
          src={img.previewUrl}
          alt=""
          onError={() => markFailed(img.previewUrl)}
          className={
            isSvg
              ? "max-h-full max-w-full rounded-xl object-contain shadow-xs"
              : "h-full w-full object-cover"
          }
        />
      </div>
    );
  }

  if (images.length >= 2) {
    const extra = images.length - 3;
    return (
      <div className="relative grid h-[138px] w-full grid-cols-2 grid-rows-1 gap-1.5 overflow-hidden border-b border-[#e8e1d4] bg-[#efe9dc] p-2 sm:h-[158px]">
        <img
          src={images[0].previewUrl}
          alt=""
          onError={() => markFailed(images[0].previewUrl)}
          className="h-full min-h-0 w-full rounded-xl border border-black/5 bg-white object-cover"
        />
        {images.length === 2 ? (
          <img
            src={images[1].previewUrl}
            alt=""
            onError={() => markFailed(images[1].previewUrl)}
            className="h-full min-h-0 w-full rounded-xl border border-black/5 bg-white object-cover"
          />
        ) : (
          <div className="grid h-full min-h-0 grid-rows-2 gap-1.5 overflow-hidden">
            <img
              src={images[1].previewUrl}
              alt=""
              onError={() => markFailed(images[1].previewUrl)}
              className="h-full min-h-0 w-full rounded-xl border border-black/5 bg-white object-cover"
            />
            <div className="relative h-full min-h-0 w-full overflow-hidden rounded-xl border border-black/5 bg-white">
              <img
                src={images[2].previewUrl}
                alt=""
                onError={() => markFailed(images[2].previewUrl)}
                className="h-full w-full object-cover"
              />
              {extra > 0 && (
                <span className="absolute inset-0 flex items-center justify-center bg-[#181614]/55 text-xs font-bold text-white tabular-nums backdrop-blur-[1px]">
                  +{extra}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (item.voiceMemo) {
    return (
      <div className="flex h-[138px] w-full items-center justify-center gap-3 border-b border-[#ece5d7] bg-[#f4effb] px-5 sm:h-[154px]">
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#dfd4f0] bg-white text-[#6d4ea3]">
          <Mic className="h-5 w-5" />
        </span>
        <span className="text-lg font-semibold tracking-tight text-[#47316d] tabular-nums">
          {formatTimer(item.voiceMemo.durationSec)}
        </span>
      </div>
    );
  }

  if (files.length > 0) {
    const shown = files.slice(0, 3);
    const extra = files.length - shown.length;
    return (
      <div className="flex h-[138px] w-full items-center justify-center gap-2.5 border-b border-[#e8e1d4] bg-[#efeae0] px-4 sm:h-[158px]">
        {shown.map((f, idx) => (
          <div
            key={f.id}
            className="flex h-[74px] w-[66px] flex-col items-center justify-center rounded-2xl border border-[#dcd2c0] border-b-[3px] border-b-[#c7bba3] bg-white shadow-xs"
            style={{
              transform:
                shown.length > 1
                  ? `translateY(${idx === 1 ? -5 : 2}px)`
                  : undefined,
            }}
          >
            <Files className="h-4 w-4 text-[#6a6359]" />
            <span className="mt-1 text-[10px] font-bold tracking-wider text-[#3d372f]">
              {getFileExt(f.name)}
            </span>
          </div>
        ))}
        {extra > 0 && (
          <span className="inline-flex h-8 items-center rounded-full border border-[#d5caba] bg-white/90 px-2.5 text-[11px] font-bold text-[#5c554a] tabular-nums">
            +{extra}
          </span>
        )}
      </div>
    );
  }

  if (item.kind === "note") {
    return (
      <div className="flex h-[138px] w-full items-center justify-center border-b border-[#ece5d7] bg-[#faf5e8] px-6 py-4 text-left sm:h-[154px]">
        {item.note ? (
          <p className="line-clamp-3 max-w-[38ch] text-[14px] font-medium leading-relaxed text-[#4b4335]">
            {item.note}
          </p>
        ) : (
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#e6dcc6] bg-white text-[#8a806f]">
            <FileText className="h-5 w-5" />
          </span>
        )}
      </div>
    );
  }

  if (item.kind === "video") {
    return (
      <div
        className={`flex h-[138px] w-full flex-col items-center justify-center gap-2 border-b border-[#ece5d7] sm:h-[154px] ${
          item.status === "failed" ? "bg-rose-50/70" : "bg-[#e8ecf2]"
        }`}
      >
        <span
          className={`flex h-11 w-11 items-center justify-center rounded-full shadow-xs ${
            item.status === "failed"
              ? "border border-rose-200 bg-white text-rose-700"
              : "bg-[#1b1a17] text-white"
          }`}
        >
          <Play className="ml-0.5 h-4 w-4 fill-current" />
        </span>
      </div>
    );
  }

  if (allUrls.length > 1) {
    const shown = allUrls.slice(0, 3);
    const extra = allUrls.length - shown.length;
    return (
      <div className="flex h-[138px] w-full flex-wrap items-center justify-center gap-2 border-b border-[#e8e1d4] bg-[#efeae0] px-5 sm:h-[158px]">
        {shown.map((u, idx) => (
          <span
            key={u}
            className="inline-flex max-w-[165px] items-center gap-1.5 rounded-2xl border border-[#dcd2c0] border-b-[2.5px] border-b-[#c7bba3] bg-white px-3 py-2 text-xs font-semibold text-[#2e2a24] shadow-2xs"
            style={{
              transform: `translateY(${idx === 1 ? -4 : 2}px)`,
            }}
          >
            <Link2 className="h-3.5 w-3.5 shrink-0 text-[#6a6359]" />
            <span className="truncate">{getDomain(u)}</span>
          </span>
        ))}
        {extra > 0 && (
          <span className="inline-flex h-8 items-center rounded-full border border-[#d5caba] bg-white/90 px-2.5 text-[11px] font-bold text-[#5c554a] tabular-nums">
            +{extra}
          </span>
        )}
      </div>
    );
  }

  const singleDomain = item.domain || (item.url ? getDomain(item.url) : "");
  const titleMatchesDomain =
    Boolean(singleDomain) &&
    item.title.trim().toLowerCase() === singleDomain.toLowerCase();

  return (
    <div className="flex h-[138px] w-full items-center justify-center border-b border-[#ece5d7] bg-[#f2ede3] px-5 sm:h-[154px]">
      {!singleDomain || titleMatchesDomain ? (
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#e0d6c4] bg-white text-[#6a6359]">
          <Link2 className="h-5 w-5" />
        </span>
      ) : (
        <span className="inline-flex max-w-[85%] items-center gap-2 rounded-full border border-[#e0d6c4] bg-white px-4 py-2 text-xs font-semibold text-[#2e2a24]">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-[#6a6359]" />
          <span className="truncate">{singleDomain}</span>
        </span>
      )}
    </div>
  );
}

export function ItemCard({
  item,
  layout,
  collection,
  hideCollectionPill,
  isFlash,
  selecting,
  selectedIndex,
  onPress,
  onToggleSelect,
  onPointerDown,
  onPointerMove,
  onPointerUpOrCancel,
  onContextMenu,
}: {
  item: SavedItem;
  layout: "rail" | "list" | "grid";
  collection?: Collection;
  hideCollectionPill?: boolean;
  isFlash?: boolean;
  selecting: boolean;
  selectedIndex: number;
  onPress: () => void;
  onToggleSelect?: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUpOrCancel: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const hasImageAttachment =
    item.attachments?.some((a) => a.kind === "image") ?? false;
  const images =
    item.attachments?.filter((a) => a.kind === "image" && a.previewUrl) ?? [];
  const extraFiles =
    item.attachments?.filter((a) => a.kind === "file").length ?? 0;
  const colDot = resolveCollectionColor(collection).dot;
  const hasStrip =
    images.length > 0 || Boolean(item.voiceMemo) || extraFiles > 0;
  const isSelected = selectedIndex >= 0;
  const isGrid = layout === "grid";

  return (
    <article
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUpOrCancel}
      onPointerCancel={onPointerUpOrCancel}
      onPointerLeave={onPointerUpOrCancel}
      onContextMenu={onContextMenu}
      className={`steal-card group relative select-none border transition-all duration-150 ${
        isGrid
          ? "flex flex-col overflow-hidden rounded-[22px] p-0"
          : "rounded-[20px] p-3.5"
      } ${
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
          className={`steal-pop pointer-events-none absolute top-3 right-3 z-10 flex h-6 min-w-[24px] items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums shadow-[0_3px_10px_-2px_rgba(24,20,14,0.34)] ${
            isSelected
              ? "border border-[#181614] border-b-2 border-b-black bg-[#1b1a17] text-[#ffd428]"
              : "border border-[#cfc4b0] border-b-2 border-b-[#b8ab94] bg-white/96 text-transparent"
          }`}
        >
          {isSelected ? selectedIndex + 1 : ""}
        </span>
      )}
      {!selecting && (layout === "list" || isGrid) && onToggleSelect && (
        <button
          type="button"
          aria-label={`Select ${item.title}`}
          title="Select item"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
          className="steal-card-select absolute top-3 right-3 z-10 hidden h-7 w-7 items-center justify-center rounded-full border border-[#c7bba7] border-b-2 border-b-[#b1a38b] bg-white/96 text-[#6a6359] opacity-0 shadow-[0_4px_10px_-2px_rgba(24,20,14,0.24)] transition-all duration-150 hover:scale-105 hover:border-[#181614] hover:border-b-black hover:bg-[#fdf9ee] hover:text-[#181614] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/35 group-hover:opacity-100 md:flex"
        >
          <Check className="h-3.5 w-3.5 stroke-[2.5]" />
        </button>
      )}
      <button
        type="button"
        aria-pressed={selecting ? isSelected : undefined}
        onClick={onPress}
        className={`flex h-full w-full flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#181614]/30 ${
          isGrid ? "justify-start" : "justify-between rounded-xl"
        }`}
      >
        {isGrid && <GridCardCover item={item} />}

        <div className={isGrid ? "flex flex-1 flex-col p-4" : ""}>
          <div
            className={`flex items-center justify-between gap-2 text-[11px] font-medium text-[#6a6359] ${
              selecting && !isGrid ? "pr-7" : ""
            }`}
          >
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
                <ChevronRight
                  className={`h-3.5 w-3.5 text-[#8c8477] transition-opacity ${
                    selecting && !isGrid
                      ? "opacity-0"
                      : onToggleSelect && !isGrid
                        ? "steal-card-chevron md:group-hover:opacity-0"
                        : ""
                  }`}
                />
              )}
            </span>
          </div>

          <h3
            className={`mt-1.5 line-clamp-1 font-semibold leading-snug text-[#181614] ${
              isGrid ? "text-[15.5px]" : "text-[14.5px]"
            }`}
          >
            {item.title}
          </h3>
          {item.note &&
            !(
              isGrid &&
              item.kind === "note" &&
              !hasImageAttachment &&
              !item.voiceMemo &&
              !extraFiles
            ) && (
              <p
                className={`mt-0.5 text-[#5e574c] ${
                  isGrid
                    ? "line-clamp-2 text-[13px] leading-relaxed"
                    : "line-clamp-1 text-[12.5px]"
                }`}
              >
                {item.note}
              </p>
            )}
        </div>

        {!isGrid && !hasStrip && item.status === "queued" && (
          <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
            <span className="h-7 w-12 animate-pulse rounded-lg bg-[#f0e9db]" />
            <span className="h-2.5 flex-1 animate-pulse rounded-full bg-[#f4eee2]" />
          </div>
        )}

        {!isGrid && hasStrip && (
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
