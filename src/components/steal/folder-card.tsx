"use client";

import { useId, useMemo } from "react";
import { resolveCollectionColor } from "@/lib/colors";
import type { Collection, SavedItem } from "@/lib/types";
import { FolderGlyph } from "./icons";

export function FolderCard({
  collection,
  items,
  flipLip,
  onClick,
}: {
  collection: Collection;
  items: SavedItem[];
  flipLip: boolean;
  onClick: () => void;
}) {
  const color = resolveCollectionColor(collection);
  const uid = useId().replace(/:/g, "");

  const previews = useMemo(() => {
    const cards: { id: string; src?: string; label: string }[] = [];
    for (const it of items) {
      const img = it.attachments?.find(
        (a) => a.kind === "image" && a.previewUrl,
      );
      cards.push({
        id: img ? `${it.id}-${img.id}` : it.id,
        src: img?.previewUrl,
        label: it.title,
      });
      if (cards.length >= 3) break;
    }
    return cards;
  }, [items]);

  const triples = [
    {
      left: "8%",
      top: "4px",
      rot: "-9deg",
      hover: "group-hover:-translate-y-2 group-hover:-rotate-12",
    },
    {
      left: "31%",
      top: "0px",
      rot: "2deg",
      hover: "group-hover:-translate-y-3 group-hover:rotate-1",
    },
    {
      left: "54%",
      top: "6px",
      rot: "10deg",
      hover: "group-hover:-translate-y-1.5 group-hover:rotate-14",
    },
  ];

  const frontPath = flipLip
    ? "M0 12 Q0 0 12 0 H74 Q86 0 94 7 L99 12 Q107 20 118 20 H168 Q180 20 180 32 V80 Q180 92 168 92 H12 Q0 92 0 80 Z"
    : "M0 32 Q0 20 12 20 H62 Q73 20 81 12 L86 7 Q94 0 106 0 H168 Q180 0 180 12 V80 Q180 92 168 92 H12 Q0 92 0 80 Z";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${collection.name}, ${items.length} ${items.length === 1 ? "item" : "items"}`}
      className="group relative flex h-[156px] w-full flex-col justify-end rounded-[22px] text-left transition-transform duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/35 focus-visible:ring-offset-2 focus-visible:ring-offset-[#f6f2ea]"
    >
      <svg
        viewBox="0 0 180 126"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[126px] w-full"
      >
        <path
          d={
            flipLip
              ? "M0 24 Q0 12 12 12 H112 Q122 12 128 19 L132 24 Q138 30 148 30 H168 Q180 30 180 42 V114 Q180 126 168 126 H12 Q0 126 0 114 Z"
              : "M0 22 Q0 10 12 10 H56 Q65 10 71 17 L76 23 Q82 29 92 29 H168 Q180 29 180 41 V114 Q180 126 168 126 H12 Q0 126 0 114 Z"
          }
          fill={color.back}
        />
      </svg>

      {previews.length > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-2.5 top-[14px] bottom-[34px]"
        >
          {previews.map((card, idx) => {
            const pos =
              previews.length === 1
                ? {
                    left: "26%",
                    top: "2px",
                    rot: "-2deg",
                    hover: "group-hover:-translate-y-2.5 group-hover:rotate-0",
                  }
                : previews.length === 2
                  ? idx === 0
                    ? {
                        left: "14%",
                        top: "4px",
                        rot: "-8deg",
                        hover:
                          "group-hover:-translate-y-2 group-hover:-rotate-11",
                      }
                    : {
                        left: "44%",
                        top: "2px",
                        rot: "8deg",
                        hover:
                          "group-hover:-translate-y-2.5 group-hover:rotate-11",
                      }
                  : triples[idx];

            return (
              <div
                key={card.id}
                className={`absolute h-[68px] w-[54px] overflow-hidden rounded-[10px] border border-white/85 bg-white shadow-[0_6px_14px_-6px_rgba(24,20,14,0.34)] transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${pos.hover}`}
                style={{
                  left: pos.left,
                  top: pos.top,
                  transform: `rotate(${pos.rot})`,
                }}
              >
                {card.src ? (
                  <img
                    src={card.src}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full flex-col gap-1.5 bg-[#fffdf8] p-1.5 pt-2">
                    <div className="space-y-1">
                      <span className="block h-1 w-6 rounded-full bg-[#181614]/22" />
                      <span className="block h-1 w-8 rounded-full bg-[#181614]/12" />
                    </div>
                    <p className="line-clamp-2 text-[7.5px] font-semibold leading-tight text-[#181614]/75">
                      {card.label}
                    </p>
                  </div>
                )}
                {idx === previews.length - 1 && (
                  <svg
                    viewBox="0 0 18 18"
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-0 h-4 w-4"
                  >
                    <path d="M0 0 H18 V18 Z" fill="rgba(246,242,234,0.96)" />
                    <path
                      d="M0 0 L18 18 L0 18 Z"
                      fill="rgba(255,255,255,0.82)"
                      style={{
                        filter:
                          "drop-shadow(-1px 1px 1.5px rgba(24,20,14,0.22))",
                      }}
                    />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="relative z-10 h-[92px] w-full drop-shadow-[0_8px_18px_rgba(24,20,14,0.12)]">
        <svg
          viewBox="0 0 180 92"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id={`fg-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#181614" stopOpacity="0.04" />
            </linearGradient>
          </defs>
          <path d={frontPath} fill={color.front} />
          <path d={frontPath} fill={`url(#fg-${uid})`} />
        </svg>

        <div className="relative flex h-full items-end justify-between gap-2 px-3.5 pb-3.5">
          <div className="min-w-0">
            <p
              className="truncate text-[14.5px] font-semibold leading-tight tracking-tight"
              style={{ color: color.textInk }}
            >
              {collection.name}
            </p>
            <p
              className="mt-0.5 text-[11.5px] font-medium tabular-nums"
              style={{ color: color.subInk }}
            >
              {items.length} {items.length === 1 ? "item" : "items"}
            </p>
          </div>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/80 border-b-2 border-b-black/15 bg-white/95 shadow-[0_3px_8px_-2px_rgba(24,20,14,0.22)] transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:scale-106">
            <FolderGlyph
              icon={collection.icon}
              className="h-4 w-4"
              color={color.badgeInk}
            />
          </span>
        </div>
      </div>
    </button>
  );
}
