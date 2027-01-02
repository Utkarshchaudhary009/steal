"use client";

import {
  ArrowLeft,
  Check,
  CheckSquare,
  Palette,
  Plus,
  Trash2,
} from "lucide-react";
import type React from "react";
import { resolveCollectionColor } from "@/lib/colors";
import type {
  Collection,
  FolderColorId,
  FolderIconId,
  SavedItem,
} from "@/lib/types";
import { CollectionIconPicker, FolderGlyph } from "./icons";
import { InlineEditableText } from "./inline-editable-text";
import { StealMascot } from "./mascot";
import { SpectrumColorPicker } from "./spectrum-color-picker";
import { TACTILE_DARK, TACTILE_LIGHT } from "./tactile";

export function CollectionView({
  collection,
  items,
  saveState,
  customizingCol,
  setCustomizingCol,
  selecting = false,
  onToggleSelectMode,
  onClearSelection,
  mascotBlink,
  onBack,
  onAdd,
  onDeleteCollection,
  onUpdateCollection,
  onScroll,
  onTick,
  renderItemCard,
}: {
  collection: Collection;
  items: SavedItem[];
  saveState: "idle" | "saving" | "saved";
  customizingCol: boolean;
  setCustomizingCol: React.Dispatch<React.SetStateAction<boolean>>;
  selecting?: boolean;
  onToggleSelectMode?: () => void;
  onClearSelection?: () => void;
  mascotBlink: boolean;
  onBack: () => void;
  onAdd: () => void;
  onDeleteCollection: () => void;
  onUpdateCollection: (patch: {
    name?: string;
    colorId?: FolderColorId;
    customHex?: string;
    icon?: FolderIconId;
  }) => void;
  onScroll: () => void;
  onTick: () => void;
  renderItemCard: (item: SavedItem) => React.ReactNode;
}) {
  const colTheme = resolveCollectionColor(collection);
  const isLightText = colTheme.textInk.toLowerCase() === "#ffffff";
  const posterGradient = isLightText
    ? `linear-gradient(125deg, color-mix(in srgb, ${colTheme.front} 82%, #000000) 0%, ${colTheme.front} 100%)`
    : `linear-gradient(125deg, color-mix(in srgb, ${colTheme.front} 28%, #ffffff) 0%, ${colTheme.front} 100%)`;

  const handleBackgroundClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!selecting || !onClearSelection) return;
    if (window.getSelection()?.toString()) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        "article, button, a, input, textarea, select, [contenteditable='true'], [role='listbox'], [role='menu'], [data-preserve-selection]",
      )
    ) {
      return;
    }
    onClearSelection();
    onTick();
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape key already clears selection globally in StealApp
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${collection.name} collection`}
      onScroll={onScroll}
      onClick={handleBackgroundClick}
      className="steal-sheet fixed inset-0 z-40 overflow-y-auto bg-[#f6f2ea]"
    >
      {/* Integrated Poster Band Header with watermarked FolderGlyph */}
      <header
        className="relative overflow-hidden border-b border-black/10"
        style={{ background: posterGradient, color: colTheme.textInk }}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-8 right-2 z-0 opacity-[0.13] sm:right-10 sm:-top-10"
        >
          <FolderGlyph
            icon={collection.icon}
            className="h-44 w-44 sm:h-60 sm:w-60"
            color={colTheme.textInk}
          />
        </div>

        {/* Top navigation row inside the poster band */}
        <div className="relative z-10 mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 pt-4 pb-3 sm:px-8 sm:pt-5">
          <button
            type="button"
            onClick={onBack}
            className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-full px-3.5 text-sm font-medium text-[#181614] ${TACTILE_LIGHT}`}
          >
            <ArrowLeft className="h-4 w-4" />
            Collections
          </button>

          <div className="min-w-[68px] text-center" aria-live="polite">
            {saveState === "saving" && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/75 px-2.5 py-1 text-[11px] font-medium text-[#544d43] backdrop-blur-xs">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#d6b22d]" />
                Saving…
              </span>
            )}
            {saveState === "saved" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-white/75 px-2.5 py-1 text-[11px] font-medium text-emerald-700 backdrop-blur-xs">
                <Check className="h-3 w-3" />
                Saved
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {items.length > 0 && (
              <button
                type="button"
                onClick={onAdd}
                className={`inline-flex min-h-[42px] items-center gap-1 rounded-full px-3.5 text-xs font-semibold ${TACTILE_DARK}`}
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            )}
            {!collection.isSystem && (
              <button
                type="button"
                onClick={onDeleteCollection}
                aria-label="Delete collection"
                className={`flex h-11 w-11 items-center justify-center rounded-full text-[#6a6359] hover:border-rose-200 hover:border-b-rose-300 hover:bg-rose-50 hover:text-rose-700 ${TACTILE_LIGHT}`}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Poster title + right-aligned actions */}
        <div className="relative z-10 mx-auto max-w-6xl px-4 pt-3 pb-6 sm:px-8 sm:pt-4 sm:pb-8">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0 flex-1">
              {collection.isSystem ? (
                <h1
                  className="text-3xl font-bold tracking-tight sm:text-5xl"
                  style={{ color: colTheme.textInk }}
                >
                  {collection.name}
                </h1>
              ) : (
                <>
                  <h1 className="sr-only">{collection.name}</h1>
                  <InlineEditableText
                    value={collection.name}
                    singleLine
                    ariaLabel="Collection name"
                    onChange={(next) => onUpdateCollection({ name: next })}
                    onBlur={() => {
                      if (!collection.name.trim()) {
                        onUpdateCollection({ name: "Untitled collection" });
                      }
                    }}
                    className="text-3xl font-bold tracking-tight hover:bg-white/25 focus:bg-white/40 sm:text-5xl"
                  />
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:pb-1">
              {!collection.isSystem && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomizingCol((v) => !v);
                    onTick();
                  }}
                  aria-expanded={customizingCol}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-[#181614] ${TACTILE_LIGHT}`}
                >
                  <Palette className="h-3.5 w-3.5" />
                  {customizingCol ? "Done" : "Customize"}
                </button>
              )}
              {items.length > 0 && onToggleSelectMode && (
                <button
                  type="button"
                  onClick={() => {
                    onToggleSelectMode();
                    onTick();
                  }}
                  aria-pressed={selecting}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4 text-xs font-semibold ${
                    selecting ? TACTILE_DARK : `${TACTILE_LIGHT} text-[#181614]`
                  }`}
                >
                  {selecting ? (
                    <Check className="h-3.5 w-3.5 text-[#ffd428]" />
                  ) : (
                    <CheckSquare className="h-3.5 w-3.5" />
                  )}
                  {selecting ? "Done" : "Select"}
                </button>
              )}
            </div>
          </div>

          {customizingCol && (
            <div
              data-preserve-selection
              className="steal-pop mt-5 space-y-4 rounded-[20px] bg-white p-4 text-[#181614] shadow-md"
            >
              {!collection.isSystem && (
                <SpectrumColorPicker
                  colorId={collection.colorId}
                  customHex={collection.customHex}
                  defaultOpen={false}
                  onSelectPreset={(cid) =>
                    onUpdateCollection({ colorId: cid, customHex: undefined })
                  }
                  onSelectCustomHex={(hex) =>
                    onUpdateCollection({ customHex: hex })
                  }
                  previewName={collection.name}
                  previewIcon={collection.icon}
                />
              )}
              <CollectionIconPicker
                value={collection.icon}
                onChange={(nextIcon) => onUpdateCollection({ icon: nextIcon })}
                compact
              />
            </div>
          )}
        </div>
      </header>

      {/* Wide 2-Column Visual Grid */}
      <div className="mx-auto max-w-6xl px-4 pt-6 pb-24 sm:px-8 sm:pt-7">
        {items.length === 0 ? (
          <div className="flex flex-col items-center rounded-[24px] border border-dashed border-[#dcd2c0] bg-white/60 px-6 py-14 text-center">
            <StealMascot size={52} mood="idle" blink={mascotBlink} />
            <p className="mt-3 text-[15px] font-semibold text-[#181614]">
              Nothing saved here yet
            </p>
            <p className="mt-1 text-xs text-[#6a6359]">
              Drop a link, image, voice note, or thought straight in.
            </p>
            <button
              type="button"
              onClick={onAdd}
              className={`mt-4 inline-flex min-h-[42px] items-center gap-1.5 rounded-full px-4 text-xs font-semibold ${TACTILE_DARK}`}
            >
              <Plus className="h-3.5 w-3.5" />
              Add item
            </button>
          </div>
        ) : (
          <div
            className={`grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-5 ${
              selecting ? "pb-36" : "pb-16"
            }`}
          >
            {items.map((it) => renderItemCard(it))}
          </div>
        )}
      </div>
    </div>
  );
}
