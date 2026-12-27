"use client";

import { FolderPlus } from "lucide-react";
import type React from "react";
import type { FolderColorId, FolderIconId } from "@/lib/types";
import { CollectionIconPicker } from "./icons";
import { SpectrumColorPicker } from "./spectrum-color-picker";
import { TACTILE_DARK, TACTILE_LIGHT } from "./tactile";

export function CreateCollectionForm({
  name,
  setName,
  colorId,
  setColorId,
  customHex,
  setCustomHex,
  icon,
  setIcon,
  onSubmit,
  onCancel,
  inputRef,
  className = "",
}: {
  name: string;
  setName: (next: string) => void;
  colorId: FolderColorId;
  setColorId: (next: FolderColorId) => void;
  customHex?: string;
  setCustomHex: (hex?: string) => void;
  icon: FolderIconId;
  setIcon: (next: FolderIconId) => void;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  className?: string;
}) {
  return (
    <form
      onSubmit={onSubmit}
      className={`steal-pop rounded-[22px] border border-[#e3dbcd] bg-white p-4 shadow-[0_12px_28px_-18px_rgba(24,20,14,0.22)] ${className}`}
    >
      <div className="flex items-center gap-2">
        <FolderPlus className="h-4 w-4 shrink-0 text-[#6a6359]" />
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Collection name"
          aria-label="Collection name"
          className="min-h-[40px] flex-1 bg-transparent text-sm font-medium text-[#181614] placeholder:text-[#7f776b] focus:outline-none"
        />
      </div>

      <div className="mt-3 space-y-3 border-t border-[#f0eade] pt-3">
        <SpectrumColorPicker
          colorId={colorId}
          customHex={customHex}
          onSelectPreset={(cid) => {
            setColorId(cid);
            setCustomHex(undefined);
          }}
          onSelectCustomHex={(hex) => setCustomHex(hex)}
          previewName={name}
          previewIcon={icon}
        />
        <CollectionIconPicker value={icon} onChange={setIcon} compact />
      </div>

      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className={`min-h-[38px] rounded-full px-3.5 text-xs font-medium text-[#575045] ${TACTILE_LIGHT}`}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!name.trim()}
          className={`min-h-[38px] rounded-full px-4 text-xs font-semibold ${
            name.trim()
              ? TACTILE_DARK
              : "cursor-not-allowed border border-[#e0d9cb] bg-[#e6e0d6] text-[#6b645a]"
          }`}
        >
          Create
        </button>
      </div>
    </form>
  );
}
