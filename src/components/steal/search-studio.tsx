"use client";

import { ArrowLeft, ChevronRight, X } from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import { resolveCollectionColor } from "@/lib/colors";
import { generateSparks } from "@/lib/items";
import type { Collection, ItemKind, SavedItem, SearchMatch } from "@/lib/types";
import { FolderGlyph, KindGlyph, renderHighlighted } from "./icons";
import { type MascotMood, StealMascot } from "./mascot";
import { TACTILE_DARK, TACTILE_LIGHT } from "./tactile";

export function SearchStudio({
  items,
  collections,
  collectionMap,
  itemsByCollection,
  query,
  setQuery,
  searchKind,
  setSearchKind,
  searchCursor,
  setSearchCursor,
  searchResults,
  mascotBlink,
  searchInputRef,
  onClose,
  onOpenItem,
  onOpenCollection,
  onTick,
  onHaptic,
}: {
  items: SavedItem[];
  collections: Collection[];
  collectionMap: Record<string, Collection | undefined>;
  itemsByCollection: Record<string, SavedItem[]>;
  query: string;
  setQuery: (next: string) => void;
  searchKind: ItemKind | "all";
  setSearchKind: (next: ItemKind | "all") => void;
  searchCursor: number;
  setSearchCursor: React.Dispatch<React.SetStateAction<number>>;
  searchResults: SearchMatch[];
  mascotBlink: boolean;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onOpenItem: (id: string) => void;
  onOpenCollection: (id: string) => void;
  onTick: () => void;
  onHaptic: (ms?: number) => void;
}) {
  const hasSearchFilter = query.trim().length > 0 || searchKind !== "all";

  const searchKindCounts = useMemo(() => {
    const c: Record<ItemKind | "all", number> = {
      all: items.length,
      link: 0,
      note: 0,
      image: 0,
      file: 0,
      audio: 0,
      video: 0,
    };
    for (const it of items) c[it.kind] += 1;
    return c;
  }, [items]);

  const sparkKeywords = useMemo(() => generateSparks(items, 6), [items]);

  const visualItems = useMemo(
    () =>
      items.filter((it) =>
        it.attachments?.some((a) => a.kind === "image" && a.previewUrl),
      ),
    [items],
  );

  const filteredCollections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return collections;
    return collections.filter((c) => c.name.toLowerCase().includes(q));
  }, [collections, query]);

  const searchMascotEyeShift = useMemo(() => {
    if (!query.trim()) return 0;
    return ((query.length % 5) - 2) * 1.15;
  }, [query]);

  const searchMascotMood: MascotMood =
    hasSearchFilter &&
    searchResults.length === 0 &&
    filteredCollections.length === 0
      ? "queued"
      : query.trim() && searchResults.length > 0
        ? "saved"
        : "idle";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search your stash"
      className="steal-sheet fixed inset-0 z-40 flex h-[100dvh] flex-col bg-[#f6f2ea]/95 backdrop-blur-md"
    >
      {/* Sticky top bar matching Detail & Collection sheets so Back is unmistakable */}
      <div className="shrink-0 border-b border-[#ece5d7] bg-[#f6f2ea]/92 px-4 py-3 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back to home"
            className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-full px-3.5 text-sm font-medium text-[#181614] ${TACTILE_LIGHT}`}
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          <span className="text-xs font-medium text-[#6a6359] tabular-nums">
            {hasSearchFilter
              ? `${searchResults.length} ${searchResults.length === 1 ? "match" : "matches"}`
              : `${items.length} saved`}
          </span>
        </div>
      </div>

      {/* Scrollable discovery / live evidence canvas */}
      <div className="flex-1 overflow-y-auto px-5 pt-5 pb-6">
        <div className="mx-auto max-w-3xl space-y-6">
          {!hasSearchFilter ? (
            <>
              {sparkKeywords.length > 0 && (
                <section>
                  <p className="mb-2.5 text-[12px] font-semibold text-[#6a6359]">
                    Try a spark
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {sparkKeywords.map((word) => (
                      <button
                        key={word}
                        type="button"
                        onClick={() => {
                          setQuery(word);
                          onTick();
                          onHaptic(6);
                        }}
                        className={`inline-flex min-h-[38px] items-center rounded-full px-3.5 text-xs font-semibold capitalize text-[#181614] ${TACTILE_LIGHT}`}
                      >
                        {word}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <section>
                <p className="mb-2.5 text-[12px] font-semibold text-[#6a6359]">
                  Jump to collection
                </p>
                <div className="relative -mx-5">
                  <div className="steal-no-scrollbar flex gap-2 overflow-x-auto px-5 pb-1">
                    {collections.map((c) => {
                      const ct = resolveCollectionColor(c);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onOpenCollection(c.id)}
                          className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-full px-3 text-xs font-semibold text-[#181614] ${TACTILE_LIGHT}`}
                        >
                          <span
                            className="flex h-5 w-5 items-center justify-center rounded-full"
                            style={{ backgroundColor: ct.front }}
                          >
                            <FolderGlyph
                              icon={c.icon}
                              className="h-3 w-3"
                              color={ct.textInk}
                            />
                          </span>
                          <span>{c.name}</span>
                          <span className="text-[11px] font-medium text-[#7a7367] tabular-nums">
                            {itemsByCollection[c.id]?.length ?? 0}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 w-14 bg-gradient-to-l from-[#f6f2ea] via-[#f6f2ea]/65 to-transparent"
                  />
                </div>
              </section>

              {visualItems.length > 0 && (
                <section>
                  <div className="mb-2.5 flex items-baseline justify-between">
                    <p className="text-[12px] font-semibold text-[#6a6359]">
                      Browse by sight
                    </p>
                    <span className="text-[11px] text-[#7a7367] tabular-nums">
                      {visualItems.length} of {items.length}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {visualItems.map((it) => {
                      const thumb = it.attachments?.find(
                        (a) => a.kind === "image" && a.previewUrl,
                      )?.previewUrl;
                      const colDot = resolveCollectionColor(
                        collectionMap[it.collectionId],
                      ).dot;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => onOpenItem(it.id)}
                          className="group overflow-hidden rounded-[20px] border border-[#e6dfd1] border-b-[2.5px] border-b-[#d7ccba] bg-white text-left shadow-[0_6px_14px_-10px_rgba(24,20,14,0.18)] transition-all duration-150 hover:-translate-y-0.5 active:translate-y-[1px] active:border-b"
                        >
                          <div className="relative h-24 w-full overflow-hidden bg-[#f4efe6]">
                            <img
                              src={thumb}
                              alt=""
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                            <span
                              aria-hidden="true"
                              className="absolute top-2 right-2 h-2.5 w-2.5 rounded-full ring-2 ring-white"
                              style={{ backgroundColor: colDot }}
                            />
                          </div>
                          <p className="truncate px-3 py-2 text-xs font-semibold text-[#181614]">
                            {it.title}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          ) : searchResults.length === 0 && filteredCollections.length === 0 ? (
            <div className="flex flex-col items-center px-4 pt-12 pb-6 text-center">
              <div className="steal-pop flex h-20 w-20 items-center justify-center rounded-[26px] border border-[#e6dfd1] border-b-[3px] border-b-[#d7ccba] bg-white shadow-[0_8px_20px_-10px_rgba(24,20,14,0.18)]">
                <svg
                  width="46"
                  height="46"
                  viewBox="0 0 48 48"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    cx="21"
                    cy="21"
                    r="12"
                    fill="#fbf6e4"
                    stroke="#181614"
                    strokeWidth="2.8"
                  />
                  <path
                    d="M16.5 16.5L25.5 25.5M25.5 16.5L16.5 25.5"
                    stroke="#b7941a"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                  />
                  <path
                    d="M30.5 30.5L39 39"
                    stroke="#181614"
                    strokeWidth="3.8"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
              <p className="mt-4 text-[17px] font-semibold tracking-tight text-[#181614]">
                {query.trim()
                  ? `Nothing hiding under “${query}”`
                  : `No ${searchKind} items yet`}
              </p>
              <p className="mt-1 text-[13px] text-[#6a6359]">
                Try a broader word or switch type.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {searchKind !== "all" && (
                  <button
                    type="button"
                    onClick={() => setSearchKind("all")}
                    className={`min-h-[38px] rounded-full px-3.5 text-xs font-semibold text-[#181614] ${TACTILE_LIGHT}`}
                  >
                    All types
                  </button>
                )}
                {sparkKeywords[0] &&
                  query.trim().toLowerCase() !== sparkKeywords[0] && (
                    <button
                      type="button"
                      onClick={() => setQuery(sparkKeywords[0])}
                      className={`min-h-[38px] rounded-full px-3.5 text-xs font-semibold capitalize text-[#181614] ${TACTILE_LIGHT}`}
                    >
                      Try “{sparkKeywords[0]}”
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setSearchKind("all");
                    onTick();
                  }}
                  className={`min-h-[38px] rounded-full px-3.5 text-xs font-semibold ${TACTILE_DARK}`}
                >
                  Clear
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {query.trim() && filteredCollections.length > 0 && (
                <section>
                  <p className="mb-2 text-[11.5px] font-semibold text-[#6a6359]">
                    Collections ({filteredCollections.length})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {filteredCollections.map((c) => {
                      const ct = resolveCollectionColor(c);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onOpenCollection(c.id)}
                          className={`inline-flex min-h-[40px] items-center gap-2 rounded-full px-3 text-xs font-semibold text-[#181614] ${TACTILE_LIGHT}`}
                        >
                          <span
                            className="flex h-5 w-5 items-center justify-center rounded-full"
                            style={{ backgroundColor: ct.front }}
                          >
                            <FolderGlyph
                              icon={c.icon}
                              className="h-3 w-3"
                              color={ct.textInk}
                            />
                          </span>
                          {renderHighlighted(c.name, query)}
                          <span className="text-[11px] font-medium text-[#7a7367] tabular-nums">
                            {itemsByCollection[c.id]?.length ?? 0}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {searchResults.length > 0 && (
                <section className="space-y-2.5">
                  <div className="space-y-2.5">
                    {searchResults.map(({ item, evidence, snippet }, idx) => {
                      const thumb = item.attachments?.find(
                        (a) => a.kind === "image" && a.previewUrl,
                      )?.previewUrl;
                      const col =
                        collectionMap[item.collectionId] ??
                        Object.values(collectionMap).find((c) => c?.isSystem);
                      const colDot = resolveCollectionColor(col).dot;
                      const activeRow = idx === searchCursor;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setSearchCursor(idx)}
                          onClick={() => onOpenItem(item.id)}
                          className={`flex w-full items-center gap-3 rounded-[20px] border bg-white p-3 text-left transition-all duration-100 active:translate-y-[1px] ${
                            activeRow
                              ? "border-[#181614] border-b-[2.5px] border-b-black ring-2 ring-[#d6b22d]/55 shadow-[0_6px_16px_-10px_rgba(24,20,14,0.26)]"
                              : "border-[#e6dfd1] border-b-[2.5px] border-b-[#d7ccba] shadow-[0_4px_12px_-10px_rgba(24,20,14,0.16)] hover:border-[#cfc3ae]"
                          }`}
                        >
                          {thumb ? (
                            <img
                              src={thumb}
                              alt=""
                              className="h-14 w-16 shrink-0 rounded-xl border border-[#e8e1d4] object-cover"
                            />
                          ) : (
                            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-[#ece5d7] bg-[#faf7f1] text-[#5c554a]">
                              <KindGlyph kind={item.kind} className="h-5 w-5" />
                            </span>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-[#6a6359]">
                              <span className="truncate">
                                {item.domain
                                  ? renderHighlighted(item.domain, query)
                                  : item.kind}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex shrink-0 items-center gap-1">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: colDot }}
                                />
                                {col?.name ?? "Unsorted"}
                              </span>
                            </div>
                            <p className="mt-0.5 line-clamp-1 text-[14.5px] font-semibold text-[#181614]">
                              {renderHighlighted(item.title, query)}
                            </p>
                            {(snippet || item.note) && (
                              <p className="mt-0.5 line-clamp-1 text-[12px] text-[#5e574c]">
                                {renderHighlighted(snippet ?? item.note, query)}
                              </p>
                            )}
                            {evidence.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {evidence.map((tag) => (
                                  <span
                                    key={tag}
                                    className="rounded-full bg-[#f6e8ae]/75 px-2 py-0.5 text-[9.5px] font-semibold text-[#4f4318]"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          <ChevronRight className="h-4 w-4 shrink-0 text-[#8c8477]" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom-anchored thumb-friendly Search Dock + type filter pills */}
      <div className="shrink-0 border-t border-[#e8e0d1]/70 bg-[#f6f2ea]/98 px-4 pt-2.5 pb-5 shadow-[0_-12px_32px_-20px_rgba(24,20,14,0.18)]">
        <div className="mx-auto max-w-2xl space-y-2.5">
          <div className="steal-no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {(
              [
                ["all", "All"],
                ["link", "Links"],
                ["note", "Notes"],
                ["image", "Images"],
                ["audio", "Voice"],
              ] as const
            ).map(([key, label]) => {
              const active = searchKind === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSearchKind(key);
                    onTick();
                    onHaptic(6);
                  }}
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full px-3 text-[11.5px] font-semibold transition-all duration-100 active:translate-y-[1px] ${
                    active ? TACTILE_DARK : `text-[#4a443b] ${TACTILE_LIGHT}`
                  }`}
                >
                  <span>{label}</span>
                  <span
                    className={`text-[10px] tabular-nums ${active ? "text-[#ffd428]" : "text-[#8a8173]"}`}
                  >
                    {searchKindCounts[key]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 rounded-full border border-white/85 bg-[#f0e8da] p-2 shadow-[0_3px_0_0_#d7ccba,0_14px_32px_-14px_rgba(24,20,14,0.28)]">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close search"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-b-2 border-black bg-[#141513] shadow-xs active:translate-y-[1px]"
            >
              <StealMascot
                size={40}
                mood={searchMascotMood}
                blink={mascotBlink}
                eyeShift={searchMascotEyeShift}
              />
            </button>

            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && searchResults.length > 0) {
                  e.preventDefault();
                  setSearchCursor((c) => (c + 1) % searchResults.length);
                } else if (e.key === "ArrowUp" && searchResults.length > 0) {
                  e.preventDefault();
                  setSearchCursor(
                    (c) =>
                      (c - 1 + searchResults.length) % searchResults.length,
                  );
                } else if (e.key === "Enter" && searchResults[searchCursor]) {
                  e.preventDefault();
                  onOpenItem(searchResults[searchCursor].item.id);
                }
              }}
              placeholder="Dig through your stash…"
              aria-label="Search saved references"
              className="min-h-[44px] min-w-0 flex-1 bg-transparent px-1 text-[16px] font-medium text-[#181614] placeholder:text-[#736c61] focus:outline-none sm:text-[15px]"
            />

            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  onTick();
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#575045] ${TACTILE_LIGHT}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close search"
              className={`flex h-11 shrink-0 items-center justify-center rounded-full px-3.5 text-xs font-semibold ${TACTILE_DARK}`}
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
