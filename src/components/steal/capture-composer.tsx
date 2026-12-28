"use client";

import {
  Camera,
  Check,
  ChevronDown,
  Files,
  FolderPlus,
  Link2,
  Mic,
  Square,
  X,
} from "lucide-react";
import type React from "react";
import { resolveCollectionColor } from "@/lib/colors";
import { formatBytes, formatTimer, getDomain } from "@/lib/items";
import type {
  Attachment,
  Collection,
  FolderColorId,
  FolderIconId,
  ItemKind,
  VoiceMemo,
} from "@/lib/types";
import { CreateCollectionForm } from "./create-collection-sheet";
import { KindGlyph } from "./icons";
import { TACTILE_LIGHT, TACTILE_ROSE } from "./tactile";

export function CaptureComposer({
  collections,
  collectionMap,
  composerCollectionId,
  setComposerCollectionId,
  composerColPickerOpen,
  setComposerColPickerOpen,
  composerCreatingCol,
  setComposerCreatingCol,
  newColName,
  setNewColName,
  newColColor,
  setNewColColor,
  newColCustomHex,
  setNewColCustomHex,
  newColIcon,
  setNewColIcon,
  onCreateCollection,
  draft,
  setDraft,
  detectedUrl,
  onDismissUrl,
  primaryKind,
  canSave,
  attachments,
  onRemoveAttachment,
  recording,
  recordSeconds,
  pitchBars,
  micError,
  setMicError,
  voiceMemo,
  onDiscardVoiceMemo,
  onToggleRecording,
  onFilesSelected,
  onAudioFileSelected,
  onSave,
  onClose,
  onTick,
  textareaRef,
  imageInputRef,
  fileInputRef,
  audioFileInputRef,
  composerNewColInputRef,
}: {
  collections: Collection[];
  collectionMap: Record<string, Collection | undefined>;
  composerCollectionId: string;
  setComposerCollectionId: (id: string) => void;
  composerColPickerOpen: boolean;
  setComposerColPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  composerCreatingCol: boolean;
  setComposerCreatingCol: (v: boolean) => void;
  newColName: string;
  setNewColName: (v: string) => void;
  newColColor: FolderColorId;
  setNewColColor: (v: FolderColorId) => void;
  newColCustomHex?: string;
  setNewColCustomHex: (v?: string) => void;
  newColIcon: FolderIconId;
  setNewColIcon: (v: FolderIconId) => void;
  onCreateCollection: (e: React.FormEvent) => void;
  draft: string;
  setDraft: (v: string) => void;
  detectedUrl?: string;
  onDismissUrl: (url: string) => void;
  primaryKind: ItemKind | null;
  canSave: boolean;
  attachments: Attachment[];
  onRemoveAttachment: (id: string) => void;
  recording: boolean;
  recordSeconds: number;
  pitchBars: number[];
  micError: string | null;
  setMicError: (v: string | null) => void;
  voiceMemo: VoiceMemo | null;
  onDiscardVoiceMemo: () => void;
  onToggleRecording: () => void;
  onFilesSelected: (
    files: FileList | null,
    forcedKind: "image" | "file",
  ) => void;
  onAudioFileSelected: (file: File) => void;
  onSave: () => void;
  onClose: () => void;
  onTick: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  audioFileInputRef: React.RefObject<HTMLInputElement | null>;
  composerNewColInputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="New capture"
      className="steal-sheet fixed inset-0 z-50 flex h-[100dvh] flex-col bg-[#f5f3ef] px-4 py-4 sm:px-6 sm:py-5"
    >
      <input
        ref={audioFileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onAudioFileSelected(f);
          e.target.value = "";
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          onFilesSelected(e.target.files, "image");
          e.target.value = "";
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          onFilesSelected(e.target.files, "file");
          e.target.value = "";
        }}
      />

      <div className="mx-auto flex w-full max-w-3xl items-center justify-between pb-3">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close capture"
          className={`flex h-11 w-11 items-center justify-center rounded-full text-[#181614] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${TACTILE_LIGHT}`}
        >
          <X className="h-4 w-4" />
        </button>

        <div className="relative flex items-center gap-2">
          {primaryKind && primaryKind !== "link" && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e6e1d7] bg-white px-2.5 py-1 text-xs font-medium text-[#4a443b]">
              <KindGlyph
                kind={primaryKind}
                className="h-3.5 w-3.5 text-[#b7941a]"
              />
              {primaryKind === "audio"
                ? "Voice"
                : primaryKind === "image"
                  ? "Image"
                  : primaryKind === "file"
                    ? "File"
                    : "Note"}
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              setComposerCreatingCol(false);
              setComposerColPickerOpen((v) => !v);
              onTick();
            }}
            aria-expanded={composerColPickerOpen}
            aria-label="Choose collection"
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold text-[#181614] ${TACTILE_LIGHT}`}
          >
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{
                backgroundColor: resolveCollectionColor(
                  collectionMap[composerCollectionId],
                ).front,
              }}
            />
            <span className="max-w-[110px] truncate">
              {collectionMap[composerCollectionId]?.name ?? "Unsorted"}
            </span>
            <ChevronDown
              className={`h-3 w-3 text-[#6a6359] transition-transform ${composerColPickerOpen ? "rotate-180" : ""}`}
            />
          </button>

          {(composerColPickerOpen || composerCreatingCol) && (
            <div
              aria-hidden="true"
              className="fixed inset-0 z-10"
              onClick={() => {
                setComposerColPickerOpen(false);
                setComposerCreatingCol(false);
              }}
            />
          )}

          {composerColPickerOpen && !composerCreatingCol && (
            <div className="steal-pop absolute top-11 left-1/2 z-20 w-56 -translate-x-1/2 rounded-[20px] border border-[#e6dfd1] bg-white p-1.5 shadow-[0_18px_38px_-16px_rgba(24,20,14,0.3)]">
              <div className="relative">
                <div
                  role="listbox"
                  aria-label="Choose collection"
                  className="max-h-[min(320px,50vh)] overflow-y-auto pb-2"
                >
                  {collections.map((c) => {
                    const active = composerCollectionId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => {
                          setComposerCollectionId(c.id);
                          setComposerColPickerOpen(false);
                          onTick();
                        }}
                        className={`flex min-h-[38px] w-full items-center gap-2 rounded-xl px-2.5 text-left text-xs font-medium transition-colors ${
                          active
                            ? "bg-[#f2ece0] text-[#181614]"
                            : "text-[#4a443b] hover:bg-[#faf7f1]"
                        }`}
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{
                            backgroundColor: resolveCollectionColor(c).front,
                          }}
                        />
                        <span className="truncate">{c.name}</span>
                        {active && (
                          <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-[#181614]" />
                        )}
                      </button>
                    );
                  })}
                </div>
                {collections.length > 6 && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-white to-transparent"
                  />
                )}
              </div>
              <div className="mt-1 border-t border-[#f0eade] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setComposerColPickerOpen(false);
                    setComposerCreatingCol(true);
                    onTick();
                  }}
                  className="flex min-h-[38px] w-full items-center gap-2 rounded-xl px-2.5 text-left text-xs font-semibold text-[#181614] hover:bg-[#f2ece0]"
                >
                  <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[#6a6359]" />
                  New collection
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={!canSave}
          onClick={onSave}
          className={`inline-flex min-h-[42px] items-center rounded-full px-5 text-sm font-semibold transition-all duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${
            canSave
              ? "border-b-[3px] border-black bg-[#1b1a17] text-white active:translate-y-[2px] active:border-b-0"
              : "cursor-not-allowed bg-[#e6e0d6] text-[#6b645a]"
          }`}
        >
          Save
        </button>
      </div>

      {composerCreatingCol && (
        <div className="relative z-20 mx-auto mb-3 w-full max-w-3xl">
          <CreateCollectionForm
            name={newColName}
            setName={setNewColName}
            colorId={newColColor}
            setColorId={setNewColColor}
            customHex={newColCustomHex}
            setCustomHex={setNewColCustomHex}
            icon={newColIcon}
            setIcon={setNewColIcon}
            onSubmit={onCreateCollection}
            onCancel={() => {
              setComposerCreatingCol(false);
              setNewColName("");
              setNewColCustomHex(undefined);
            }}
            inputRef={composerNewColInputRef}
          />
        </div>
      )}

      <div className="relative mx-auto flex w-full max-w-3xl flex-1 flex-col justify-between rounded-[28px] border border-[#ece8e0] bg-white p-5 shadow-[0_14px_40px_-22px_rgba(24,20,14,0.16)] sm:p-7">
        <div className="flex flex-1 flex-col">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                onSave();
              }
            }}
            placeholder="Write a thought or paste a link…"
            aria-label="Capture text"
            className="w-full flex-1 resize-none bg-transparent text-[20px] leading-relaxed text-[#181614] placeholder:text-[#736c61] focus:outline-none sm:text-[24px]"
          />

          {detectedUrl && (
            <div className="steal-pop mt-3 inline-flex w-fit max-w-full items-center gap-2 rounded-2xl border border-[#ece6d9] bg-[#faf7f1] py-1.5 pr-1.5 pl-3 text-xs text-[#4a443b]">
              <Link2 className="h-3.5 w-3.5 shrink-0 text-[#b7941a]" />
              <span className="truncate font-semibold text-[#181614]">
                {getDomain(detectedUrl)}
              </span>
              <button
                type="button"
                onClick={() => onDismissUrl(detectedUrl)}
                aria-label="Keep URL as plain text"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#6a6359] hover:bg-[#e8e2d7] hover:text-[#181614]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {micError && (
            <div
              role="alert"
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
            >
              <span>{micError}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => audioFileInputRef.current?.click()}
                  className="inline-flex min-h-[32px] items-center rounded-full border border-rose-300 bg-white px-2.5 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                >
                  Attach audio
                </button>
                <button
                  type="button"
                  onClick={() => setMicError(null)}
                  aria-label="Dismiss error"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-rose-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="flex items-center gap-2 rounded-2xl border border-[#e9e4da] bg-[#faf8f4] p-1.5 pr-1"
                >
                  {att.kind === "image" && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="h-11 w-11 rounded-xl object-cover"
                    />
                  ) : (
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#efeae0] text-[#5c554a]">
                      <Files className="h-5 w-5" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="max-w-[120px] truncate text-xs font-medium text-[#24211d]">
                      {att.name}
                    </p>
                    <p className="text-[11px] text-[#6a6359]">
                      {formatBytes(att.size)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    aria-label={`Remove ${att.name}`}
                    className="flex h-11 w-11 items-center justify-center rounded-full text-[#6a6359] hover:bg-[#e5dfd3] hover:text-[#181614]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {!recording && voiceMemo && (
            <div className="mt-3 inline-flex w-fit items-center gap-2 rounded-full border border-[#e9e4da] bg-[#faf8f4] py-1 pr-1 pl-3 text-xs text-[#24211d]">
              <Mic className="h-3.5 w-3.5 text-[#181614]" />
              <span className="font-medium tabular-nums">
                {formatTimer(voiceMemo.durationSec)}
              </span>
              <button
                type="button"
                onClick={onDiscardVoiceMemo}
                aria-label="Discard voice memo"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#6a6359] hover:bg-[#e8e2d7] hover:text-[#181614]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              aria-label="Add image"
              className={`flex h-11 w-11 items-center justify-center rounded-full text-[#4f4b44] hover:text-[#181614] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${TACTILE_LIGHT}`}
            >
              <Camera className="h-[20px] w-[20px]" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Add files"
              className={`flex h-11 w-11 items-center justify-center rounded-full text-[#4f4b44] hover:text-[#181614] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${TACTILE_LIGHT}`}
            >
              <Files className="h-[20px] w-[20px]" strokeWidth={1.8} />
            </button>
          </div>

          <div className="flex items-center gap-2">
            {recording && (
              <output
                aria-label="Live pitch meter"
                className="inline-flex h-11 items-center gap-2.5 rounded-full border border-rose-200 border-b-[2.5px] border-b-rose-300 bg-rose-50 px-3.5 text-xs font-medium text-rose-800 shadow-[0_3px_10px_-4px_rgba(225,29,72,0.22)] tabular-nums"
              >
                <span
                  className="flex h-6 items-end gap-[3px]"
                  aria-hidden="true"
                >
                  {pitchBars.map((level, i) => (
                    <span
                      key={`pitch-${String(i)}`}
                      className="w-[3px] rounded-full bg-rose-500 transition-[height] duration-75 ease-out"
                      style={{
                        height: `${Math.round(Math.max(0.14, Math.min(1, level)) * 22)}px`,
                      }}
                    />
                  ))}
                </span>
                <span>{formatTimer(recordSeconds)}</span>
              </output>
            )}

            <button
              type="button"
              onClick={onToggleRecording}
              aria-label={recording ? "Stop listening" : "Start listening"}
              aria-pressed={recording}
              className={`relative flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${
                recording
                  ? TACTILE_ROSE
                  : `text-[#4f4b44] hover:text-[#181614] ${TACTILE_LIGHT}`
              }`}
            >
              {recording && (
                <span
                  aria-hidden="true"
                  className="steal-sonar pointer-events-none absolute inset-0 rounded-full border border-rose-400"
                />
              )}
              {recording ? (
                <Square className="relative h-4 w-4 fill-current" />
              ) : (
                <Mic className="relative h-[20px] w-[20px]" strokeWidth={1.8} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
