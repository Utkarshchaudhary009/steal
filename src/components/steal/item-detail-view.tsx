"use client";

import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Files,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type React from "react";
import { useState } from "react";
import { resolveCollectionColor } from "@/lib/colors";
import {
  formatBytes,
  formatRelativeTime,
  getDomain,
  hasVisibleExtractedContent,
  hasWhyChip,
  isRetryableItemKind,
  toggleWhyChip,
  WHY_CHIPS,
} from "@/lib/items";
import type { Attachment, Collection, SavedItem } from "@/lib/types";
import { AudioStrip } from "./audio-strip";
import { KindGlyph } from "./icons";
import { InlineEditableText } from "./inline-editable-text";
import { INLINE_FIELD_CLASS, TACTILE_LIGHT } from "./tactile";

const EXTRACT_PREVIEW_CHARS = 800;
const STUCK_RETRY_THRESHOLD_MS = 2 * 60 * 1000;

export function ItemDetailView({
  item,
  collections,
  collectionMap,
  saveState,
  copied,
  collectionPickerOpen,
  setCollectionPickerOpen,
  detailMediaInputRef,
  detailLoading = false,
  detailError = null,
  retrying = false,
  retryFeedback = null,
  onReloadDetail,
  onRetry,
  onBack,
  onCopy,
  onDelete,
  onUpdateItem,
  onRemoveAttachment,
  onScroll,
  onTick,
}: {
  item: SavedItem;
  collections: Collection[];
  collectionMap: Record<string, Collection | undefined>;
  saveState: "idle" | "saving" | "saved";
  copied: boolean;
  collectionPickerOpen: boolean;
  setCollectionPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  detailMediaInputRef: React.RefObject<HTMLInputElement | null>;
  detailLoading?: boolean;
  detailError?: string | null;
  retrying?: boolean;
  retryFeedback?: { message: string; error?: boolean } | null;
  onReloadDetail?: () => void;
  onRetry?: () => void;
  onBack: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onUpdateItem: (updater: (it: SavedItem) => SavedItem) => void;
  onRemoveAttachment: (att: Attachment) => void;
  onScroll: () => void;
  onTick: () => void;
}) {
  const [editingReceiptKey, setEditingReceiptKey] = useState<string | null>(
    null,
  );
  const [markdownExpanded, setMarkdownExpanded] = useState(false);
  const [ocrExpanded, setOcrExpanded] = useState(false);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);

  const hasAttachments = (item.attachments?.length ?? 0) > 0;
  const extracted = item.extractedContent;
  const showExtracted = hasVisibleExtractedContent(extracted);
  const standaloneTranscript =
    !item.voiceMemo && item.transcript?.text.trim() ? item.transcript : null;
  const transcriptMeta = standaloneTranscript
    ? [standaloneTranscript.provider, standaloneTranscript.model]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(" · ")
    : "";
  const rawStatus =
    item.rawStatus ??
    (item.status === "failed"
      ? "failed"
      : item.status === "queued"
        ? "pending"
        : "completed");
  const canRetry = Boolean(onRetry) && isRetryableItemKind(item.kind);
  const isAttentionStatus = rawStatus === "failed" || rawStatus === "partial";
  const isQueuedStatus = rawStatus === "pending" || rawStatus === "processing";
  const createdTs = item.createdAtIso ? Date.parse(item.createdAtIso) : NaN;
  const isStuckCandidate =
    isQueuedStatus &&
    (Number.isNaN(createdTs) ||
      Date.now() - createdTs > STUCK_RETRY_THRESHOLD_MS);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title || "Item details"}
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
          Back
        </button>

        <div className="min-w-[68px] text-center" aria-live="polite">
          {saveState === "saving" && (
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[#6a6359]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#d6b22d]" />
              Saving…
            </span>
          )}
          {saveState === "saved" && (
            <span className="steal-pop inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-700">
              <Check className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCopy}
            aria-label={copied ? "Copied" : "Copy for agent"}
            className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold ${
              copied
                ? "border border-emerald-300 border-b-[2.5px] border-b-emerald-400 bg-emerald-50 text-emerald-800 shadow-[0_3px_8px_-3px_rgba(16,185,129,0.28)]"
                : `text-[#181614] ${TACTILE_LIGHT}`
            }`}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {copied ? "Copied" : "Copy for agent"}
            </span>
          </button>
          <button
            type="button"
            onClick={onDelete}
            aria-label="Delete item"
            className={`flex h-11 w-11 items-center justify-center rounded-full text-[#6a6359] hover:border-rose-200 hover:border-b-rose-300 hover:bg-rose-50 hover:text-rose-700 ${TACTILE_LIGHT}`}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mx-auto max-w-2xl space-y-5 px-5 pt-5 pb-24">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#6a6359]">
            <button
              type="button"
              onClick={() => {
                setCollectionPickerOpen((v) => !v);
                onTick();
              }}
              aria-expanded={collectionPickerOpen}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold text-[#181614] ${TACTILE_LIGHT}`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{
                  backgroundColor: resolveCollectionColor(
                    collectionMap[item.collectionId],
                  ).front,
                }}
              />
              {collectionMap[item.collectionId]?.name ?? "Unsorted"}
              <ChevronDown
                className={`h-3 w-3 text-[#6a6359] transition-transform ${collectionPickerOpen ? "rotate-180" : ""}`}
              />
            </button>
            <span className="inline-flex items-center gap-1 capitalize">
              <KindGlyph kind={item.kind} className="h-3.5 w-3.5" />
              {item.kind}
            </span>
            <span>· {item.createdAt}</span>
          </div>

          {collectionPickerOpen && (
            <div
              role="listbox"
              aria-label="Choose collection"
              className="steal-pop flex flex-wrap gap-1.5 rounded-2xl border border-[#e6dfd1] bg-[#fbf8f1] p-2.5"
            >
              {collections.map((c) => {
                const active = item.collectionId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      onUpdateItem((it) => ({ ...it, collectionId: c.id }));
                      setCollectionPickerOpen(false);
                      onTick();
                    }}
                    className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                      active
                        ? "border-[#181614] bg-[#181614] text-white"
                        : "border-[#e3dbcd] bg-white text-[#2b2722] hover:border-[#c9bda6]"
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: resolveCollectionColor(c).front,
                      }}
                    />
                    {c.name}
                  </button>
                );
              })}
            </div>
          )}

          <InlineEditableText
            value={item.title}
            singleLine
            ariaLabel="Reference title"
            placeholder="Untitled"
            onChange={(next) => onUpdateItem((it) => ({ ...it, title: next }))}
            className="text-2xl font-semibold leading-snug tracking-tight text-[#181614]"
          />

          <div className="flex flex-wrap items-center gap-2">
            <div
              className={`-mx-1 flex min-w-0 flex-1 items-center gap-2 px-1 focus-within:ring-1 focus-within:ring-[#d6b22d]/40 ${INLINE_FIELD_CLASS}`}
            >
              <Link2 className="h-3.5 w-3.5 shrink-0 text-[#6a6359]" />
              <input
                type="text"
                value={item.url ?? ""}
                placeholder="Add link"
                aria-label="Source URL"
                onChange={(e) => {
                  const val = e.target.value;
                  const trimmed = val.trim();
                  onUpdateItem((it) => ({
                    ...it,
                    url: val,
                    domain: /^https?:\/\//i.test(trimmed)
                      ? getDomain(trimmed)
                      : it.domain,
                  }));
                }}
                onBlur={() => {
                  const trimmed = (item.url ?? "").trim();
                  onUpdateItem((it) => ({
                    ...it,
                    domain: /^https?:\/\//i.test(trimmed)
                      ? getDomain(trimmed)
                      : undefined,
                  }));
                }}
                className="min-h-[34px] w-full bg-transparent text-xs font-medium text-[#4a443b] placeholder:text-[#968d7f] focus:outline-none"
              />
            </div>

            {item.originalUrl && item.url?.trim() !== item.originalUrl && (
              <button
                type="button"
                onClick={() =>
                  onUpdateItem((it) => ({
                    ...it,
                    url: it.originalUrl,
                    domain: it.originalUrl
                      ? getDomain(it.originalUrl)
                      : undefined,
                  }))
                }
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-[#e3dbcd] bg-white px-2.5 text-[11px] font-medium text-[#6a6359] hover:text-[#181614]"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}

            {item.url && /^https?:\/\//i.test(item.url.trim()) && (
              <a
                href={item.url.trim()}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border-b-2 border-black bg-[#1b1a17] px-3.5 text-xs font-semibold text-white active:translate-y-[1px] active:border-b-0"
              >
                Open original
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>

        {canRetry && (isAttentionStatus || isQueuedStatus) && (
          <section
            aria-live="polite"
            className={`rounded-[20px] border p-4 ${
              rawStatus === "failed"
                ? "border-rose-200 bg-rose-50/90 text-rose-950"
                : rawStatus === "partial"
                  ? "border-amber-200 bg-amber-50/90 text-amber-950"
                  : "border-[#e8d99a] bg-[#fbf5df] text-[#3f3512]"
            }`}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="flex items-center gap-2 text-[13px] font-semibold">
                  {isQueuedStatus ? (
                    <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#b7941a] motion-reduce:animate-none" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span>
                    {rawStatus === "failed"
                      ? "Processing failed"
                      : rawStatus === "partial"
                        ? "Partially processed"
                        : rawStatus === "processing"
                          ? "Processing…"
                          : "Queued for processing"}
                  </span>
                </p>
                {item.lastError && (
                  <p className="break-words font-mono text-[11.5px] opacity-80">
                    {item.lastError}
                  </p>
                )}
              </div>
              {(isAttentionStatus || isStuckCandidate) && (
                <button
                  type="button"
                  onClick={onRetry}
                  disabled={retrying}
                  className={`inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold transition-colors disabled:opacity-60 ${
                    isAttentionStatus
                      ? "border border-[#181614] border-b-2 border-b-black bg-[#1b1a17] text-white active:translate-y-[1px] active:border-b"
                      : `text-[#4a443b] ${TACTILE_LIGHT}`
                  }`}
                >
                  {retrying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {retrying
                    ? "Queuing…"
                    : isAttentionStatus
                      ? "Retry processing"
                      : "Retry if stuck"}
                </button>
              )}
            </div>
            {retryFeedback && (
              <p
                role={retryFeedback.error ? "alert" : "status"}
                className={`mt-2.5 text-xs font-medium ${
                  retryFeedback.error ? "text-rose-800" : "text-emerald-800"
                }`}
              >
                {retryFeedback.message}
              </p>
            )}
          </section>
        )}

        {item.voiceMemo && (
          <section className="space-y-2.5 rounded-[20px] border border-[#e6dfd1] bg-white p-4">
            <p className="text-[11.5px] font-medium text-[#6a6359]">
              Voice memo
            </p>
            <AudioStrip memo={item.voiceMemo} />
            <InlineEditableText
              value={item.voiceMemo.note ?? ""}
              ariaLabel="Voice memo notes"
              placeholder="Add a note…"
              onChange={(next) =>
                onUpdateItem((it) =>
                  it.voiceMemo
                    ? {
                        ...it,
                        voiceMemo: { ...it.voiceMemo, note: next },
                      }
                    : it,
                )
              }
              className="text-[13.5px] leading-relaxed text-[#3a342c]"
            />
          </section>
        )}

        {hasAttachments && (
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <p className="text-[11.5px] font-medium text-[#6a6359]">
                Media ({item.attachments?.length ?? 0})
              </p>
              <button
                type="button"
                onClick={() => detailMediaInputRef.current?.click()}
                className={`inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 text-[11px] font-medium text-[#4a443b] ${TACTILE_LIGHT}`}
              >
                <Plus className="h-3 w-3" />
                Add
              </button>
            </div>

            {item.attachments && item.attachments.length > 0 && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {item.attachments.map((att) =>
                  att.kind === "image" && att.previewUrl ? (
                    <figure
                      key={att.id}
                      className="group relative overflow-hidden rounded-[20px] border border-[#e6dfd1] bg-white"
                    >
                      <img
                        src={att.previewUrl}
                        alt={att.name}
                        className="h-44 w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => onRemoveAttachment(att)}
                        aria-label={`Remove ${att.name}`}
                        className={`absolute top-2.5 right-2.5 flex h-11 w-11 items-center justify-center rounded-full text-[#181614] opacity-85 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 ${TACTILE_LIGHT}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      <figcaption className="flex items-center justify-between gap-2 px-3 py-2 text-[11.5px]">
                        <InlineEditableText
                          value={att.name}
                          singleLine
                          ariaLabel="Attachment caption"
                          onChange={(next) =>
                            onUpdateItem((it) => ({
                              ...it,
                              attachments: it.attachments?.map((a) =>
                                a.id === att.id ? { ...a, name: next } : a,
                              ),
                            }))
                          }
                          className="min-w-0 flex-1 text-[11.5px] font-medium text-[#2b2722]"
                        />
                        <span className="shrink-0 text-[10.5px] text-[#7a7367] tabular-nums">
                          {formatBytes(att.size)}
                        </span>
                      </figcaption>
                    </figure>
                  ) : (
                    <div
                      key={att.id}
                      className="flex items-center gap-3 rounded-2xl border border-[#e6dfd1] bg-white p-3.5"
                    >
                      <Files className="h-5 w-5 shrink-0 text-[#5c554a]" />
                      <div className="min-w-0 flex-1">
                        <InlineEditableText
                          value={att.name}
                          singleLine
                          ariaLabel="File name"
                          onChange={(next) =>
                            onUpdateItem((it) => ({
                              ...it,
                              attachments: it.attachments?.map((a) =>
                                a.id === att.id ? { ...a, name: next } : a,
                              ),
                            }))
                          }
                          className="text-sm font-medium text-[#181614]"
                        />
                        <p className="text-xs text-[#6a6359] tabular-nums">
                          {formatBytes(att.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveAttachment(att)}
                        aria-label={`Remove ${att.name}`}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#6a6359] hover:bg-rose-50 hover:text-rose-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ),
                )}
              </div>
            )}
          </section>
        )}

        <section className="rounded-[20px] border border-[#e6dfd1] bg-white p-4">
          <p className="text-[11.5px] font-medium text-[#6a6359]">Your note</p>
          <InlineEditableText
            value={item.note}
            spellCheck
            ariaLabel="Your note"
            placeholder="Add a note…"
            onChange={(next) => onUpdateItem((it) => ({ ...it, note: next }))}
            className="mt-1.5 min-h-[64px] text-[15px] leading-relaxed text-[#24211d]"
          />
        </section>

        <section className="rounded-[20px] border border-[#e6dfd1] bg-[#fbf8f1] p-4">
          <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#6a6359]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#d6b22d]" />
            Why you stole this
          </p>
          <InlineEditableText
            value={item.why ?? ""}
            spellCheck
            ariaLabel="Why you stole this"
            placeholder="Why this caught your eye…"
            onChange={(next) => onUpdateItem((it) => ({ ...it, why: next }))}
            className="mt-1.5 text-[14.5px] leading-relaxed text-[#24211d]"
          />
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {WHY_CHIPS.map((chip) => {
              const active = hasWhyChip(item.why ?? "", chip);
              return (
                <button
                  key={chip}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onUpdateItem((it) => ({
                      ...it,
                      why: toggleWhyChip(it.why ?? "", chip),
                    }));
                    onTick();
                  }}
                  className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-[11px] font-medium transition-all duration-100 active:translate-y-[1px] active:border-b active:shadow-none ${
                    active
                      ? "border border-[#d6b22d] border-b-2 border-b-[#b89515] bg-[#f6e8ae]/85 text-[#181614] shadow-[0_2px_6px_-2px_rgba(184,149,21,0.3)]"
                      : `text-[#575045] ${TACTILE_LIGHT}`
                  }`}
                >
                  {chip}
                </button>
              );
            })}
          </div>
        </section>

        {!hasAttachments && (
          <div className="flex justify-start">
            <button
              type="button"
              onClick={() => detailMediaInputRef.current?.click()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3.5 text-xs font-medium text-[#4a443b] ${TACTILE_LIGHT}`}
            >
              <Plus className="h-3.5 w-3.5" />
              Add media
            </button>
          </div>
        )}

        {detailError && !detailLoading && (
          <section
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] border border-rose-200 bg-rose-50/80 px-4 py-3 text-xs text-rose-900"
          >
            <span className="min-w-0 break-words">{detailError}</span>
            {onReloadDetail && (
              <button
                type="button"
                onClick={onReloadDetail}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-full border border-rose-300 bg-white px-3 text-xs font-semibold text-rose-900 hover:bg-rose-50"
              >
                <RefreshCw className="h-3 w-3" />
                Reload
              </button>
            )}
          </section>
        )}

        {detailLoading && !showExtracted && (
          <section
            aria-live="polite"
            aria-label="Loading extracted content"
            className="space-y-2.5 rounded-[20px] border border-[#e6dfd1] bg-[#fbf8f1] p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[#6a6359]">
                Loading extracted content…
              </span>
            </div>
            <div className="space-y-2" aria-hidden="true">
              <div className="h-3 w-2/3 animate-pulse rounded-full bg-[#ebe3d5] motion-reduce:animate-none" />
              <div className="h-3 w-full animate-pulse rounded-full bg-[#efe8db] motion-reduce:animate-none" />
              <div className="h-3 w-4/5 animate-pulse rounded-full bg-[#efe8db] motion-reduce:animate-none" />
            </div>
          </section>
        )}

        {standaloneTranscript && (
          <section className="space-y-2.5 rounded-[20px] border border-[#e6dfd1] bg-[#fbf8f1] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className="text-[12px] font-semibold text-[#181614]">
                  Transcript
                </p>
                <span className="rounded-full bg-[#efe7d8] px-2 py-0.5 text-[10px] font-medium text-[#5c5344]">
                  Derived
                </span>
              </div>
              {transcriptMeta && (
                <span className="rounded-full border border-[#e3dbcd] bg-white px-2 py-0.5 font-mono text-[10.5px] text-[#4a443b]">
                  {transcriptMeta}
                </span>
              )}
            </div>
            <div className="max-h-[420px] overflow-y-auto rounded-xl border border-[#e6dfd1] bg-white p-3">
              <pre className="whitespace-pre-wrap break-words font-sans text-[13.5px] leading-relaxed text-[#24211d]">
                {transcriptExpanded ||
                standaloneTranscript.text.length <= EXTRACT_PREVIEW_CHARS
                  ? standaloneTranscript.text
                  : `${standaloneTranscript.text.slice(0, EXTRACT_PREVIEW_CHARS).trimEnd()}…`}
              </pre>
            </div>
            {standaloneTranscript.text.length > EXTRACT_PREVIEW_CHARS && (
              <button
                type="button"
                aria-expanded={transcriptExpanded}
                onClick={() => setTranscriptExpanded((v) => !v)}
                className="inline-flex min-h-[40px] items-center rounded-full px-2.5 text-[11.5px] font-semibold text-[#4a443b] hover:bg-[#efe7d8]"
              >
                {transcriptExpanded ? "Show less" : "Show full transcript"}
              </button>
            )}
          </section>
        )}

        {showExtracted && extracted && (
          <section className="space-y-3 rounded-[20px] border border-[#e6dfd1] bg-[#fbf8f1] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className="text-[12px] font-semibold text-[#181614]">
                  Extracted content
                </p>
                <span className="rounded-full bg-[#efe7d8] px-2 py-0.5 text-[10px] font-medium text-[#5c5344]">
                  Derived
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#6a6359]">
                {extracted.extractor && (
                  <span className="rounded-full border border-[#e3dbcd] bg-white px-2 py-0.5 font-mono text-[10.5px] text-[#4a443b]">
                    {extracted.extractor}
                  </span>
                )}
                {extracted.extractedAt && (
                  <span>{formatRelativeTime(extracted.extractedAt)}</span>
                )}
              </div>
            </div>

            {extracted.imageDescription.trim() && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-[#6a6359]">
                  Image description
                </p>
                <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[#24211d]">
                  {extracted.imageDescription}
                </p>
              </div>
            )}

            {extracted.imageTags.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-[#6a6359]">Tags</p>
                <div className="flex flex-wrap gap-1.5">
                  {[...new Set(extracted.imageTags)].map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full border border-[#e3dbcd] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#4a443b]"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {extracted.ocrText.trim() && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-[#6a6359]">
                  OCR text
                </p>
                <div className="max-h-[420px] overflow-y-auto rounded-xl border border-[#e6dfd1] bg-white p-3">
                  <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-[#24211d]">
                    {ocrExpanded ||
                    extracted.ocrText.length <= EXTRACT_PREVIEW_CHARS
                      ? extracted.ocrText
                      : `${extracted.ocrText.slice(0, EXTRACT_PREVIEW_CHARS).trimEnd()}…`}
                  </pre>
                </div>
                {extracted.ocrText.length > EXTRACT_PREVIEW_CHARS && (
                  <button
                    type="button"
                    aria-expanded={ocrExpanded}
                    onClick={() => setOcrExpanded((v) => !v)}
                    className="inline-flex min-h-[40px] items-center rounded-full px-2.5 text-[11.5px] font-semibold text-[#4a443b] hover:bg-[#efe7d8]"
                  >
                    {ocrExpanded ? "Show less" : "Show full OCR text"}
                  </button>
                )}
              </div>
            )}

            {extracted.markdown.trim() && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-[#6a6359]">
                  Page text
                </p>
                <div className="max-h-[420px] overflow-y-auto rounded-xl border border-[#e6dfd1] bg-white p-3">
                  <pre className="whitespace-pre-wrap break-words font-sans text-[13.5px] leading-relaxed text-[#24211d]">
                    {markdownExpanded ||
                    extracted.markdown.length <= EXTRACT_PREVIEW_CHARS
                      ? extracted.markdown
                      : `${extracted.markdown.slice(0, EXTRACT_PREVIEW_CHARS).trimEnd()}…`}
                  </pre>
                </div>
                {extracted.markdown.length > EXTRACT_PREVIEW_CHARS && (
                  <button
                    type="button"
                    aria-expanded={markdownExpanded}
                    onClick={() => setMarkdownExpanded((v) => !v)}
                    className="inline-flex min-h-[40px] items-center rounded-full px-2.5 text-[11.5px] font-semibold text-[#4a443b] hover:bg-[#efe7d8]"
                  >
                    {markdownExpanded
                      ? "Show less"
                      : "Show full extracted text"}
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {item.lenses && item.lenses.length > 0 && (
          <section className="space-y-3">
            {item.lenses
              .filter((l) => l.kind === "evidence")
              .map((ev) => {
                const edited =
                  ev.originalBody !== undefined && ev.body !== ev.originalBody;
                const isEditing = editingReceiptKey === ev.key;
                return (
                  <div
                    key={ev.key}
                    className="rounded-[20px] border border-[#dce6dd] bg-[#f7faf7] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11.5px] font-medium text-emerald-800">
                        {ev.label} · Source quote
                      </p>
                      <div className="flex items-center gap-1.5">
                        {edited && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateItem((it) => ({
                                ...it,
                                lenses: it.lenses?.map((l) =>
                                  l.key === ev.key
                                    ? { ...l, body: l.originalBody ?? l.body }
                                    : l,
                                ),
                              }))
                            }
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 hover:bg-emerald-100"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            Reset
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setEditingReceiptKey(isEditing ? null : ev.key)
                          }
                          className="rounded-full px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 hover:bg-emerald-100"
                        >
                          {isEditing ? "Done" : "Edit"}
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 border-l-2 border-emerald-400 pl-3">
                      {isEditing ? (
                        <InlineEditableText
                          value={ev.body}
                          ariaLabel={ev.label}
                          onChange={(next) =>
                            onUpdateItem((it) => ({
                              ...it,
                              lenses: it.lenses?.map((l) =>
                                l.key === ev.key ? { ...l, body: next } : l,
                              ),
                            }))
                          }
                          className="font-mono text-[13px] leading-relaxed text-[#24211d]"
                        />
                      ) : (
                        <blockquote className="font-mono text-[13px] leading-relaxed text-[#24211d]">
                          {ev.body}
                        </blockquote>
                      )}
                    </div>
                  </div>
                );
              })}

            {item.lenses.some((l) => l.kind === "ai") && (
              <div className="rounded-[20px] border border-[#e6dfd1] bg-white p-4">
                <div className="flex items-center justify-between gap-2 pb-2">
                  <p className="text-[12px] font-semibold text-[#181614]">
                    Steal lenses
                  </p>
                  <span className="rounded-full bg-[#f4eee2] px-2 py-0.5 text-[10px] font-medium text-[#5c5344]">
                    AI interpretation
                  </span>
                </div>
                <div className="divide-y divide-[#f2ede3]">
                  {item.lenses
                    .filter((l) => l.kind === "ai")
                    .map((lens) => {
                      const isReadOnly = lens.key === "ai_receipts";
                      const edited =
                        !isReadOnly &&
                        lens.originalBody !== undefined &&
                        lens.body !== lens.originalBody;
                      return (
                        <div
                          key={lens.key}
                          className="flex items-start gap-2.5 py-2.5"
                        >
                          <span
                            className={`mt-2 h-2 w-2 shrink-0 rounded-full ${lens.dot}`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12.5px] font-semibold text-[#181614]">
                                {lens.label}
                              </span>
                              {edited && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateItem((it) => ({
                                      ...it,
                                      lenses: it.lenses?.map((l) =>
                                        l.key === lens.key
                                          ? {
                                              ...l,
                                              body: l.originalBody ?? l.body,
                                            }
                                          : l,
                                      ),
                                    }))
                                  }
                                  className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium text-[#6a6359] hover:bg-[#f2ece0] hover:text-[#181614]"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" />
                                  Reset
                                </button>
                              )}
                            </div>
                            {isReadOnly ? (
                              <p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-[#453f37]">
                                {lens.body}
                              </p>
                            ) : (
                              <InlineEditableText
                                value={lens.body}
                                ariaLabel={lens.label}
                                onChange={(next) =>
                                  onUpdateItem((it) => ({
                                    ...it,
                                    lenses: it.lenses?.map((l) =>
                                      l.key === lens.key
                                        ? { ...l, body: next }
                                        : l,
                                    ),
                                  }))
                                }
                                className="mt-0.5 text-sm leading-relaxed text-[#453f37]"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </section>
        )}

        {canRetry && !isAttentionStatus && !isQueuedStatus && (
          <div className="flex flex-col items-start gap-2 border-t border-[#e9e2d5] pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              {retryFeedback && (
                <p
                  role={retryFeedback.error ? "alert" : "status"}
                  className={`text-xs font-medium ${
                    retryFeedback.error ? "text-rose-700" : "text-emerald-700"
                  }`}
                >
                  {retryFeedback.message}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onRetry}
              disabled={retrying}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium text-[#575045] disabled:opacity-60 ${TACTILE_LIGHT}`}
            >
              {retrying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {retrying ? "Queuing…" : "Reprocess"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
