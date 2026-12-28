"use client";

import { ArrowLeft, Check, Palette, Plus, Trash2 } from "lucide-react";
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${collection.name} collection`}
      onScroll={onScroll}
      className="steal-sheet fixed inset-0 z-40 overflow-y-auto bg-[#f6f2ea]"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-[#ece5d7] bg-[#f6f2ea]/92 px-4 py-3 backdrop-blur-md">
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
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#6a6359]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#d6b22d]" />
              Saving…
            </span>
          )}
          {saveState === "saved" && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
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

      <div className="mx-auto max-w-2xl space-y-5 px-5 pt-5 pb-24">
        <div
          className="rounded-[24px] border border-black/8 p-5 shadow-[0_10px_28px_-20px_rgba(24,20,14,0.28)]"
          style={{ backgroundColor: colTheme.front, color: colTheme.textInk }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              {collection.isSystem ? (
                <h1
                  className="text-2xl font-bold tracking-tight"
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
                    className="text-2xl font-bold tracking-tight hover:bg-white/25 focus:bg-white/40"
                  />
                </>
              )}
              <div className="mt-1.5 flex items-center gap-2">
                <p
                  className="text-xs font-medium tabular-nums"
                  style={{ color: colTheme.subInk }}
                >
                  {items.length} {items.length === 1 ? "item" : "items"}
                </p>
                {!collection.isSystem && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomizingCol((v) => !v);
                      onTick();
                    }}
                    aria-expanded={customizingCol}
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-white/85 px-3 text-[11px] font-semibold text-[#181614] shadow-2xs transition-colors hover:bg-white"
                  >
                    <Palette className="h-3 w-3" />
                    {customizingCol ? "Done" : "Customize"}
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setCustomizingCol((v) => !v);
                onTick();
              }}
              aria-expanded={customizingCol}
              aria-label="Customize collection"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/80 border-b-2 border-b-black/15 bg-white/95 shadow-[0_3px_10px_-2px_rgba(24,20,14,0.22)] transition-all duration-100 hover:-translate-y-0.5 active:translate-y-[1px] active:border-b"
            >
              <FolderGlyph
                icon={collection.icon}
                className="h-5 w-5"
                color={colTheme.badgeInk}
              />
            </button>
          </div>

          {customizingCol && (
            <div className="steal-pop mt-4 space-y-4 rounded-[20px] bg-white p-3.5 text-[#181614] shadow-xs">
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

        {items.length === 0 ? (
          <div className="flex flex-col items-center rounded-[24px] border border-dashed border-[#dcd2c0] bg-white/60 px-6 py-12 text-center">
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
          <div className="space-y-2.5 pb-16">
            {items.map((it) => renderItemCard(it))}
          </div>
        )}
      </div>
    </div>
  );
}
