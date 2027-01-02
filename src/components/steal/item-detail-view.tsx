"use client";

import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  ImageOff,
  Link2,
  Loader2,
  Maximize2,
  Mic,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { resolveCollectionColor } from "@/lib/colors";
import {
  extractAllUrls,
  formatBytes,
  getAllItemUrls,
  getDomain,
  isRetryableItemKind,
  replaceUrlToken,
  stripUrls,
  WHY_CHIPS,
} from "@/lib/items";
import type { Attachment, Collection, SavedItem } from "@/lib/types";
import { AudioStrip } from "./audio-strip";
import { InlineEditableText } from "./inline-editable-text";
import { LinkPreviewCard } from "./link-preview-card";
import { StealMascot } from "./mascot";
import {
  TACTILE_DARK,
  TACTILE_GOLD,
  TACTILE_LIGHT,
  TACTILE_MINI,
  TACTILE_ROSE,
} from "./tactile";

const STUCK_RETRY_THRESHOLD_MS = 2 * 60 * 1000;
const TRANSCRIPT_PREVIEW_WORDS = 95;

function parseWhyState(raw: string): {
  activeChips: (typeof WHY_CHIPS)[number][];
  customEntries: string[];
} {
  const chipSet = new Set<(typeof WHY_CHIPS)[number]>();
  const customEntries: string[] = [];
  const seenCustom = new Set<string>();
  for (const part of raw.split(/\s*,\s*/)) {
    const clean = part.replace(/\s{2,}/g, " ").trim();
    if (!clean) continue;
    const matchedPreset = WHY_CHIPS.find(
      (c) => c.toLowerCase() === clean.toLowerCase(),
    );
    if (matchedPreset) {
      chipSet.add(matchedPreset);
    } else {
      const key = clean.toLowerCase();
      if (!seenCustom.has(key)) {
        seenCustom.add(key);
        customEntries.push(clean);
      }
    }
  }
  return {
    activeChips: WHY_CHIPS.filter((c) => chipSet.has(c)),
    customEntries,
  };
}

function buildWhyValue(
  activeChips: readonly string[],
  customEntries: readonly string[],
): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const entry of [...customEntries, ...activeChips]) {
    const clean = entry.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      parts.push(clean);
    }
  }
  return parts.join(", ");
}

function decodeTextDataUrl(url: string): string | null {
  if (!url.startsWith("data:")) return null;
  const commaIdx = url.indexOf(",");
  if (commaIdx === -1) return null;
  const meta = url.slice(5, commaIdx).toLowerCase();
  const payload = url.slice(commaIdx + 1);
  if (
    !meta.startsWith("text/") &&
    !meta.includes("json") &&
    !meta.includes("xml") &&
    !meta.includes("javascript") &&
    !meta.includes("csv")
  ) {
    return null;
  }
  try {
    if (meta.includes(";base64")) {
      const binary = atob(payload);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(payload);
  } catch {
    return null;
  }
}

function getFileTypeMeta(name: string, mime: string) {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  const m = mime.toLowerCase();
  if (ext === "pdf" || m === "application/pdf") {
    return {
      label: "PDF",
      badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
      Icon: FileText,
    };
  }
  if (ext === "fig" || ext === "sketch" || ext === "xd") {
    return {
      label: ext.toUpperCase(),
      badgeClass: "bg-violet-100 text-violet-800 border-violet-200",
      Icon: Sparkles,
    };
  }
  if (
    ext === "json" ||
    ext === "ts" ||
    ext === "js" ||
    ext === "css" ||
    ext === "html"
  ) {
    return {
      label: ext.toUpperCase(),
      badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
      Icon: FileCode2,
    };
  }
  if (ext === "zip" || ext === "tar" || ext === "gz" || m.includes("zip")) {
    return {
      label: ext.toUpperCase() || "ZIP",
      badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
      Icon: FileArchive,
    };
  }
  if (
    ext === "csv" ||
    ext === "xlsx" ||
    m.includes("csv") ||
    m.includes("spreadsheet")
  ) {
    return {
      label: ext.toUpperCase() || "CSV",
      badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
      Icon: FileSpreadsheet,
    };
  }
  if (m.startsWith("video/") || ["mp4", "mov", "webm", "mkv"].includes(ext)) {
    return {
      label: ext.toUpperCase() || "VIDEO",
      badgeClass: "bg-[#1b1a17] text-[#ffd428] border-[#181614]",
      Icon: Film,
    };
  }
  return {
    label: ext ? ext.slice(0, 5).toUpperCase() : "FILE",
    badgeClass: "bg-[#ece5d7] text-[#3d372f] border-[#d8cebd]",
    Icon: FileText,
  };
}

function truncateTranscriptWords(
  text: string,
  maxWords: number,
): {
  preview: string;
  truncated: boolean;
  wordCount: number;
} {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return { preview: text, truncated: false, wordCount: words.length };
  }
  let seen = 0;
  let cutIndex = text.length;
  const re = /\S+/g;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    seen += 1;
    if (seen === maxWords) {
      cutIndex = match.index + match[0].length;
      break;
    }
    match = re.exec(text);
  }
  return {
    preview: `${text.slice(0, cutIndex).trimEnd()}…`,
    truncated: true,
    wordCount: words.length,
  };
}

function renderTranscriptLines(text: string) {
  const occurrences = new Map<string, number>();
  const makeKey = (prefix: string, raw: string) => {
    const base = `${prefix}-${raw.slice(0, 24)}`;
    const count = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, count);
    return `${base}-${count}`;
  };
  return text.split("\n").map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return <div key={makeKey("sp", "gap")} className="h-2" />;
    const tsMatch = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.*)$/.exec(trimmed);
    if (tsMatch) {
      return (
        <div
          key={makeKey("ts", `${tsMatch[1]}-${tsMatch[2]}`)}
          className="flex items-start gap-2.5 py-1"
        >
          <span className="mt-0.5 shrink-0 rounded-full border border-[#dfd5c3] bg-[#f4eee2] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#575045] tabular-nums">
            {tsMatch[1]}
          </span>
          <p
            dir="auto"
            className="min-w-0 flex-1 text-[14px] leading-relaxed text-[#24211d]"
          >
            {tsMatch[2]}
          </p>
        </div>
      );
    }
    return (
      <p
        key={makeKey("ln", trimmed)}
        dir="auto"
        className="py-0.5 text-[14px] leading-relaxed text-[#24211d]"
      >
        {trimmed}
      </p>
    );
  });
}

function splitLensLines(body: string): string[] {
  const byNewline = body
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (byNewline.length > 1) return byNewline;
  return [body];
}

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
  canRenameAttachments = true,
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
  canRenameAttachments?: boolean;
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
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingOriginalUrl, setEditingOriginalUrl] = useState<string | null>(
    null,
  );
  const [editingUrlDraft, setEditingUrlDraft] = useState("");
  const [addingLinks, setAddingLinks] = useState(false);
  const [addLinksDraft, setAddLinksDraft] = useState("");
  const [customWhyDraft, setCustomWhyDraft] = useState("");
  const [editingReceiptKey, setEditingReceiptKey] = useState<string | null>(
    null,
  );
  const [renamingAttachmentId, setRenamingAttachmentId] = useState<
    string | null
  >(null);
  const [previewFile, setPreviewFile] = useState<Attachment | null>(null);
  // Collapsible secondary sections — ALL minimized by default to keep the view calm!
  const [whyOpen, setWhyOpen] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [lensesOpen, setLensesOpen] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);

  const [noteFocused, setNoteFocused] = useState(false);
  const [brokenImgUrls, setBrokenImgUrls] = useState<Record<string, boolean>>(
    {},
  );
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isScrolled, setIsScrolled] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const addLinksTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyText = (key: string, text: string) => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedKey(key);
        onTick();
        if (copyTimerRef.current !== null)
          window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(
          () => setCopiedKey(null),
          1600,
        );
      })
      .catch(() => {});
  };

  const attachments = item.attachments ?? [];
  const imageAttachments = attachments.filter((a) => a.kind === "image");
  const fileAttachments = attachments.filter((a) => a.kind === "file");
  const viewableImages = useMemo(
    () =>
      imageAttachments.filter(
        (a) => Boolean(a.previewUrl) && !brokenImgUrls[a.previewUrl ?? ""],
      ),
    [imageAttachments, brokenImgUrls],
  );

  useEffect(() => {
    if (!addingLinks) return;
    const raf = window.requestAnimationFrame(() => {
      const el = addLinksTextareaRef.current;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      el.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [addingLinks]);

  useEffect(() => {
    if (lightboxIdx === null && previewFile === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (lightboxIdx !== null) setLightboxIdx(null);
        if (previewFile !== null) setPreviewFile(null);
      } else if (
        lightboxIdx !== null &&
        e.key === "ArrowRight" &&
        viewableImages.length > 1
      ) {
        setLightboxIdx((idx) =>
          idx === null ? null : (idx + 1) % viewableImages.length,
        );
      } else if (
        lightboxIdx !== null &&
        e.key === "ArrowLeft" &&
        viewableImages.length > 1
      ) {
        setLightboxIdx((idx) =>
          idx === null
            ? null
            : (idx - 1 + viewableImages.length) % viewableImages.length,
        );
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lightboxIdx, previewFile, viewableImages.length]);

  const allUrls = useMemo(() => getAllItemUrls(item), [item]);
  const parsedAddUrls = useMemo(
    () => extractAllUrls(addLinksDraft),
    [addLinksDraft],
  );
  const urlEdited = Boolean(
    item.originalUrl && (item.url ?? "").trim() !== item.originalUrl,
  );

  const commitAddLinks = () => {
    const newUrls = extractAllUrls(addLinksDraft);
    if (newUrls.length === 0) return;
    onUpdateItem((it) => {
      const existing = getAllItemUrls(it);
      const merged = [...existing];
      for (const u of newUrls) {
        if (!merged.includes(u)) merged.push(u);
      }
      const [primary, ...rest] = merged;
      return {
        ...it,
        url: primary,
        originalUrl: it.originalUrl ?? primary,
        domain: primary ? getDomain(primary) : it.domain,
        extraUrls: rest.length > 0 ? rest : undefined,
      };
    });
    setAddLinksDraft("");
    setAddingLinks(false);
    onTick();
  };

  const commitEditUrl = (originalUrl: string) => {
    const parsed = extractAllUrls(editingUrlDraft);
    if (parsed.length === 0) {
      setEditingOriginalUrl(null);
      return;
    }
    onUpdateItem((it) => {
      const current = getAllItemUrls(it);
      const next: string[] = [];
      for (const cur of current) {
        if (cur === originalUrl) {
          for (const p of parsed) {
            if (!next.includes(p)) next.push(p);
          }
        } else if (!next.includes(cur)) {
          next.push(cur);
        }
      }
      const [primary, ...rest] = next;
      const nextNote = replaceUrlToken(it.note, originalUrl, parsed.join("\n"));
      return {
        ...it,
        url: primary,
        note: nextNote,
        domain: primary ? getDomain(primary) : undefined,
        extraUrls: rest.length > 0 ? rest : undefined,
      };
    });
    setEditingOriginalUrl(null);
    onTick();
  };

  const removeUrlAt = (idx: number) => {
    onUpdateItem((it) => {
      const all = getAllItemUrls(it);
      const removed = all[idx];
      const current = all.filter((_, i) => i !== idx);
      const [primary, ...rest] = current;
      const nextNote =
        removed && it.note.includes(removed)
          ? stripUrls(it.note, [removed])
          : it.note;
      return {
        ...it,
        url: primary,
        note: nextNote,
        domain: primary ? getDomain(primary) : undefined,
        extraUrls: rest.length > 0 ? rest : undefined,
      };
    });
    onTick();
  };

  const transcript = item.transcript?.text.trim() ? item.transcript : null;
  const transcriptMeta = transcript
    ? [transcript.provider, transcript.model]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(" · ")
    : "";
  const transcriptStats = transcript
    ? truncateTranscriptWords(transcript.text, TRANSCRIPT_PREVIEW_WORDS)
    : null;

  const rawStatus =
    item.rawStatus ??
    (item.status === "failed"
      ? "failed"
      : item.status === "queued"
        ? "pending"
        : "completed");
  const isAttentionStatus = rawStatus === "failed" || rawStatus === "partial";
  const isQueuedStatus = rawStatus === "pending" || rawStatus === "processing";
  const isRetryableKind = isRetryableItemKind(item.kind);
  const canRetry = Boolean(onRetry) && isRetryableKind;
  const createdTs = item.createdAtIso ? Date.parse(item.createdAtIso) : NaN;
  const isStuckCandidate =
    isQueuedStatus &&
    (Number.isNaN(createdTs) ||
      Date.now() - createdTs > STUCK_RETRY_THRESHOLD_MS);

  const { activeChips: activeWhyChips, customEntries: customWhyEntries } =
    parseWhyState(item.why ?? "");
  const allWhyLabels = [...activeWhyChips, ...customWhyEntries];
  const hasNote = Boolean(item.note.trim());
  const whySummary =
    allWhyLabels.length > 0
      ? allWhyLabels.join(", ")
      : "Tap to tag or add a reason";

  const commitCustomWhy = () => {
    const raw = customWhyDraft.trim();
    if (!raw) return;
    const incoming = raw
      .split(/\s*,\s*/)
      .map((s) => s.replace(/\s{2,}/g, " ").trim())
      .filter(Boolean);
    if (incoming.length === 0) return;
    onUpdateItem((it) => {
      const { activeChips, customEntries } = parseWhyState(it.why ?? "");
      const nextChips = new Set<string>(activeChips);
      const nextCustom = [...customEntries];
      for (const entry of incoming) {
        const matchedPreset = WHY_CHIPS.find(
          (c) => c.toLowerCase() === entry.toLowerCase(),
        );
        if (matchedPreset) {
          nextChips.add(matchedPreset);
        } else if (
          !nextCustom.some((c) => c.toLowerCase() === entry.toLowerCase())
        ) {
          nextCustom.push(entry);
        }
      }
      return {
        ...it,
        why: buildWhyValue([...nextChips], nextCustom),
      };
    });
    setCustomWhyDraft("");
    onTick();
  };

  const removeCustomWhy = (entry: string) => {
    onUpdateItem((it) => {
      const { activeChips, customEntries } = parseWhyState(it.why ?? "");
      const nextCustom = customEntries.filter(
        (c) => c.toLowerCase() !== entry.toLowerCase(),
      );
      return {
        ...it,
        why: buildWhyValue(activeChips, nextCustom),
      };
    });
    onTick();
  };

  const handleOpenFile = (att: Attachment) => {
    if (!att.previewUrl) return;
    if (/^https?:\/\//i.test(att.previewUrl)) {
      window.open(att.previewUrl, "_blank", "noopener,noreferrer");
      return;
    }
    setPreviewFile(att);
    onTick();
  };

  const statusPill =
    rawStatus === "failed"
      ? {
          label: "Failed",
          className: "border-rose-300 bg-rose-100 text-rose-900",
        }
      : rawStatus === "partial"
        ? {
            label: "Partial",
            className: "border-amber-300 bg-amber-100 text-amber-950",
          }
        : rawStatus === "processing"
          ? {
              label: "Processing",
              className: "border-[#e2c762] bg-[#fbf3d1] text-[#59440a]",
            }
          : rawStatus === "pending"
            ? {
                label: "Queued",
                className: "border-[#e2c762] bg-[#fbf3d1] text-[#59440a]",
              }
            : rawStatus === "preview_ready"
              ? {
                  label: "Preview ready",
                  className: "border-sky-200 bg-sky-50 text-sky-900",
                }
              : null;

  const evidenceLenses =
    item.lenses?.filter((l) => l.kind === "evidence") ?? [];
  const aiLenses = item.lenses?.filter((l) => l.kind === "ai") ?? [];

  const handleSheetScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setIsScrolled(e.currentTarget.scrollTop > 88);
    onScroll();
  };

  return (
    <div
      ref={scrollRef}
      role="dialog"
      aria-modal="true"
      aria-label={item.title || "Item details"}
      onScroll={handleSheetScroll}
      className="steal-sheet fixed inset-0 z-40 overflow-y-auto bg-[#f6f2ea]"
    >
      {/* Sticky tactile top bar */}
      <div className="sticky top-0 z-20 border-b border-[#e8e0d0] bg-[#f6f2ea]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-2.5 sm:px-8">
          <button
            type="button"
            onClick={onBack}
            className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold text-[#181614] ${TACTILE_LIGHT}`}
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>

          <div className="min-w-0 flex-1 text-center" aria-live="polite">
            {saveState === "saving" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e6d594] bg-[#fbf3d1] px-2.5 py-1 text-[11.5px] font-semibold text-[#5c480a]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#b7941a] motion-reduce:animate-none" />
                Saving…
              </span>
            ) : saveState === "saved" ? (
              <span className="steal-pop inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-800">
                <Check className="h-3.5 w-3.5" />
                Saved
              </span>
            ) : isScrolled ? (
              <p
                dir="auto"
                className="mx-auto max-w-[360px] truncate text-xs font-semibold text-[#181614]"
              >
                {item.title || "Untitled"}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onCopy}
              aria-label={copied ? "Copied for agent" : "Copy for agent"}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-xs font-bold ${
                copied
                  ? "border border-emerald-400 border-b-[2.5px] border-b-emerald-600 bg-emerald-50 text-emerald-900 shadow-[0_3px_8px_-3px_rgba(16,185,129,0.3)]"
                  : `text-[#181614] ${TACTILE_LIGHT}`
              }`}
            >
              {copied ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? (
                <span>Copied</span>
              ) : (
                <>
                  <span className="hidden sm:inline">Copy for agent</span>
                  <span className="sm:hidden">Copy</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onDelete}
              aria-label="Delete item"
              className={`flex h-11 w-11 items-center justify-center rounded-full text-[#575045] hover:border-rose-300 hover:border-b-rose-400 hover:bg-rose-50 hover:text-rose-800 ${TACTILE_LIGHT}`}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main sheet body */}
      <div className="mx-auto max-w-5xl space-y-5 px-4 pt-6 pb-28 sm:px-8">
        {/* Clean Hero Header (no redundant Link/Note/Image kind pill!) */}
        <header className="space-y-3.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setCollectionPickerOpen((v) => !v);
                onTick();
              }}
              aria-expanded={collectionPickerOpen}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3 text-[#181614] ${TACTILE_LIGHT}`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10"
                style={{
                  backgroundColor: resolveCollectionColor(
                    collectionMap[item.collectionId],
                  ).front,
                }}
              />
              <span className="max-w-[180px] truncate">
                {collectionMap[item.collectionId]?.name ?? "Unsorted"}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[#575045] transition-transform ${collectionPickerOpen ? "rotate-180" : ""}`}
              />
            </button>

            {statusPill && !(isAttentionStatus || isQueuedStatus) && (
              <span
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-bold ${statusPill.className}`}
              >
                <AlertCircle className="h-3 w-3" />
                {statusPill.label}
              </span>
            )}

            <span className="text-[11.5px] font-medium text-[#635b50]">
              {item.createdAt}
            </span>
          </div>

          {collectionPickerOpen && (
            <div
              role="listbox"
              aria-label="Choose collection"
              className="steal-pop flex flex-wrap gap-2 rounded-[20px] border border-[#e3dbcd] bg-[#fbf8f1] p-3"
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
                    className={`inline-flex min-h-[44px] items-center gap-2 rounded-full px-3.5 text-xs font-semibold ${
                      active ? TACTILE_DARK : `${TACTILE_LIGHT} text-[#2b2722]`
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full ring-1 ring-black/15"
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

          {/* Semantic Title */}
          <div className="min-w-0">
            {editingTitle ? (
              <InlineEditableText
                value={item.title}
                singleLine
                autoFocus
                ariaLabel="Reference title"
                placeholder="Untitled"
                onBlur={() => setEditingTitle(false)}
                onChange={(next) =>
                  onUpdateItem((it) => ({ ...it, title: next }))
                }
                className="text-[26px] font-bold leading-tight tracking-tight text-[#181614] sm:text-[30px]"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingTitle(true)}
                aria-label="Edit title"
                className="group -mx-1.5 flex w-full items-start gap-2 rounded-xl px-1.5 py-0.5 text-left transition-colors hover:bg-[#ece4d4]/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d6b22d]"
              >
                <h1
                  dir="auto"
                  className="min-w-0 flex-1 break-words text-[26px] font-extrabold leading-tight tracking-tight text-[#181614] sm:text-[30px]"
                >
                  {item.title || "Untitled"}
                </h1>
                <Pencil className="mt-2 h-4 w-4 shrink-0 text-[#756d61] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
              </button>
            )}
          </div>
        </header>

        {/* Status / Error Banner — calm single border, one mascot only when queued */}
        {(isAttentionStatus || isQueuedStatus) && (
          <section
            aria-live="polite"
            className={`rounded-[20px] border p-4 ${
              rawStatus === "failed"
                ? "border-rose-200 bg-rose-50/90 text-rose-950"
                : rawStatus === "partial"
                  ? "border-amber-200 bg-amber-50/90 text-amber-950"
                  : "border-[#e6d594] bg-[#fcf5d8] text-[#3d310a]"
            }`}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <div className="mt-0.5 shrink-0">
                  {isQueuedStatus ? (
                    <StealMascot mood="queued" size={28} />
                  ) : (
                    <AlertCircle
                      className={`mt-0.5 h-4 w-4 ${
                        rawStatus === "failed"
                          ? "text-rose-700"
                          : "text-amber-800"
                      }`}
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-[13.5px] font-semibold">
                    {rawStatus === "failed"
                      ? "Processing failed — original item is safe"
                      : rawStatus === "partial"
                        ? "Partially processed"
                        : rawStatus === "processing"
                          ? "Processing in the background…"
                          : isStuckCandidate
                            ? "Still waiting in the queue"
                            : "Queued for processing"}
                  </p>
                  {rawStatus === "failed" && !item.lastError && (
                    <p className="text-xs leading-relaxed opacity-80">
                      Automatic enrichment did not finish. Original links and
                      files are preserved.
                    </p>
                  )}
                  {rawStatus === "partial" && !item.lastError && (
                    <p className="text-xs leading-relaxed opacity-80">
                      Some enrichment steps completed while others were skipped
                      or timed out.
                    </p>
                  )}
                  {item.lastError &&
                    (() => {
                      const errText = item.lastError;
                      return (
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <p
                            dir="ltr"
                            className="min-w-0 flex-1 break-words font-mono text-[11.5px] leading-relaxed text-[#3d352e]"
                          >
                            {errText}
                          </p>
                          <button
                            type="button"
                            onClick={() => copyText("err", errText)}
                            aria-label="Copy error details"
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#5c554a] transition-colors hover:bg-black/5 hover:text-[#181614]"
                          >
                            {copiedKey === "err" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      );
                    })()}
                </div>
              </div>

              {canRetry && (isAttentionStatus || isStuckCandidate) && (
                <button
                  type="button"
                  onClick={onRetry}
                  disabled={retrying}
                  className={`inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-bold disabled:opacity-60 ${
                    rawStatus === "failed"
                      ? TACTILE_ROSE
                      : isAttentionStatus
                        ? TACTILE_DARK
                        : TACTILE_LIGHT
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
                className={`mt-3 rounded-xl px-3 py-2 text-xs font-semibold ${
                  retryFeedback.error
                    ? "bg-rose-100 text-rose-900"
                    : "bg-emerald-100 text-emerald-900"
                }`}
              >
                {retryFeedback.message}
              </p>
            )}
          </section>
        )}

        {/* Links — instant previews + multi-link add (comma / space / newline) */}
        {(allUrls.length > 0 || addingLinks || urlEdited) && (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#5c554a]">
                {allUrls.length > 1 ? `Links (${allUrls.length})` : "Link"}
              </p>
              <button
                type="button"
                onClick={() => {
                  setAddingLinks((v) => !v);
                  onTick();
                }}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-[#5c554a] transition-colors hover:bg-[#ebe4d6] hover:text-[#181614]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add link
              </button>
            </div>

            <div className="space-y-2.5">
              {allUrls.map((u, idx) =>
                editingOriginalUrl === u ? (
                  <div
                    key={`edit-${u}`}
                    className="space-y-2 rounded-[20px] border border-[#d6b22d] bg-white p-3"
                  >
                    <input
                      type="text"
                      // biome-ignore lint/a11y/noAutofocus: explicit edit trigger
                      autoFocus
                      value={editingUrlDraft}
                      aria-label="Edit URL"
                      placeholder="https://… (separate multiple with commas or spaces)"
                      onChange={(e) => setEditingUrlDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitEditUrl(u);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingOriginalUrl(null);
                        }
                      }}
                      className="min-h-[44px] w-full rounded-xl border border-[#e3dbcd] bg-[#fdfbf6] px-3 text-xs font-medium text-[#24211d] placeholder:text-[#756d61] focus:border-[#d6b22d] focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingOriginalUrl(null)}
                        className={`inline-flex min-h-[36px] items-center rounded-full px-3 text-xs font-bold ${TACTILE_MINI}`}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => commitEditUrl(u)}
                        className={`inline-flex min-h-[36px] items-center rounded-full px-3.5 text-xs font-bold ${TACTILE_DARK}`}
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <LinkPreviewCard
                    key={u}
                    url={u}
                    copied={copiedKey === `url-${idx}`}
                    onCopy={() => copyText(`url-${idx}`, u)}
                    onEdit={() => {
                      setEditingOriginalUrl(u);
                      setEditingUrlDraft(u);
                    }}
                    onRemove={
                      allUrls.length > 1 || idx > 0
                        ? () => {
                            if (editingOriginalUrl === u) {
                              setEditingOriginalUrl(null);
                            }
                            removeUrlAt(idx);
                          }
                        : undefined
                    }
                  />
                ),
              )}
            </div>

            {addingLinks && (
              <div className="steal-pop space-y-2.5 rounded-[20px] border border-[#d6b22d] bg-[#fdfaf0] p-3">
                <textarea
                  ref={addLinksTextareaRef}
                  rows={2}
                  value={addLinksDraft}
                  onChange={(e) => setAddLinksDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      commitAddLinks();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setAddingLinks(false);
                    }
                  }}
                  placeholder="Paste one or more URLs separated by commas, spaces, or new lines…"
                  aria-label="Add one or more URLs"
                  className="w-full resize-none rounded-xl border border-[#e3dbcd] bg-white px-3 py-2.5 text-xs font-medium text-[#24211d] placeholder:text-[#756d61] focus:border-[#d6b22d] focus:outline-none"
                />
                {parsedAddUrls.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {parsedAddUrls.map((pu) => (
                      <span
                        key={pu}
                        className="inline-flex items-center gap-1 rounded-full border border-[#d6b22d] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#181614]"
                      >
                        <Link2 className="h-3 w-3 text-[#b89515]" />
                        {getDomain(pu)}
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#5e574c]">
                    {parsedAddUrls.length > 0
                      ? `${parsedAddUrls.length} ${parsedAddUrls.length === 1 ? "link" : "links"} detected`
                      : "Tip: paste comma- or space-separated links"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAddingLinks(false);
                        setAddLinksDraft("");
                      }}
                      className={`inline-flex min-h-[38px] items-center rounded-full px-3 text-xs font-bold ${TACTILE_MINI}`}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={parsedAddUrls.length === 0}
                      onClick={commitAddLinks}
                      className={`inline-flex min-h-[38px] items-center rounded-full px-4 text-xs font-bold disabled:opacity-45 ${TACTILE_DARK}`}
                    >
                      Add
                      {parsedAddUrls.length > 1
                        ? ` (${parsedAddUrls.length})`
                        : ""}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {urlEdited && item.originalUrl && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/75 px-3 py-2 text-[11.5px] text-amber-950">
                <p className="min-w-0 flex-1 break-all">
                  <span className="font-bold">Original saved URL: </span>
                  <span dir="ltr" className="font-mono text-[11px]">
                    {item.originalUrl}
                  </span>
                </p>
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
                  className={`inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full px-3 text-[11px] font-bold ${TACTILE_MINI}`}
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset URL
                </button>
              </div>
            )}
          </section>
        )}

        {/* Detail loading skeleton */}
        {detailLoading && (
          <output
            aria-label="Loading reference details"
            className="block space-y-3 rounded-[22px] border border-[#e6dfd1] bg-white p-4"
          >
            <div className="h-3 w-28 animate-pulse rounded-full bg-[#efe7d8] motion-reduce:animate-none" />
            <div className="h-4 w-full animate-pulse rounded-full bg-[#f4eee2] motion-reduce:animate-none" />
            <div className="h-4 w-4/5 animate-pulse rounded-full bg-[#f4eee2] motion-reduce:animate-none" />
          </output>
        )}

        {/* Detail load error */}
        {detailError && !detailLoading && (
          <section
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] border border-rose-300 border-b-[2.5px] border-b-rose-400 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-950"
          >
            <span className="min-w-0 break-words">{detailError}</span>
            {onReloadDetail && (
              <button
                type="button"
                onClick={onReloadDetail}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold ${TACTILE_MINI}`}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload
              </button>
            )}
          </section>
        )}

        {/* Voice memo player */}
        {item.voiceMemo && (
          <section className="space-y-2.5 rounded-[22px] border border-[#e6dfd1] bg-white p-4 shadow-[0_4px_14px_-10px_rgba(24,20,14,0.18)]">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-bold text-[#181614]">
                <Mic className="h-3.5 w-3.5 text-violet-700" />
                Voice memo
              </p>
              <span className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[10.5px] font-semibold text-violet-900">
                Original audio
              </span>
            </div>
            <AudioStrip memo={item.voiceMemo} />
            {item.voiceMemo.note?.trim() && (
              <div className="pt-1">
                <p className="text-[11px] font-semibold text-[#5c554a]">
                  Memo note
                </p>
                {canRenameAttachments ? (
                  <InlineEditableText
                    value={item.voiceMemo.note}
                    spellCheck
                    ariaLabel="Voice memo note"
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
                    className="mt-1 text-sm leading-relaxed text-[#24211d]"
                  />
                ) : (
                  <p
                    dir="auto"
                    className="mt-1 whitespace-pre-line text-sm leading-relaxed text-[#24211d]"
                  >
                    {item.voiceMemo.note}
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        {/* Image Gallery — bento lead frame for odd counts + broken/missing fallbacks + lightbox */}
        {imageAttachments.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-[#5c554a]">
                Images ({imageAttachments.length})
              </p>
              <button
                type="button"
                onClick={() => detailMediaInputRef.current?.click()}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-[#5c554a] transition-colors hover:bg-[#ebe4d6] hover:text-[#181614]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>

            <div
              className={`grid gap-3 ${
                imageAttachments.length === 1
                  ? "grid-cols-1"
                  : "grid-cols-1 sm:grid-cols-2"
              }`}
            >
              {imageAttachments.map((att, idx) => {
                const isLeadBento =
                  imageAttachments.length >= 3 &&
                  imageAttachments.length % 2 === 1 &&
                  idx === 0;
                const isBroken = Boolean(
                  att.previewUrl && brokenImgUrls[att.previewUrl],
                );
                const isMissingUrl = !att.previewUrl;
                const viewablePos = viewableImages.findIndex(
                  (v) => v.id === att.id,
                );

                return (
                  <figure
                    key={att.id}
                    className={`group overflow-hidden rounded-[20px] border border-[#e5ddd0] bg-white ${
                      isLeadBento ? "sm:col-span-2" : ""
                    }`}
                  >
                    {isMissingUrl || isBroken ? (
                      <div className="flex min-h-[132px] flex-col items-center justify-center gap-2 bg-[#f5f0e7] px-4 py-5 text-center">
                        <ImageOff className="h-5 w-5 text-[#756d61]" />
                        <div className="space-y-0.5">
                          <p className="text-xs font-semibold text-[#2b2722]">
                            {isBroken
                              ? "Preview failed to load"
                              : "Image preview unavailable"}
                          </p>
                          <p className="text-[11px] text-[#665e52]">
                            {isBroken
                              ? "Signed URL expired or returned 404."
                              : "No signed preview URL available."}
                          </p>
                        </div>
                        {onReloadDetail && (
                          <button
                            type="button"
                            onClick={() => {
                              const failedUrl = att.previewUrl;
                              if (failedUrl) {
                                setBrokenImgUrls((prev) => {
                                  const next = { ...prev };
                                  delete next[failedUrl];
                                  return next;
                                });
                              }
                              onReloadDetail();
                            }}
                            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3 text-[11px] font-bold ${TACTILE_MINI}`}
                          >
                            <RefreshCw className="h-3 w-3" />
                            Reload preview
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="relative bg-[#f4efe6]">
                        <button
                          type="button"
                          onClick={() => setLightboxIdx(viewablePos)}
                          aria-label={`View ${att.name} full size`}
                          className="block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#d6b22d]"
                        >
                          <img
                            src={att.previewUrl}
                            alt={att.name}
                            onError={() => {
                              const failedUrl = att.previewUrl;
                              if (!failedUrl) return;
                              setBrokenImgUrls((prev) => ({
                                ...prev,
                                [failedUrl]: true,
                              }));
                            }}
                            className={`w-full transition-transform duration-200 group-hover:scale-[1.01] motion-reduce:transition-none ${
                              imageAttachments.length === 1
                                ? "max-h-[300px] min-h-[180px] object-contain"
                                : isLeadBento
                                  ? "h-56 object-contain sm:h-64"
                                  : "h-48 object-contain"
                            }`}
                          />
                          <span className="pointer-events-none absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-full border border-white/25 bg-[#181614]/75 px-2.5 py-1 text-[10.5px] font-semibold text-white opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                            <Maximize2 className="h-3 w-3" />
                            Zoom
                          </span>
                        </button>
                      </div>
                    )}

                    <figcaption className="flex items-center justify-between gap-2 border-t border-[#efe9dc] px-3 py-1.5">
                      {renamingAttachmentId === att.id ? (
                        <InlineEditableText
                          value={att.name}
                          singleLine
                          autoFocus
                          ariaLabel="Attachment caption"
                          onBlur={() => setRenamingAttachmentId(null)}
                          onChange={(next) =>
                            onUpdateItem((it) => ({
                              ...it,
                              attachments: it.attachments?.map((a) =>
                                a.id === att.id ? { ...a, name: next } : a,
                              ),
                            }))
                          }
                          className="min-w-0 flex-1 text-xs font-medium text-[#2b2722]"
                        />
                      ) : (
                        <span
                          dir="auto"
                          className="min-w-0 flex-1 truncate text-xs font-medium text-[#3d372f]"
                        >
                          {att.name}
                        </span>
                      )}
                      <span className="shrink-0 text-[11px] text-[#7a7266] tabular-nums">
                        {formatBytes(att.size)}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {att.previewUrl && !isBroken && (
                          <a
                            href={att.previewUrl}
                            download={att.name}
                            aria-label={`Download ${att.name}`}
                            title={`Download ${att.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-full text-[#7a7266] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                        )}
                        {canRenameAttachments && (
                          <button
                            type="button"
                            onClick={() => setRenamingAttachmentId(att.id)}
                            aria-label={`Rename ${att.name}`}
                            title={`Rename ${att.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-full text-[#7a7266] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(att)}
                          aria-label={`Remove ${att.name}`}
                          className="flex h-7 w-7 items-center justify-center rounded-full text-[#7a7266] transition-colors hover:bg-rose-50 hover:text-rose-700"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          </section>
        )}

        {/* File Attachments */}
        {fileAttachments.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-[#5c554a]">
                Files ({fileAttachments.length})
              </p>
              {imageAttachments.length === 0 && (
                <button
                  type="button"
                  onClick={() => detailMediaInputRef.current?.click()}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-[#5c554a] transition-colors hover:bg-[#ebe4d6] hover:text-[#181614]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              )}
            </div>

            <div className="space-y-2">
              {fileAttachments.map((att) => {
                const meta = getFileTypeMeta(att.name, att.mime);
                const FileIcon = meta.Icon;
                return (
                  <div
                    key={att.id}
                    className="flex items-center gap-3 rounded-[20px] border border-[#e3dbcd] bg-white p-3 shadow-[0_3px_10px_-8px_rgba(24,20,14,0.18)]"
                  >
                    <div
                      className={`flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-2xl border ${meta.badgeClass}`}
                    >
                      <FileIcon className="h-4 w-4" />
                      <span className="mt-0.5 text-[8.5px] font-extrabold leading-none tracking-wide">
                        {meta.label}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      {renamingAttachmentId === att.id ? (
                        <InlineEditableText
                          value={att.name}
                          singleLine
                          autoFocus
                          ariaLabel="File name"
                          onBlur={() => setRenamingAttachmentId(null)}
                          onChange={(next) =>
                            onUpdateItem((it) => ({
                              ...it,
                              attachments: it.attachments?.map((a) =>
                                a.id === att.id ? { ...a, name: next } : a,
                              ),
                            }))
                          }
                          className="text-sm font-bold text-[#181614]"
                        />
                      ) : att.previewUrl ? (
                        <button
                          type="button"
                          onClick={() => handleOpenFile(att)}
                          className="block w-full truncate text-left text-sm font-bold text-[#181614] hover:underline hover:decoration-[#d6b22d] hover:underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d6b22d]"
                        >
                          {att.name}
                        </button>
                      ) : (
                        <p className="truncate text-sm font-bold text-[#181614]">
                          {att.name}
                        </p>
                      )}
                      <p className="mt-0.5 flex flex-col gap-0.5 text-[11.5px] text-[#5e574c] tabular-nums sm:flex-row sm:flex-wrap sm:items-center sm:gap-1.5">
                        <span className="whitespace-nowrap">
                          {formatBytes(att.size)}
                        </span>
                        <span aria-hidden="true" className="hidden sm:inline">
                          ·
                        </span>
                        <span>
                          {att.previewUrl
                            ? "Ready to open"
                            : "Stored · preview unavailable"}
                        </span>
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {att.previewUrl && (
                        <button
                          type="button"
                          onClick={() => handleOpenFile(att)}
                          aria-label={`Open ${att.name}`}
                          className={`inline-flex h-9 items-center gap-1 rounded-full px-3 text-[11.5px] font-bold ${TACTILE_MINI}`}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">Open</span>
                        </button>
                      )}
                      {att.previewUrl && (
                        <a
                          href={att.previewUrl}
                          download={att.name}
                          aria-label={`Download ${att.name}`}
                          title={`Download ${att.name}`}
                          className={`inline-flex h-9 w-9 items-center justify-center rounded-full ${TACTILE_MINI}`}
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {canRenameAttachments && (
                        <button
                          type="button"
                          onClick={() => setRenamingAttachmentId(att.id)}
                          aria-label={`Rename ${att.name}`}
                          title={`Rename ${att.name}`}
                          className="flex h-9 w-9 items-center justify-center rounded-full text-[#5e574c] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveAttachment(att)}
                        aria-label={`Remove ${att.name}`}
                        className="flex h-9 w-9 items-center justify-center rounded-full text-[#5e574c] hover:bg-rose-50 hover:text-rose-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Your note (always calmly visible) */}
        <section
          className={`rounded-[18px] border transition-colors ${
            hasNote || noteFocused
              ? "border-[#e5ddd0] bg-white px-4 py-3.5"
              : "border-[#e5ddd0] bg-[#faf7f1] px-4 py-2.5"
          }`}
        >
          <p className="text-xs font-semibold text-[#5c554a]">Your note</p>
          <InlineEditableText
            value={item.note}
            spellCheck
            ariaLabel="Your note"
            placeholder="Write down what stood out…"
            onBlur={() => setNoteFocused(false)}
            onChange={(next) => {
              setNoteFocused(true);
              onUpdateItem((it) => ({ ...it, note: next }));
            }}
            className={`mt-1 text-[15px] leading-relaxed text-[#24211d] ${
              hasNote || noteFocused ? "min-h-[36px]" : "min-h-[26px]"
            }`}
          />
        </section>

        {/* Quiet inline add actions when links or media are empty */}
        {(allUrls.length === 0 || attachments.length === 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {allUrls.length === 0 && !addingLinks && (
              <button
                type="button"
                onClick={() => {
                  setAddingLinks(true);
                  onTick();
                }}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#e3dbcd] bg-white/80 px-3 text-xs font-medium text-[#4f483e] transition-colors hover:bg-white hover:text-[#181614]"
              >
                <Link2 className="h-3.5 w-3.5" />
                Add link
              </button>
            )}
            {attachments.length === 0 && (
              <button
                type="button"
                onClick={() => detailMediaInputRef.current?.click()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#e3dbcd] bg-white/80 px-3 text-xs font-medium text-[#4f483e] transition-colors hover:bg-white hover:text-[#181614]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add media
              </button>
            )}
          </div>
        )}

        {/* COLLAPSIBLE SECTIONS — unified calm palette, no duplicate text when expanded */}
        <div className="divide-y divide-[#ece5d7] overflow-hidden rounded-[20px] border border-[#e5ddd0] bg-white">
          {/* 1. Why you stole this (collapsed by default) */}
          <section>
            <button
              type="button"
              aria-expanded={whyOpen}
              onClick={() => {
                setWhyOpen((v) => !v);
                onTick();
              }}
              className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[#faf7f1]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="h-2 w-2 shrink-0 rounded-full bg-[#d6b22d]" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#181614]">
                    Why you stole this
                  </p>
                  {!whyOpen && (
                    <p
                      dir="auto"
                      className="truncate text-[11.5px] text-[#6a6359]"
                    >
                      {whySummary}
                    </p>
                  )}
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[#756d61] transition-transform ${
                  whyOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {whyOpen && (
              <div className="space-y-3 border-t border-[#f0e9dc] px-4 pt-3 pb-4">
                <div className="flex flex-wrap gap-2">
                  {WHY_CHIPS.map((chip) => {
                    const active = activeWhyChips.includes(chip);
                    return (
                      <button
                        key={chip}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          onUpdateItem((it) => {
                            const { activeChips, customEntries } =
                              parseWhyState(it.why ?? "");
                            const nextChips = activeChips.includes(chip)
                              ? activeChips.filter((c) => c !== chip)
                              : [...activeChips, chip];
                            return {
                              ...it,
                              why: buildWhyValue(nextChips, customEntries),
                            };
                          });
                          onTick();
                        }}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition-colors ${
                          active
                            ? TACTILE_GOLD
                            : "border border-[#e3dbcd] bg-[#faf7f1] text-[#4a443b] hover:bg-[#f2ede3]"
                        }`}
                      >
                        {active && <Check className="h-3.5 w-3.5" />}
                        {chip}
                      </button>
                    );
                  })}
                  {customWhyEntries.map((entry) => (
                    <span
                      key={entry}
                      className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full pl-3.5 pr-1.5 text-xs font-semibold ${TACTILE_GOLD}`}
                    >
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      <span dir="auto">{entry}</span>
                      <button
                        type="button"
                        onClick={() => removeCustomWhy(entry)}
                        aria-label={`Remove reason ${entry}`}
                        className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-black/10"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    dir="auto"
                    value={customWhyDraft}
                    onChange={(e) => setCustomWhyDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitCustomWhy();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    aria-label="Why you stole this"
                    placeholder="Add your own reason…"
                    className="min-h-[40px] min-w-0 flex-1 rounded-xl border border-[#e3dbcd] bg-[#fdfbf6] px-3 text-[13.5px] text-[#24211d] placeholder:text-[#7a7266] focus:border-[#d6b22d] focus:bg-white focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!customWhyDraft.trim()}
                    onClick={commitCustomWhy}
                    className={`inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-full px-3.5 text-xs font-semibold transition-colors ${
                      customWhyDraft.trim()
                        ? TACTILE_DARK
                        : "cursor-not-allowed border border-[#e6dfd1] bg-[#f3eee5] text-[#968e81]"
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 2. Source quote — Evidence (collapsed by default) */}
          {evidenceLenses.length > 0 && (
            <section>
              <button
                type="button"
                aria-expanded={quoteOpen}
                onClick={() => {
                  setQuoteOpen((v) => !v);
                  onTick();
                }}
                className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[#faf7f1]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Quote className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-[#181614]">
                      Source quote
                      <span className="rounded-full bg-[#eef5ef] px-2 py-0.5 text-[10px] font-medium text-emerald-800">
                        Evidence
                      </span>
                    </p>
                    {!quoteOpen && (
                      <p
                        dir="auto"
                        className="truncate text-[11.5px] text-[#6a6359]"
                      >
                        {evidenceLenses[0].body}
                      </p>
                    )}
                  </div>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#756d61] transition-transform ${
                    quoteOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {quoteOpen && (
                <div className="space-y-3 border-t border-[#f0e9dc] px-4 pt-3 pb-4">
                  {evidenceLenses.map((ev) => {
                    const edited =
                      ev.originalBody !== undefined &&
                      ev.body !== ev.originalBody;
                    const isEditing = editingReceiptKey === ev.key;
                    return (
                      <div key={ev.key} className="space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 border-l-2 border-emerald-500/80 pl-3">
                            {isEditing ? (
                              <InlineEditableText
                                value={ev.body}
                                ariaLabel={ev.label}
                                onChange={(next) =>
                                  onUpdateItem((it) => ({
                                    ...it,
                                    lenses: it.lenses?.map((l) =>
                                      l.key === ev.key
                                        ? { ...l, body: next }
                                        : l,
                                    ),
                                  }))
                                }
                                className="text-[14px] leading-relaxed text-[#181614]"
                              />
                            ) : (
                              <blockquote
                                dir="auto"
                                className="text-[14px] leading-relaxed text-[#24211d]"
                              >
                                {ev.body}
                              </blockquote>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => copyText(`q-${ev.key}`, ev.body)}
                              aria-label="Copy source quote"
                              className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                            >
                              {copiedKey === `q-${ev.key}` ? (
                                <Check className="h-3.5 w-3.5 text-emerald-700" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setEditingReceiptKey(isEditing ? null : ev.key)
                              }
                              className="inline-flex h-8 items-center rounded-full px-2.5 text-[11px] font-semibold text-[#5c554a] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                            >
                              {isEditing ? "Done" : "Edit"}
                            </button>
                          </div>
                        </div>

                        {edited && ev.originalBody && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#f5f0e7] px-3 py-2 text-[11.5px] text-[#4f483e]">
                            <p
                              dir="auto"
                              className="min-w-0 flex-1 break-words"
                            >
                              <span className="font-semibold">
                                Original quote:{" "}
                              </span>
                              {ev.originalBody}
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateItem((it) => ({
                                  ...it,
                                  lenses: it.lenses?.map((l) =>
                                    l.key === ev.key
                                      ? {
                                          ...l,
                                          body: l.originalBody ?? l.body,
                                        }
                                      : l,
                                  ),
                                }))
                              }
                              className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-[#181614] hover:bg-black/5"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Reset
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 3. AI Overview / Steal lenses (collapsed by default) */}
          {aiLenses.length > 0 && (
            <section>
              <button
                type="button"
                aria-expanded={lensesOpen}
                onClick={() => {
                  setLensesOpen((v) => !v);
                  onTick();
                }}
                className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[#faf7f1]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#b89515]" />
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-[#181614]">
                      AI overview
                      <span className="rounded-full bg-[#f4eee2] px-2 py-0.5 text-[10px] font-medium text-[#5c554a]">
                        Derived
                      </span>
                    </p>
                    {!lensesOpen && (
                      <p className="truncate text-[11.5px] text-[#6a6359]">
                        {aiLenses.length}{" "}
                        {aiLenses.length === 1 ? "lens" : "lenses"} ·{" "}
                        {aiLenses.map((l) => l.label).join(", ")}
                      </p>
                    )}
                  </div>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#756d61] transition-transform ${
                    lensesOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {lensesOpen && (
                <div className="space-y-3 border-t border-[#f0e9dc] px-4 pt-3 pb-4">
                  {aiLenses.map((lens) => {
                    const isReadOnly = lens.key === "ai_receipts";
                    const edited =
                      !isReadOnly &&
                      lens.originalBody !== undefined &&
                      lens.body !== lens.originalBody;
                    const lines = isReadOnly ? splitLensLines(lens.body) : [];
                    return (
                      <div key={lens.key} className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-2 text-xs font-semibold text-[#181614]">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${lens.dot}`}
                            />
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
                              className="inline-flex min-h-[28px] items-center gap-1 rounded-full px-2 text-[10.5px] font-semibold text-[#5c554a] hover:bg-[#f2ede3] hover:text-[#181614]"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Reset
                            </button>
                          )}
                        </div>
                        {isReadOnly ? (
                          lines.length > 1 ? (
                            <ul
                              dir="auto"
                              className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-[#3d372f]"
                            >
                              {lines.map((line, i) => (
                                <li key={`${i}-${line.slice(0, 12)}`}>
                                  {line}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p
                              dir="auto"
                              className="whitespace-pre-line break-words pl-4 text-sm leading-relaxed text-[#3d372f]"
                            >
                              {lens.body}
                            </p>
                          )
                        ) : (
                          <InlineEditableText
                            value={lens.body}
                            ariaLabel={lens.label}
                            onChange={(next) =>
                              onUpdateItem((it) => ({
                                ...it,
                                lenses: it.lenses?.map((l) =>
                                  l.key === lens.key ? { ...l, body: next } : l,
                                ),
                              }))
                            }
                            className="pl-4 text-sm leading-relaxed text-[#3d372f]"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 4. Transcript (collapsed by default) */}
          {transcript && transcriptStats && (
            <section>
              <button
                type="button"
                aria-expanded={transcriptOpen}
                onClick={() => {
                  setTranscriptOpen((v) => !v);
                  onTick();
                }}
                className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[#faf7f1]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[#5c554a]" />
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-[#181614]">
                      Transcript
                      <span className="rounded-full bg-[#f4eee2] px-2 py-0.5 text-[10px] font-medium text-[#5c554a]">
                        Derived
                      </span>
                    </p>
                    {!transcriptOpen && (
                      <p className="truncate text-[11.5px] text-[#6a6359] tabular-nums">
                        {transcriptStats.wordCount} words
                        {transcriptMeta ? ` · ${transcriptMeta}` : ""}
                      </p>
                    )}
                  </div>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#756d61] transition-transform ${
                    transcriptOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {transcriptOpen && (
                <div className="space-y-3 border-t border-[#f0e9dc] px-4 pt-3 pb-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[#7a7266] tabular-nums">
                      {transcriptStats.wordCount} words
                      {transcriptMeta ? ` · ${transcriptMeta}` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText("transcript", transcript.text)}
                      aria-label="Copy transcript"
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-[#5c554a] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                    >
                      {copiedKey === "transcript" ? (
                        <Check className="h-3 w-3 text-emerald-700" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedKey === "transcript" ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <div>
                    {renderTranscriptLines(
                      transcriptExpanded
                        ? transcript.text
                        : transcriptStats.preview,
                    )}
                  </div>
                  {transcriptStats.truncated && (
                    <button
                      type="button"
                      aria-expanded={transcriptExpanded}
                      onClick={() => setTranscriptExpanded((v) => !v)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#e3dbcd] bg-[#faf7f1] px-3.5 text-xs font-semibold text-[#3d372f] hover:bg-[#f2ede3]"
                    >
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${
                          transcriptExpanded ? "rotate-180" : ""
                        }`}
                      />
                      {transcriptExpanded
                        ? "Show less"
                        : `Show full transcript (${transcriptStats.wordCount} words)`}
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Reprocess action footer (only shown when item can be reprocessed) */}
        {canRetry && !isAttentionStatus && !isQueuedStatus && (
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[#e5dccb] pt-4 text-[11.5px] text-[#5e574c]">
            {retryFeedback && (
              <span
                role={retryFeedback.error ? "alert" : "status"}
                className={`text-xs font-semibold ${
                  retryFeedback.error ? "text-rose-700" : "text-emerald-700"
                }`}
              >
                {retryFeedback.message}
              </span>
            )}
            <button
              type="button"
              onClick={onRetry}
              disabled={retrying}
              className={`inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-full px-4 text-xs font-bold text-[#3d372f] disabled:opacity-60 ${TACTILE_LIGHT}`}
            >
              {retrying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {retrying ? "Queuing…" : "Reprocess"}
            </button>
          </footer>
        )}
      </div>

      {/* Fullscreen Image Lightbox */}
      {lightboxIdx !== null && viewableImages[lightboxIdx] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${viewableImages[lightboxIdx].name}`}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center p-4"
        >
          <button
            type="button"
            aria-label="Dismiss image preview"
            onClick={() => setLightboxIdx(null)}
            className="absolute inset-0 bg-[#141311]/92 backdrop-blur-sm"
          />
          <div className="relative z-10 flex w-full max-w-4xl items-center justify-between gap-3 pb-3 text-white">
            <div className="min-w-0">
              <p className="truncate text-sm font-bold">
                {viewableImages[lightboxIdx].name}
              </p>
              <p className="text-xs text-white/70 tabular-nums">
                {formatBytes(viewableImages[lightboxIdx].size)}
                {viewableImages.length > 1
                  ? ` · ${lightboxIdx + 1} / ${viewableImages.length}`
                  : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <a
                href={viewableImages[lightboxIdx].previewUrl}
                download={viewableImages[lightboxIdx].name}
                aria-label={`Download ${viewableImages[lightboxIdx].name}`}
                className={`inline-flex h-11 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold text-[#181614] ${TACTILE_LIGHT}`}
              >
                <Download className="h-4 w-4" />
                <span className="hidden sm:inline">Download</span>
              </a>
              <button
                type="button"
                onClick={() => setLightboxIdx(null)}
                aria-label="Close image preview"
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#181614] ${TACTILE_LIGHT}`}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div className="relative z-10 flex max-h-[80vh] w-full max-w-4xl flex-1 items-center justify-center">
            {viewableImages.length > 1 && (
              <button
                type="button"
                aria-label="Previous image"
                onClick={() =>
                  setLightboxIdx(
                    (lightboxIdx - 1 + viewableImages.length) %
                      viewableImages.length,
                  )
                }
                className={`absolute left-2 z-10 flex h-11 w-11 items-center justify-center rounded-full text-[#181614] ${TACTILE_LIGHT}`}
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}
            <img
              src={viewableImages[lightboxIdx].previewUrl}
              alt={viewableImages[lightboxIdx].name}
              className={`max-h-[80vh] max-w-full rounded-2xl bg-[#f6f2ea] object-contain shadow-2xl ${
                viewableImages[lightboxIdx].mime === "image/svg+xml" ||
                viewableImages[lightboxIdx].previewUrl?.startsWith(
                  "data:image/svg+xml",
                )
                  ? "w-[min(76vw,560px)]"
                  : ""
              }`}
            />
            {viewableImages.length > 1 && (
              <button
                type="button"
                aria-label="Next image"
                onClick={() =>
                  setLightboxIdx((lightboxIdx + 1) % viewableImages.length)
                }
                className={`absolute right-2 z-10 flex h-11 w-11 items-center justify-center rounded-full text-[#181614] ${TACTILE_LIGHT}`}
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* In-app File Preview Modal (for data:/blob: URLs) */}
      {previewFile?.previewUrl &&
        (() => {
          const decodedText = decodeTextDataUrl(previewFile.previewUrl);
          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`File preview: ${previewFile.name}`}
              className="fixed inset-0 z-50 flex items-center justify-center p-4"
            >
              <button
                type="button"
                aria-label="Dismiss file preview"
                onClick={() => setPreviewFile(null)}
                className="absolute inset-0 bg-[#141311]/75 backdrop-blur-sm"
              />
              <div className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[24px] border border-[#dfd5c3] bg-[#fbf8f1] shadow-2xl">
                <div className="flex items-center justify-between gap-3 border-b border-[#e6dfd1] bg-white px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-[#181614]">
                      {previewFile.name}
                    </p>
                    <p className="text-[11.5px] text-[#5e574c] tabular-nums">
                      {formatBytes(previewFile.size)} · {previewFile.mime}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {decodedText !== null && (
                      <button
                        type="button"
                        onClick={() => copyText("file-preview", decodedText)}
                        className={`inline-flex h-10 items-center gap-1 rounded-full px-3 text-xs font-bold ${TACTILE_MINI}`}
                      >
                        {copiedKey === "file-preview" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedKey === "file-preview" ? "Copied" : "Copy"}
                      </button>
                    )}
                    <a
                      href={previewFile.previewUrl}
                      download={previewFile.name}
                      aria-label={`Download ${previewFile.name}`}
                      className={`inline-flex h-10 items-center gap-1 rounded-full px-3 text-xs font-bold ${TACTILE_MINI}`}
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </a>
                    <button
                      type="button"
                      onClick={() => setPreviewFile(null)}
                      aria-label="Close file preview"
                      className={`flex h-10 w-10 items-center justify-center rounded-full ${TACTILE_LIGHT}`}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="overflow-auto p-4">
                  {decodedText !== null ? (
                    <pre
                      dir="ltr"
                      className="overflow-x-auto rounded-2xl border border-[#e3dbcd] bg-white p-4 font-mono text-[12px] leading-relaxed text-[#24211d]"
                    >
                      {decodedText}
                    </pre>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-[#d8cebd] bg-white p-6 text-center text-xs text-[#5e574c]">
                      Inline preview isn&apos;t available for this file type.
                      Use Download to open it locally.
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
