"use client";

import {
  ArrowLeft,
  Check,
  ChevronRight,
  FolderInput,
  FolderPlus,
  RotateCcw,
  Search,
  Settings,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PICKABLE_COLORS, resolveCollectionColor } from "@/lib/colors";
import {
  buildAgentCopy,
  deriveTitle,
  extractAllUrls,
  getDomain,
  isRetryableItemKind,
  pluralize,
  searchItemsLocal,
  stripUrls,
  winkfoldUrl,
} from "@/lib/items";
import { SEED_COLLECTIONS, SEED_ITEMS } from "@/lib/seed-data";
import type {
  Attachment,
  BootstrapPayload,
  Collection,
  DataMode,
  FolderColorId,
  FolderIconId,
  ItemKind,
  SavedItem,
  SearchMatch,
  VoiceMemo,
  WinkfoldPack,
} from "@/lib/types";
import { WINKFOLD_PACKS } from "@/lib/types";
import { isUuid } from "@/lib/validation";
import { CaptureComposer } from "./capture-composer";
import { ClerkAuthControls, ClerkSessionSync } from "./clerk-auth-controls";
import { CollectionView } from "./collection-view";
import { CreateCollectionForm } from "./create-collection-sheet";
import { playSound, triggerHaptic } from "./feedback";
import { FolderCard } from "./folder-card";
import { FolderGlyph } from "./icons";
import { ItemCard } from "./item-card";
import { ItemDetailView } from "./item-detail-view";
import { type MascotMood, StealMascot } from "./mascot";
import { IDLE_PITCH_BARS, samplePitchLevel } from "./pitch";
import { SearchStudio } from "./search-studio";
import {
  TACTILE_DARK,
  TACTILE_LIGHT,
  TACTILE_ROSE,
  TACTILE_STONE,
} from "./tactile";

const LOCAL_STORAGE_KEY = "steal.library.v1";
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const SIGNED_URL_REFRESH_MS = 12 * 60 * 1000;

type PendingFileUpload = {
  tempId: string;
  file: File;
  durationSec?: number;
};

type LocalSnapshot = {
  collections: Collection[];
  items: SavedItem[];
  soundOn: boolean;
  avatarPack: WinkfoldPack;
};

function filesToAttachments(
  fileList: FileList | null,
  forcedKind?: "image" | "file",
): { attachments: Attachment[]; files: PendingFileUpload[] } {
  if (!fileList || fileList.length === 0) return { attachments: [], files: [] };
  const attachments: Attachment[] = [];
  const files: PendingFileUpload[] = [];
  for (let i = 0; i < fileList.length; i += 1) {
    const f = fileList[i];
    const isImg =
      forcedKind === "image" ||
      (forcedKind !== "file" && f.type.startsWith("image/"));
    const tempId = `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    attachments.push({
      id: tempId,
      name: f.name,
      size: f.size,
      mime: f.type || "application/octet-stream",
      kind: isImg ? "image" : "file",
      previewUrl: isImg ? URL.createObjectURL(f) : undefined,
    });
    files.push({ tempId, file: f });
  }
  return { attachments, files };
}

function revokeAttachmentUrl(att?: Attachment) {
  if (att?.previewUrl?.startsWith("blob:")) {
    URL.revokeObjectURL(att.previewUrl);
  }
}

async function uploadReferenceAsset(
  referenceId: string,
  file: File,
  durationSec?: number,
): Promise<Attachment & { audioUrl?: string }> {
  const prepRes = await fetch(`/api/references/${referenceId}/assets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "prepare",
      name: file.name,
      size: file.size,
      mimeType: file.type || "application/octet-stream",
      durationSec,
    }),
  });
  if (!prepRes.ok) {
    const errBody = (await prepRes.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(errBody?.error || "Upload failed");
  }
  const prepared = (await prepRes.json()) as {
    storagePath: string;
    signedUrl: string;
    mimeType: string;
  };

  const body =
    file.type === prepared.mimeType
      ? file
      : file.slice(0, file.size, prepared.mimeType);
  const putRes = await fetch(prepared.signedUrl, {
    method: "PUT",
    headers: {
      "Content-Type": prepared.mimeType,
      "x-upsert": "false",
    },
    body,
  });
  if (!putRes.ok) {
    throw new Error("Storage upload failed");
  }

  const completeRes = await fetch(`/api/references/${referenceId}/assets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "complete",
      storagePath: prepared.storagePath,
      name: file.name,
      mimeType: prepared.mimeType,
      durationSec,
    }),
  });
  if (!completeRes.ok) {
    const errBody = (await completeRes.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(errBody?.error || "Upload failed");
  }
  const data = (await completeRes.json()) as {
    attachment?: Attachment & { audioUrl?: string };
  };
  if (!data.attachment) throw new Error("Upload failed");
  return data.attachment;
}

function useRestoreFocus(open: boolean) {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const returnFocusLabelRef = useRef<string | null>(null);
  const wasOpenRef = useRef(false);
  if (
    open &&
    !wasOpenRef.current &&
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
  ) {
    returnFocusRef.current = document.activeElement;
    returnFocusLabelRef.current =
      document.activeElement.getAttribute("aria-label");
  }
  wasOpenRef.current = open;
  useEffect(() => {
    if (open) return;
    const target = returnFocusRef.current;
    const label = returnFocusLabelRef.current;
    if (!target) return;
    returnFocusRef.current = null;
    returnFocusLabelRef.current = null;
    if (document.contains(target)) {
      target.focus({ preventScroll: true });
      return;
    }
    if (
      label &&
      !document.querySelector('[role="dialog"][aria-modal="true"]')
    ) {
      const replacement = Array.from(
        document.querySelectorAll<HTMLElement>("button[aria-label]"),
      ).find((el) => el.getAttribute("aria-label") === label);
      replacement?.focus({ preventScroll: true });
    }
  }, [open]);
}

export function StealApp({ clerkEnabled = false }: { clerkEnabled?: boolean }) {
  const [dataMode, setDataMode] = useState<DataMode>("local");
  const [authenticated, setAuthenticated] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const [collections, setCollections] =
    useState<Collection[]>(SEED_COLLECTIONS);
  const [items, setItems] = useState<SavedItem[]>(SEED_ITEMS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [detailReloadNonce, setDetailReloadNonce] = useState(0);
  const [retryingIds, setRetryingIds] = useState<Record<string, boolean>>({});
  const [retryFeedback, setRetryFeedback] = useState<{
    id: string;
    message: string;
    error?: boolean;
  } | null>(null);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(
    null,
  );
  const [collectionPickerOpen, setCollectionPickerOpen] = useState(false);
  const [customizingCol, setCustomizingCol] = useState(false);
  const [dismissedUrls, setDismissedUrls] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [movePickerOpen, setMovePickerOpen] = useState(false);

  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [newColColor, setNewColColor] = useState<FolderColorId>("coral");
  const [newColCustomHex, setNewColCustomHex] = useState<string | undefined>(
    undefined,
  );
  const [newColIcon, setNewColIcon] = useState<FolderIconId>("Compass");

  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">(
    "idle",
  );
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerCollectionId, setComposerCollectionId] =
    useState<string>("unsorted");
  const [composerColPickerOpen, setComposerColPickerOpen] = useState(false);
  const [composerCreatingCol, setComposerCreatingCol] = useState(false);
  const [pitchBars, setPitchBars] = useState<number[]>(IDLE_PITCH_BARS);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchKind, setSearchKind] = useState<ItemKind | "all">("all");
  const [searchCursor, setSearchCursor] = useState(0);
  const [remoteSearchResults, setRemoteSearchResults] = useState<
    SearchMatch[] | null
  >(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [avatarPack, setAvatarPack] = useState<WinkfoldPack>("blots");
  const [query, setQuery] = useState("");
  const [soundOn, setSoundOn] = useState(false);
  const [clearedOnce, setClearedOnce] = useState(false);

  const [undoState, setUndoState] = useState<{
    label: string;
    items: SavedItem[];
    collections: Collection[];
    commit?: () => void;
  } | null>(null);

  const [mascotSaved, setMascotSaved] = useState(false);
  const [mascotBlink, setMascotBlink] = useState(false);
  const [eyeShift, setEyeShift] = useState(0);
  const [hoverSlot, setHoverSlot] = useState<
    "search" | "mascot" | "plus" | "settings" | null
  >(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(
    null,
  );

  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const pendingUploadsRef = useRef<Map<string, File>>(new Map());
  const pendingAudioBlobRef = useRef<Blob | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [voiceMemo, setVoiceMemo] = useState<VoiceMemo | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const newColInputRef = useRef<HTMLInputElement | null>(null);
  const composerNewColInputRef = useRef<HTMLInputElement | null>(null);
  const recentRailRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
  const detailMediaInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const pitchCtxRef = useRef<AudioContext | null>(null);
  const pitchRafRef = useRef<number | null>(null);
  const pitchHistoryRef = useRef<number[]>(IDLE_PITCH_BARS);
  const lastSampleRef = useRef(0);
  const saveDebounceRef = useRef<number | null>(null);
  const saveFadeRef = useRef<number | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const pendingUndoCommitRef = useRef<(() => void) | null>(null);
  const pendingMoveCollectionRef = useRef<
    Map<string, { prevCollectionId: string; nextCollectionId: string }>
  >(new Map());
  const remotePatchRef = useRef<Map<string, number>>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  const retryingIdsRef = useRef<Set<string>>(new Set());
  const itemStatusVersionRef = useRef<Map<string, number>>(new Map());
  const pendingCollectionPromisesRef = useRef<
    Map<string, Promise<string | null>>
  >(new Map());
  const allowLocalPersistRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const bootstrapSeqRef = useRef(0);
  const timersRef = useRef<Set<number>>(new Set());
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickIdRef = useRef<string | null>(null);
  const itemsRef = useRef<SavedItem[]>(items);

  const isRemoteSynced = dataMode === "supabase" && authenticated;

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const showToast = useCallback(
    (msg: string, error = false) => {
      setToast({ msg, error });
      schedule(() => setToast(null), error ? 3000 : 1800);
    },
    [schedule],
  );

  const stopPitchMeter = useCallback(() => {
    if (pitchRafRef.current !== null) {
      window.cancelAnimationFrame(pitchRafRef.current);
      pitchRafRef.current = null;
    }
    try {
      micSourceRef.current?.disconnect();
    } catch {
      // Ignore already disconnected node.
    }
    micSourceRef.current = null;
    analyserRef.current = null;
    const pCtx = pitchCtxRef.current;
    pitchCtxRef.current = null;
    if (pCtx && pCtx.state !== "closed") {
      void pCtx.close();
    }
    pitchHistoryRef.current = IDLE_PITCH_BARS;
    setPitchBars(IDLE_PITCH_BARS);
  }, []);

  const loadLocalFallback = useCallback(() => {
    try {
      const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalSnapshot>;
        if (
          Array.isArray(parsed.collections) &&
          parsed.collections.length > 0
        ) {
          setCollections(parsed.collections);
        }
        if (Array.isArray(parsed.items)) {
          setItems(parsed.items);
        }
        if (typeof parsed.soundOn === "boolean") setSoundOn(parsed.soundOn);
        if (
          parsed.avatarPack &&
          WINKFOLD_PACKS.some((p) => p.id === parsed.avatarPack)
        ) {
          setAvatarPack(parsed.avatarPack);
        }
      }
    } catch {
      // Ignore malformed local cache and use seed items.
    }
  }, []);

  const fetchBootstrap = useCallback(() => {
    const seq = ++bootstrapSeqRef.current;
    void fetch("/api/bootstrap", { cache: "no-store" })
      .then((res) =>
        res.ok ? (res.json() as Promise<BootstrapPayload>) : null,
      )
      .then((payload) => {
        if (seq !== bootstrapSeqRef.current) return;
        if (payload?.mode === "supabase") {
          setDataMode("supabase");
          setAuthenticated(payload.authenticated);
          if (payload.userEmail) setUserEmail(payload.userEmail);
          if (payload.authenticated) {
            setCollections(
              payload.collections.length > 0
                ? payload.collections
                : SEED_COLLECTIONS.slice(0, 1),
            );
            setItems(payload.items ?? []);
            setSoundOn(payload.preferences?.soundEnabled ?? false);
            setAvatarPack(payload.preferences?.avatarPack ?? "blots");
            const unsorted = payload.collections.find((c) => c.isSystem);
            if (unsorted) setComposerCollectionId(unsorted.id);
            allowLocalPersistRef.current = false;
            lastRefreshAtRef.current = Date.now();
            setHydrated(true);
            return;
          }
        }
        loadLocalFallback();
        allowLocalPersistRef.current = true;
        setHydrated(true);
      })
      .catch(() => {
        if (seq !== bootstrapSeqRef.current) return;
        loadLocalFallback();
        allowLocalPersistRef.current = true;
        setHydrated(true);
      });
  }, [loadLocalFallback]);

  // Bootstrap from /api/bootstrap (uses real Supabase if configured & signed in, otherwise localStorage).
  useEffect(() => {
    fetchBootstrap();
    return () => {
      bootstrapSeqRef.current += 1;
    };
  }, [fetchBootstrap]);

  // Persist local changes when browsing unauthenticated or in local mode (never writes signed-out Supabase data).
  useEffect(() => {
    if (!hydrated || !allowLocalPersistRef.current) return;
    try {
      const snapshot: LocalSnapshot = {
        collections,
        items,
        soundOn,
        avatarPack,
      };
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore quota errors (e.g. large data URLs).
    }
  }, [hydrated, collections, items, soundOn, avatarPack]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const hasPendingProcessing = useMemo(
    () =>
      items.some(
        (it) =>
          it.voiceMemo?.transcriptStatus === "pending" ||
          it.rawStatus === "pending" ||
          it.rawStatus === "processing",
      ),
    [items],
  );

  // Load full detail (including extracted_content) when opening a remote reference.
  useEffect(() => {
    const _reload = detailReloadNonce;
    void _reload;
    if (!selectedId || !isRemoteSynced || !isUuid(selectedId)) {
      setDetailLoadingId(null);
      setDetailError(null);
      return;
    }

    const controller = new AbortController();
    const targetId = selectedId;
    const startStatusVersion = itemStatusVersionRef.current.get(targetId) ?? 0;
    setDetailLoadingId(targetId);
    setDetailError((cur) => (cur?.id === targetId ? null : cur));

    void fetch(`/api/references/${targetId}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          let errMsg = "Could not load reference details";
          try {
            const body = (await res.json()) as { error?: string };
            if (body?.error) errMsg = body.error;
          } catch {
            // Keep default message.
          }
          throw new Error(errMsg);
        }
        return (await res.json()) as { item?: SavedItem };
      })
      .then((data) => {
        if (controller.signal.aborted || !data?.item) return;
        const fresh = data.item;
        const hasPendingPatch = remotePatchRef.current.has(targetId);
        const statusUnchanged =
          (itemStatusVersionRef.current.get(targetId) ?? 0) ===
          startStatusVersion;
        if (
          statusUnchanged &&
          fresh.rawStatus !== "pending" &&
          fresh.rawStatus !== "processing"
        ) {
          setRetryFeedback((cur) =>
            cur && cur.id === targetId && !cur.error ? null : cur,
          );
        }
        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== targetId) return it;
            const statusFields = statusUnchanged
              ? {
                  status: fresh.status,
                  rawStatus: fresh.rawStatus,
                  lastError: fresh.lastError,
                }
              : {};
            if (hasPendingPatch) {
              return {
                ...it,
                ...statusFields,
                extractedContent: fresh.extractedContent,
                transcript: fresh.transcript,
                attachments: fresh.attachments ?? it.attachments,
                voiceMemo: fresh.voiceMemo
                  ? { ...it.voiceMemo, ...fresh.voiceMemo }
                  : it.voiceMemo,
              };
            }
            return {
              ...it,
              ...statusFields,
              extractedContent: fresh.extractedContent,
              transcript: fresh.transcript,
              attachments: fresh.attachments ?? it.attachments,
              voiceMemo: fresh.voiceMemo
                ? { ...it.voiceMemo, ...fresh.voiceMemo }
                : it.voiceMemo,
              lenses: fresh.lenses ?? it.lenses,
            };
          }),
        );
        setDetailLoadingId((cur) => (cur === targetId ? null : cur));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setDetailLoadingId((cur) => (cur === targetId ? null : cur));
        setDetailError({
          id: targetId,
          message:
            err instanceof Error
              ? err.message
              : "Could not load reference details",
        });
      });

    return () => {
      controller.abort();
    };
  }, [selectedId, isRemoteSynced, detailReloadNonce]);

  useEffect(() => {
    setRetryFeedback((cur) => (cur && cur.id === selectedId ? cur : null));
  }, [selectedId]);

  // Refresh short-lived signed Storage URLs for active authenticated sessions,
  // and poll faster while any reference or voice memo transcript is still pending.
  useEffect(() => {
    if (!isRemoteSynced) return;
    let activeController: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      const pending = itemsRef.current.some(
        (it) =>
          it.voiceMemo?.transcriptStatus === "pending" ||
          it.rawStatus === "pending" ||
          it.rawStatus === "processing",
      );
      if (!pending && Date.now() - lastRefreshAtRef.current < 10 * 60 * 1000) {
        return;
      }
      lastRefreshAtRef.current = Date.now();
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      const versionSnapshot = new Map(itemStatusVersionRef.current);
      void fetch("/api/references", {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((res) =>
          res.ok ? (res.json() as Promise<{ items?: SavedItem[] }>) : null,
        )
        .then((data) => {
          if (controller.signal.aborted || !data?.items) return;
          const freshById = new Map(data.items.map((it) => [it.id, it]));
          const activeId = selectedIdRef.current;
          let shouldReloadActive = false;
          if (activeId) {
            const activeUnchanged =
              (itemStatusVersionRef.current.get(activeId) ?? 0) ===
              (versionSnapshot.get(activeId) ?? 0);
            const prevActive = itemsRef.current.find(
              (it) => it.id === activeId,
            );
            const freshActive = freshById.get(activeId);
            if (
              activeUnchanged &&
              prevActive &&
              freshActive &&
              (prevActive.rawStatus === "pending" ||
                prevActive.rawStatus === "processing") &&
              freshActive.rawStatus !== "pending" &&
              freshActive.rawStatus !== "processing"
            ) {
              shouldReloadActive = true;
            }
          }
          setItems((prev) =>
            prev.map((it) => {
              const fresh = freshById.get(it.id);
              if (!fresh) return it;
              const statusUnchanged =
                (itemStatusVersionRef.current.get(it.id) ?? 0) ===
                (versionSnapshot.get(it.id) ?? 0);
              return {
                ...it,
                ...(statusUnchanged
                  ? {
                      status: fresh.status,
                      rawStatus: fresh.rawStatus,
                      lastError: fresh.lastError,
                    }
                  : {}),
                attachments: fresh.attachments ?? it.attachments,
                transcript: fresh.transcript,
                voiceMemo: fresh.voiceMemo
                  ? { ...it.voiceMemo, ...fresh.voiceMemo }
                  : it.voiceMemo,
                lenses: remotePatchRef.current.has(it.id)
                  ? it.lenses
                  : (fresh.lenses ?? it.lenses),
              };
            }),
          );
          if (shouldReloadActive) {
            setDetailReloadNonce((n) => n + 1);
          }
        })
        .catch(() => {
          // Next cycle or visibility change will retry.
        });
    };
    const interval = window.setInterval(
      refresh,
      hasPendingProcessing ? 15 * 1000 : SIGNED_URL_REFRESH_MS,
    );
    document.addEventListener("visibilitychange", refresh);
    return () => {
      activeController?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [isRemoteSynced, hasPendingProcessing]);

  // Subtle living mascot blink loop.
  useEffect(() => {
    let alive = true;
    const loop = () => {
      schedule(
        () => {
          if (!alive) return;
          setMascotBlink(true);
          schedule(() => {
            if (!alive) return;
            setMascotBlink(false);
            loop();
          }, 140);
        },
        2800 + Math.random() * 2400,
      );
    };
    loop();
    return () => {
      alive = false;
    };
  }, [schedule]);

  // Cleanup timers on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    const remotePatches = remotePatchRef.current;
    return () => {
      for (const id of timers) window.clearTimeout(id);
      timers.clear();
      for (const id of remotePatches.values()) window.clearTimeout(id);
      remotePatches.clear();
      if (saveDebounceRef.current) window.clearTimeout(saveDebounceRef.current);
      if (saveFadeRef.current) window.clearTimeout(saveFadeRef.current);
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current);
      }
      stopPitchMeter();
      pendingUndoCommitRef.current?.();
    };
  }, [stopPitchMeter]);

  // Server-backed FTS search when authenticated with Supabase.
  useEffect(() => {
    if (!isRemoteSynced || !searchOpen) {
      setRemoteSearchResults(null);
      return;
    }
    const q = query.trim();
    if (!q && searchKind === "all") {
      setRemoteSearchResults(null);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      const sp = new URLSearchParams();
      if (q) sp.set("q", q);
      if (searchKind !== "all") sp.set("kind", searchKind);
      void fetch(`/api/search?${sp.toString()}`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { matches?: SearchMatch[] } | null) => {
          if (!cancelled && data?.matches) {
            setRemoteSearchResults(data.matches);
          }
        })
        .catch(() => {
          if (!cancelled) setRemoteSearchResults(null);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [isRemoteSynced, searchOpen, query, searchKind]);

  const unsortedId = useMemo(
    () =>
      collections.find((c) => c.isSystem)?.id ??
      collections[0]?.id ??
      "unsorted",
    [collections],
  );

  const collectionMap = useMemo(() => {
    const map: Record<string, Collection | undefined> = {};
    for (const c of collections) map[c.id] = c;
    return map;
  }, [collections]);

  const itemsByCollection = useMemo(() => {
    const map: Record<string, SavedItem[]> = {};
    for (const c of collections) map[c.id] = [];
    for (const it of items) {
      const key = map[it.collectionId] ? it.collectionId : unsortedId;
      if (!map[key]) map[key] = [];
      map[key].push(it);
    }
    return map;
  }, [collections, items, unsortedId]);

  const selectedItem = useMemo(
    () => items.find((it) => it.id === selectedId) ?? null,
    [items, selectedId],
  );

  const activeCollection = useMemo(
    () => collections.find((c) => c.id === activeCollectionId) ?? null,
    [collections, activeCollectionId],
  );

  const hasQueued = useMemo(
    () => items.some((it) => it.status === "queued"),
    [items],
  );

  const markSaving = useCallback(() => {
    setSaveState("saving");
    if (saveDebounceRef.current) window.clearTimeout(saveDebounceRef.current);
    if (saveFadeRef.current) window.clearTimeout(saveFadeRef.current);
    saveDebounceRef.current = window.setTimeout(() => {
      setSaveState("saved");
      saveFadeRef.current = window.setTimeout(() => setSaveState("idle"), 1100);
    }, 360);
  }, []);

  const handleRetryItem = useCallback(
    async (id: string) => {
      if (!isRemoteSynced || !isUuid(id)) return;
      if (retryingIdsRef.current.has(id)) return;
      retryingIdsRef.current.add(id);
      setRetryingIds((prev) => ({ ...prev, [id]: true }));
      setRetryFeedback((cur) => (cur?.id === id ? null : cur));
      try {
        const res = await fetch(`/api/references/${id}/retry`, {
          method: "POST",
        });
        const body = (await res.json().catch(() => ({}))) as {
          item?: SavedItem;
          error?: string;
        };
        if (!res.ok) {
          const msg =
            body?.error ||
            (res.status === 409
              ? "A processing job is already active"
              : "Could not queue retry");
          setRetryFeedback({ id, message: msg, error: true });
          showToast(msg, true);
          return;
        }
        // Invalidate any in-flight detail/poll responses that started before this retry completed.
        itemStatusVersionRef.current.set(
          id,
          (itemStatusVersionRef.current.get(id) ?? 0) + 1,
        );
        if (body.item) {
          const fresh = body.item;
          setItems((prev) =>
            prev.map((it) =>
              it.id === id
                ? {
                    ...it,
                    status: fresh.status,
                    rawStatus: fresh.rawStatus,
                    lastError: fresh.lastError,
                    extractedContent:
                      fresh.extractedContent ?? it.extractedContent,
                  }
                : it,
            ),
          );
        }
        setRetryFeedback({ id, message: "Queued for processing" });
        showToast("Queued for processing");
      } catch {
        const msg = "Network error — could not queue retry";
        setRetryFeedback({ id, message: msg, error: true });
        showToast(msg, true);
      } finally {
        retryingIdsRef.current.delete(id);
        setRetryingIds((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [isRemoteSynced, showToast],
  );

  const flushSaveOnScroll = useCallback(() => {
    if (saveState === "saving") {
      if (saveDebounceRef.current) window.clearTimeout(saveDebounceRef.current);
      if (saveFadeRef.current) window.clearTimeout(saveFadeRef.current);
      setSaveState("saved");
      saveFadeRef.current = window.setTimeout(() => setSaveState("idle"), 1000);
    }
  }, [saveState]);

  const scheduleRemoteReferencePatch = useCallback(
    (id: string, next: SavedItem) => {
      if (!isRemoteSynced || !isUuid(id)) return;
      const existing = remotePatchRef.current.get(id);
      if (existing) window.clearTimeout(existing);
      const tid = window.setTimeout(() => {
        remotePatchRef.current.delete(id);
        const receipt = next.lenses?.find(
          (l) => l.key === "receipts" && l.kind === "evidence",
        );
        const missingExtras = (next.extraUrls ?? []).filter(
          (u) => !next.note.includes(u),
        );
        const persistedNote =
          missingExtras.length > 0
            ? [next.note.trim(), ...missingExtras].filter(Boolean).join("\n")
            : next.note;
        const pendingMove = pendingMoveCollectionRef.current.get(id);
        let patchCollectionId = next.collectionId;
        if (pendingMove) {
          if (next.collectionId === pendingMove.nextCollectionId) {
            // Do not persist a pending undoable batch move via an unrelated edit.
            patchCollectionId = pendingMove.prevCollectionId;
          } else {
            // User explicitly picked a newer collection — drop from the pending batch move.
            pendingMoveCollectionRef.current.delete(id);
          }
        }
        const patchBody: Record<string, unknown> = {
          title: next.title,
          note: persistedNote,
          why: next.why ?? "",
          collectionId: patchCollectionId,
        };
        const rawUrl = (next.url ?? "").trim();
        if (rawUrl === "" || /^https?:\/\/[^\s]+$/i.test(rawUrl)) {
          patchBody.url = rawUrl;
        }
        if (receipt) patchBody.sourceQuote = receipt.body;
        void fetch(`/api/references/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patchBody),
        })
          .then((res) => {
            if (!res.ok) showToast("Sync failed — check connection", true);
          })
          .catch(() => showToast("Sync failed — check connection", true));
      }, 420);
      remotePatchRef.current.set(id, tid);
    },
    [isRemoteSynced, showToast],
  );

  const scheduleRemoteCollectionPatch = useCallback(
    (id: string, next: Collection) => {
      if (!isRemoteSynced || !isUuid(id)) return;
      const key = `col:${id}`;
      const existing = remotePatchRef.current.get(key);
      if (existing) window.clearTimeout(existing);
      const tid = window.setTimeout(() => {
        remotePatchRef.current.delete(key);
        void fetch(`/api/collections/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: next.name.trim() || "Untitled collection",
            colorId: next.colorId,
            customHex: next.customHex ?? null,
            icon: next.icon,
          }),
        })
          .then((res) => {
            if (!res.ok) showToast("Failed to save collection", true);
          })
          .catch(() => showToast("Failed to save collection", true));
      }, 380);
      remotePatchRef.current.set(key, tid);
    },
    [isRemoteSynced, showToast],
  );

  const updateItem = useCallback(
    (id: string, updater: (it: SavedItem) => SavedItem) => {
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== id) return it;
          const updated = updater(it);
          scheduleRemoteReferencePatch(id, updated);
          return updated;
        }),
      );
      markSaving();
    },
    [markSaving, scheduleRemoteReferencePatch],
  );

  const updateCollection = useCallback(
    (id: string, patch: Partial<Collection>) => {
      setCollections((prev) =>
        prev.map((c) => {
          if (c.id !== id) return c;
          const updated = { ...c, ...patch };
          scheduleRemoteCollectionPatch(id, updated);
          return updated;
        }),
      );
      markSaving();
    },
    [markSaving, scheduleRemoteCollectionPatch],
  );

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
    setSearchKind("all");
    setSearchCursor(0);
    setRemoteSearchResults(null);
  }, []);

  const stopStream = useCallback(() => {
    const tracks = streamRef.current?.getTracks() ?? [];
    for (const t of tracks) t.stop();
    streamRef.current = null;
  }, []);

  const stopRecording = useCallback(
    (discard = false) => {
      stopPitchMeter();
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec && rec.state !== "inactive") {
        if (discard) {
          rec.onstop = () => {
            chunksRef.current = [];
            stopStream();
          };
        }
        try {
          rec.stop();
        } catch {
          stopStream();
        }
      } else {
        stopStream();
      }
      setRecording(false);
      if (discard) {
        pendingAudioBlobRef.current = null;
        setRecordSeconds(0);
      }
    },
    [stopPitchMeter, stopStream],
  );

  // Keyboard shortcuts: Cmd/Ctrl+K opens Search, Escape unwinds layers cleanly.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const dialogs = document.querySelectorAll<HTMLElement>(
          '[role="dialog"][aria-modal="true"]',
        );
        const topDialog = dialogs[dialogs.length - 1];
        if (!topDialog) return;
        const toolbar = document.querySelector<HTMLElement>(
          '[role="toolbar"][aria-label="Selection actions"]',
        );
        const topLabel = topDialog.getAttribute("aria-label") ?? "";
        const isCollectionDialog =
          topLabel !== "New collection" && topLabel.endsWith("collection");
        const roots =
          toolbar && isCollectionDialog ? [toolbar, topDialog] : [topDialog];
        const selector =
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const focusable = roots
          .flatMap((root) =>
            Array.from(root.querySelectorAll<HTMLElement>(selector)),
          )
          .filter(
            (el) =>
              el.tabIndex >= 0 &&
              el.getClientRects().length > 0 &&
              !el.closest('[aria-hidden="true"]'),
          )
          .sort((a, b) =>
            a === b
              ? 0
              : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
                ? -1
                : 1,
          );
        if (focusable.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (!roots.some((root) => root.contains(active))) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (composerOpen) return;
        setAccountOpen(false);
        setSettingsOpen(false);
        setConfirmClear(false);
        setSearchOpen(true);
        playSound(soundOn, "tick");
        return;
      }
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        if (composerCreatingCol) {
          setComposerCreatingCol(false);
          return;
        }
        if (composerColPickerOpen) {
          setComposerColPickerOpen(false);
          return;
        }
        if (composerOpen) {
          stopRecording(true);
          setComposerOpen(false);
          return;
        }
        if (creatingCollection) {
          setCreatingCollection(false);
          setNewColName("");
          setNewColCustomHex(undefined);
          return;
        }
        if (movePickerOpen) {
          setMovePickerOpen(false);
          return;
        }
        if (selectionMode || selectedIds.length > 0) {
          setSelectedIds([]);
          setSelectionMode(false);
          setMovePickerOpen(false);
          return;
        }
        if (selectedId) {
          setSelectedId(null);
          setCollectionPickerOpen(false);
          return;
        }
        if (activeCollectionId) {
          setSelectedIds([]);
          setSelectionMode(false);
          setMovePickerOpen(false);
          setActiveCollectionId(null);
          setCustomizingCol(false);
          return;
        }
        if (searchOpen) {
          if (query || searchKind !== "all") {
            setQuery("");
            setSearchKind("all");
          } else {
            closeSearch();
          }
          return;
        }
        if (accountOpen || settingsOpen) {
          setAccountOpen(false);
          setSettingsOpen(false);
          setConfirmClear(false);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    composerOpen,
    composerCreatingCol,
    composerColPickerOpen,
    creatingCollection,
    movePickerOpen,
    selectionMode,
    selectedIds.length,
    searchOpen,
    query,
    searchKind,
    selectedId,
    activeCollectionId,
    accountOpen,
    settingsOpen,
    soundOn,
    closeSearch,
    stopRecording,
  ]);

  // Autofocus active sheets.
  useEffect(() => {
    if (composerOpen) schedule(() => textareaRef.current?.focus(), 90);
  }, [composerOpen, schedule]);

  useEffect(() => {
    if (searchOpen) schedule(() => searchInputRef.current?.focus(), 80);
  }, [searchOpen, schedule]);

  useEffect(() => {
    if (creatingCollection) schedule(() => newColInputRef.current?.focus(), 80);
  }, [creatingCollection, schedule]);

  useEffect(() => {
    if (composerCreatingCol) {
      schedule(() => composerNewColInputRef.current?.focus(), 80);
    }
  }, [composerCreatingCol, schedule]);

  useRestoreFocus(searchOpen);
  useRestoreFocus(Boolean(activeCollectionId));
  useRestoreFocus(Boolean(selectedId));
  useRestoreFocus(creatingCollection);
  useRestoreFocus(composerOpen);

  const startPitchMeter = useCallback((stream: MediaStream) => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      pitchCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);
      micSourceRef.current = source;
      analyserRef.current = analyser;

      const timeBuf = new Float32Array(analyser.fftSize);
      const freqBuf = new Uint8Array(analyser.frequencyBinCount);

      const tick = (now: number) => {
        if (!analyserRef.current) return;
        if (now - lastSampleRef.current >= 70) {
          lastSampleRef.current = now;
          analyser.getFloatTimeDomainData(timeBuf);
          analyser.getByteFrequencyData(freqBuf);
          const nextBar = samplePitchLevel(timeBuf, freqBuf, ctx.sampleRate);
          const updated = [...pitchHistoryRef.current.slice(1), nextBar];
          pitchHistoryRef.current = updated;
          setPitchBars(updated);
        }
        pitchRafRef.current = window.requestAnimationFrame(tick);
      };
      pitchRafRef.current = window.requestAnimationFrame(tick);
    } catch {
      // Ignore pitch visualization errors; recording continues.
    }
  }, []);

  // Recording elapsed timer.
  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      setRecordSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const startRecording = async () => {
    setMicError(null);
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setMicError("Microphone unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const startedAt = Date.now();
      const rec = new MediaRecorder(stream);
      recorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: rec.mimeType || "audio/webm",
        });
        chunksRef.current = [];
        stopStream();
        if (blob.size > 0) {
          pendingAudioBlobRef.current = blob;
          const dur = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          setVoiceMemo({
            durationSec: dur,
            audioUrl: URL.createObjectURL(blob),
            transcriptStatus: "pending",
          });
        }
      };
      rec.start();
      startPitchMeter(stream);
      setRecordSeconds(0);
      setRecording(true);
      playSound(soundOn, "micOn");
      triggerHaptic(10);
    } catch {
      setMicError("Mic blocked. Allow access or attach audio.");
    }
  };

  const toggleRecording = () => {
    if (recording) {
      stopRecording(false);
      playSound(soundOn, "micOff");
    } else {
      void startRecording();
    }
  };

  const discardVoiceMemo = () => {
    if (voiceMemo?.audioUrl?.startsWith("blob:")) {
      URL.revokeObjectURL(voiceMemo.audioUrl);
    }
    pendingAudioBlobRef.current = null;
    setVoiceMemo(null);
    setRecordSeconds(0);
  };

  const handleFilesSelected = (
    fileList: FileList | null,
    forcedKind: "image" | "file",
  ) => {
    const { attachments: next, files } = filesToAttachments(
      fileList,
      forcedKind,
    );
    if (next.length === 0) return;
    const validIds = new Set<string>();
    let rejected = 0;
    for (const f of files) {
      if (isRemoteSynced && f.file.size > MAX_UPLOAD_BYTES) {
        rejected += 1;
        continue;
      }
      validIds.add(f.tempId);
      pendingUploadsRef.current.set(f.tempId, f.file);
    }
    const accepted = next.filter((a) => {
      if (validIds.has(a.id)) return true;
      revokeAttachmentUrl(a);
      return false;
    });
    if (rejected > 0) {
      showToast(
        `${rejected} file${rejected === 1 ? "" : "s"} exceeded 25 MB limit`,
        true,
      );
    }
    if (accepted.length === 0) return;
    setAttachments((prev) => [...prev, ...accepted]);
    playSound(soundOn, "tick");
  };

  const handleAddMediaToItem = (itemId: string, fileList: FileList | null) => {
    const { attachments: next, files } = filesToAttachments(fileList);
    if (next.length === 0) return;
    const validIds = new Set<string>();
    let rejected = 0;
    for (const f of files) {
      if (isRemoteSynced && f.file.size > MAX_UPLOAD_BYTES) {
        rejected += 1;
        continue;
      }
      validIds.add(f.tempId);
    }
    const accepted = next.filter((a) => {
      if (validIds.has(a.id)) return true;
      revokeAttachmentUrl(a);
      return false;
    });
    if (rejected > 0) {
      showToast(
        `${rejected} file${rejected === 1 ? "" : "s"} exceeded 25 MB limit`,
        true,
      );
    }
    if (accepted.length === 0) return;
    updateItem(itemId, (it) => ({
      ...it,
      attachments: [...(it.attachments ?? []), ...accepted],
    }));
    if (isRemoteSynced && isUuid(itemId)) {
      for (const f of files.filter((x) => validIds.has(x.tempId))) {
        void uploadReferenceAsset(itemId, f.file)
          .then((uploaded) => {
            setItems((prev) =>
              prev.map((it) =>
                it.id !== itemId
                  ? it
                  : {
                      ...it,
                      attachments: it.attachments?.map((a) =>
                        a.id === f.tempId ? uploaded : a,
                      ),
                    },
              ),
            );
          })
          .catch((err) => {
            setItems((prev) =>
              prev.map((it) =>
                it.id !== itemId
                  ? it
                  : {
                      ...it,
                      attachments: it.attachments?.filter(
                        (a) => a.id !== f.tempId,
                      ),
                    },
              ),
            );
            showToast(
              err instanceof Error ? err.message : "Upload failed",
              true,
            );
          });
      }
    }
    playSound(soundOn, "save");
  };

  const removeComposerAttachment = (id: string) => {
    pendingUploadsRef.current.delete(id);
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      revokeAttachmentUrl(target);
      return prev.filter((a) => a.id !== id);
    });
  };

  const queueUndo = (
    label: string,
    snapshotItems: SavedItem[],
    snapshotCols: Collection[],
    commit?: () => void,
  ) => {
    if (pendingUndoCommitRef.current) {
      pendingUndoCommitRef.current();
      pendingUndoCommitRef.current = null;
    }
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    pendingUndoCommitRef.current = commit ?? null;
    setUndoState({
      label,
      items: snapshotItems,
      collections: snapshotCols,
      commit,
    });
    undoTimerRef.current = window.setTimeout(() => {
      pendingUndoCommitRef.current?.();
      pendingUndoCommitRef.current = null;
      setUndoState(null);
    }, 6000);
  };

  const removeItemAttachment = (itemId: string, att: Attachment) => {
    const prevItems = items;
    const prevCols = collections;
    updateItem(itemId, (it) => ({
      ...it,
      attachments: it.attachments?.filter((a) => a.id !== att.id),
    }));
    queueUndo(
      `Removed ${att.name}`,
      prevItems,
      prevCols,
      isRemoteSynced && isUuid(itemId) && isUuid(att.id)
        ? () => {
            void fetch(
              `/api/references/${itemId}/assets?assetId=${encodeURIComponent(att.id)}`,
              { method: "DELETE" },
            )
              .then((res) => {
                if (!res.ok) showToast("Failed to delete attachment", true);
              })
              .catch(() => showToast("Failed to delete attachment", true));
          }
        : undefined,
    );
    playSound(soundOn, "tick");
  };

  const detectedUrls = useMemo(() => {
    const found = extractAllUrls(draft);
    if (dismissedUrls.length === 0) return found;
    const blocked = new Set(dismissedUrls);
    return found.filter((u) => !blocked.has(u));
  }, [draft, dismissedUrls]);

  const detectedUrl = detectedUrls[0];

  const primaryKind = useMemo<ItemKind | null>(() => {
    if (detectedUrl) return "link";
    if (attachments.some((a) => a.kind === "image")) return "image";
    if (attachments.length > 0) return "file";
    if (draft.trim()) return "note";
    if (recording || voiceMemo) return "audio";
    return null;
  }, [detectedUrl, attachments, draft, recording, voiceMemo]);

  const canSave =
    draft.trim().length > 0 ||
    attachments.length > 0 ||
    Boolean(voiceMemo) ||
    recording;

  const handleSave = () => {
    if (!canSave) return;
    if (recording) stopRecording(false);

    const trimmed = draft.trim();
    const url = detectedUrls[0];
    const extraUrls =
      detectedUrls.length > 1 ? detectedUrls.slice(1) : undefined;
    const rawBody = stripUrls(trimmed, detectedUrls);
    const kind: ItemKind = url
      ? "link"
      : attachments.some((a) => a.kind === "image")
        ? "image"
        : attachments.length > 0
          ? "file"
          : rawBody
            ? "note"
            : "audio";

    const lines = rawBody
      .split(/\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const derivedTitle = deriveTitle(rawBody, url, kind, attachments.length);
    const cleanNote = lines.length > 1 ? lines.slice(1).join("\n") : "";
    const noteText = kind === "note" ? rawBody.trim() : cleanNote;
    const targetColId = collectionMap[composerCollectionId]
      ? composerCollectionId
      : unsortedId;

    const capturedAttachments = [...attachments];
    const capturedFiles = capturedAttachments
      .map((att) => ({
        att,
        file: pendingUploadsRef.current.get(att.id),
      }))
      .filter((x): x is { att: Attachment; file: File } => Boolean(x.file));
    const capturedAudio = pendingAudioBlobRef.current;
    const capturedMemo = voiceMemo;
    pendingUploadsRef.current.clear();
    pendingAudioBlobRef.current = null;

    const tempId = `ref-${Date.now().toString(36)}`;
    const saved: SavedItem = {
      id: tempId,
      kind,
      collectionId: targetColId,
      title: derivedTitle,
      note: noteText,
      url,
      extraUrls,
      originalUrl: url,
      domain: url ? getDomain(url) : undefined,
      createdAt: "Just now",
      status: isRetryableItemKind(kind) ? "queued" : "ready",
      voiceMemo: capturedMemo ?? undefined,
      attachments:
        capturedAttachments.length > 0 ? capturedAttachments : undefined,
    };

    // Save-before-processing: item appears immediately.
    setItems((prev) => [saved, ...prev]);
    setDraft("");
    setDismissedUrls([]);
    setAttachments([]);
    setVoiceMemo(null);
    setRecordSeconds(0);
    setMicError(null);
    setComposerOpen(false);
    setComposerColPickerOpen(false);
    setComposerCreatingCol(false);
    setSelectedId(null);
    setFlashId(tempId);
    setMascotSaved(true);
    playSound(soundOn, "save");
    triggerHaptic(14);

    schedule(
      () => recentRailRef.current?.scrollTo({ left: 0, behavior: "smooth" }),
      60,
    );
    schedule(() => setMascotSaved(false), 580);
    schedule(() => setFlashId((prev) => (prev === tempId ? null : prev)), 950);

    if (isRemoteSynced) {
      void (async () => {
        // If the selected collection was just created and still has a temp ID, wait for its canonical UUID.
        let resolvedCollectionId = targetColId;
        const pendingCol =
          pendingCollectionPromisesRef.current.get(targetColId);
        if (pendingCol) {
          const realColId = await pendingCol;
          if (!realColId) {
            throw new Error("Collection failed to save — please retry");
          }
          resolvedCollectionId = realColId;
        }

        const remoteNote = extraUrls?.length
          ? [noteText, ...extraUrls].filter(Boolean).join("\n")
          : noteText;

        const res = await fetch("/api/references", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind,
            collectionId: resolvedCollectionId,
            title: derivedTitle,
            note: remoteNote,
            url: url ?? undefined,
          }),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(errBody?.error || "Save failed");
        }
        const { item: created } = (await res.json()) as { item: SavedItem };

        setItems((prev) =>
          prev.map((it) =>
            it.id === tempId
              ? {
                  ...created,
                  note: extraUrls?.length ? noteText : created.note,
                  extraUrls: extraUrls ?? created.extraUrls,
                  attachments: capturedAttachments.length
                    ? capturedAttachments
                    : created.attachments,
                  voiceMemo: capturedMemo ?? created.voiceMemo,
                }
              : it,
          ),
        );

        // Upload attachments to private Storage bucket after canonical reference exists.
        const failedUploads: string[] = [];
        for (const { att, file } of capturedFiles) {
          try {
            const attachment = await uploadReferenceAsset(created.id, file);
            setItems((prev) =>
              prev.map((it) =>
                it.id !== created.id
                  ? it
                  : {
                      ...it,
                      attachments: it.attachments?.map((a) =>
                        a.id === att.id ? attachment : a,
                      ),
                    },
              ),
            );
          } catch {
            failedUploads.push(att.name);
            revokeAttachmentUrl(att);
            setItems((prev) =>
              prev.map((it) =>
                it.id !== created.id
                  ? it
                  : {
                      ...it,
                      attachments: it.attachments?.filter(
                        (a) => a.id !== att.id,
                      ),
                    },
              ),
            );
          }
        }
        if (failedUploads.length > 0) {
          showToast(`Upload failed for ${failedUploads.join(", ")}`, true);
        }

        if (capturedAudio && capturedMemo) {
          try {
            const memoFile = new File([capturedAudio], "voice-memo.webm", {
              type: capturedAudio.type || "audio/webm",
            });
            const attachment = await uploadReferenceAsset(
              created.id,
              memoFile,
              capturedMemo.durationSec,
            );
            if (
              attachment.audioUrl &&
              capturedMemo.audioUrl?.startsWith("blob:")
            ) {
              URL.revokeObjectURL(capturedMemo.audioUrl);
            }
            setItems((prev) =>
              prev.map((it) =>
                it.id !== created.id || !it.voiceMemo
                  ? it
                  : {
                      ...it,
                      voiceMemo: {
                        ...it.voiceMemo,
                        audioUrl: attachment.audioUrl ?? it.voiceMemo.audioUrl,
                        assetId: attachment.id,
                      },
                    },
              ),
            );
          } catch {
            showToast("Voice memo upload failed", true);
          }
        }
      })().catch((err) => {
        setItems((prev) => prev.filter((it) => it.id !== tempId));
        showToast(
          err instanceof Error ? err.message : "Could not save item",
          true,
        );
      });
    }
  };

  const handleCreateCollection = (
    e: React.FormEvent,
    selectInComposer = false,
  ) => {
    e.preventDefault();
    const name = newColName.trim();
    if (!name) return;
    const tempId = `col-${Date.now().toString(36)}`;
    const colorId = newColColor;
    const customHex = newColCustomHex;
    const icon = newColIcon;

    setCollections((prev) => [
      ...prev,
      { id: tempId, name, colorId, customHex, icon },
    ]);
    setNewColName("");
    setNewColCustomHex(undefined);
    setCreatingCollection(false);
    if (selectInComposer) {
      setComposerCollectionId(tempId);
      setComposerCreatingCol(false);
      setComposerColPickerOpen(false);
    }
    setNewColColor(
      PICKABLE_COLORS[
        (PICKABLE_COLORS.indexOf(newColColor) + 1) % PICKABLE_COLORS.length
      ],
    );
    playSound(soundOn, "save");
    triggerHaptic(10);
    showToast(`Created ${name}`);

    if (isRemoteSynced) {
      const colPromise = fetch("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, colorId, customHex, icon }),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error("Failed to create collection");
          return res.json() as Promise<{ collection: Collection }>;
        })
        .then(({ collection }) => {
          setCollections((prev) =>
            prev.map((c) => (c.id === tempId ? collection : c)),
          );
          if (selectInComposer) setComposerCollectionId(collection.id);
          return collection.id;
        })
        .catch(() => {
          setCollections((prev) => prev.filter((c) => c.id !== tempId));
          showToast("Could not create collection", true);
          return null;
        })
        .finally(() => {
          pendingCollectionPromisesRef.current.delete(tempId);
        });
      pendingCollectionPromisesRef.current.set(tempId, colPromise);
    }
  };

  const handleDeleteCollection = (col: Collection) => {
    if (col.isSystem) return;
    const movedCount = items.filter((it) => it.collectionId === col.id).length;
    queueUndo(
      movedCount > 0
        ? `Removed ${col.name} · ${movedCount} moved to Unsorted`
        : `Removed ${col.name}`,
      items,
      collections,
      isRemoteSynced && isUuid(col.id)
        ? () => {
            void fetch(`/api/collections/${col.id}`, { method: "DELETE" })
              .then((res) => {
                if (!res.ok) showToast("Failed to delete collection", true);
              })
              .catch(() => showToast("Failed to delete collection", true));
          }
        : undefined,
    );
    setItems((prev) =>
      prev.map((it) =>
        it.collectionId === col.id ? { ...it, collectionId: unsortedId } : it,
      ),
    );
    setCollections((prev) => prev.filter((c) => c.id !== col.id));
    setSelectedIds([]);
    setSelectionMode(false);
    setMovePickerOpen(false);
    setActiveCollectionId(null);
    setCustomizingCol(false);
    setSelectedIds([]);
    playSound(soundOn, "tick");
  };

  const copyForAgent = async (item: SavedItem) => {
    const colName = collectionMap[item.collectionId]?.name ?? "Unsorted";
    const lines = buildAgentCopy(item, colName);

    if (!navigator.clipboard?.writeText) {
      showToast("Clipboard blocked", true);
      return;
    }
    try {
      await navigator.clipboard.writeText(lines);
      setCopiedId(item.id);
      playSound(soundOn, "copy");
      triggerHaptic(8);
      showToast("Copied");
      schedule(
        () => setCopiedId((prev) => (prev === item.id ? null : prev)),
        1400,
      );
    } catch {
      showToast("Clipboard blocked", true);
    }
  };

  const handleClearFeed = () => {
    const deleteIds = items.map((it) => it.id).filter((id) => isUuid(id));
    queueUndo(
      `Cleared ${pluralize(items.length, "item")}`,
      items,
      collections,
      isRemoteSynced && deleteIds.length > 0
        ? () => {
            for (let i = 0; i < deleteIds.length; i += 100) {
              const chunk = deleteIds.slice(i, i + 100);
              void fetch("/api/references/batch", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "delete", ids: chunk }),
              })
                .then((res) => {
                  if (!res.ok) showToast("Failed to delete items", true);
                })
                .catch(() => showToast("Failed to delete items", true));
            }
          }
        : undefined,
    );
    setItems([]);
    setClearedOnce(true);
    setSelectedId(null);
    setSettingsOpen(false);
    setConfirmClear(false);
    playSound(soundOn, "tick");
  };

  const handleDeleteItem = (item: SavedItem) => {
    queueUndo(
      "Removed item",
      items,
      collections,
      isRemoteSynced && isUuid(item.id)
        ? () => {
            void fetch(`/api/references/${item.id}`, { method: "DELETE" })
              .then((res) => {
                if (!res.ok) showToast("Failed to delete item", true);
              })
              .catch(() => showToast("Failed to delete item", true));
          }
        : undefined,
    );
    setItems((prev) => prev.filter((it) => it.id !== item.id));
    setSelectedIds((prev) => prev.filter((id) => id !== item.id));
    setSelectedId(null);
    playSound(soundOn, "tick");
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length === 0) return;
    const toRemove = new Set(selectedIds);
    const deleteIds = [...toRemove].filter((id) => isUuid(id));
    const count = toRemove.size;
    queueUndo(
      `Deleted ${count} ${count === 1 ? "item" : "items"}`,
      items,
      collections,
      isRemoteSynced && deleteIds.length > 0
        ? () => {
            for (let i = 0; i < deleteIds.length; i += 100) {
              const chunk = deleteIds.slice(i, i + 100);
              void fetch("/api/references/batch", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "delete", ids: chunk }),
              })
                .then((res) => {
                  if (!res.ok) showToast("Failed to delete items", true);
                })
                .catch(() => showToast("Failed to delete items", true));
            }
          }
        : undefined,
    );
    setItems((prev) => prev.filter((it) => !toRemove.has(it.id)));
    setSelectedIds([]);
    setSelectionMode(false);
    setMovePickerOpen(false);
    playSound(soundOn, "tick");
    triggerHaptic(12);
  };

  const clearSelection = () => {
    setSelectedIds([]);
    setSelectionMode(false);
    setMovePickerOpen(false);
  };

  const handleMoveSelected = (targetCollectionId: string) => {
    if (selectedIds.length === 0) return;
    const targetCol = collectionMap[targetCollectionId];
    const targetName = targetCol?.name ?? "Unsorted";
    if (isRemoteSynced && !isUuid(targetCollectionId)) {
      showToast("Collection is still saving — try again in a moment", true);
      return;
    }
    const toMove = new Set(selectedIds);
    const actuallyMoved = items.filter(
      (it) =>
        toMove.has(it.id) &&
        it.collectionId !== targetCollectionId &&
        (!isRemoteSynced || isUuid(it.id)),
    );
    if (actuallyMoved.length === 0) {
      setMovePickerOpen(false);
      showToast(
        isRemoteSynced &&
          items.some(
            (it) => toMove.has(it.id) && it.collectionId !== targetCollectionId,
          )
          ? "Selected items are still saving — try again in a moment"
          : `Already in ${targetName}`,
        isRemoteSynced &&
          items.some(
            (it) => toMove.has(it.id) && it.collectionId !== targetCollectionId,
          ),
      );
      return;
    }
    const prevColById = new Map(
      actuallyMoved.map((it) => [it.id, it.collectionId]),
    );
    const moveIds = actuallyMoved.map((it) => it.id);
    const movedIdSet = new Set(moveIds);
    const count = actuallyMoved.length;

    if (isRemoteSynced) {
      // Flush any previous pending undo commit BEFORE overwriting pendingMoveCollectionRef.
      if (pendingUndoCommitRef.current) {
        pendingUndoCommitRef.current();
        pendingUndoCommitRef.current = null;
      }
      for (const it of actuallyMoved) {
        pendingMoveCollectionRef.current.set(it.id, {
          prevCollectionId: it.collectionId,
          nextCollectionId: targetCollectionId,
        });
      }
    }

    queueUndo(
      `Moved ${count} ${count === 1 ? "item" : "items"} to ${targetName}`,
      items,
      collections,
      isRemoteSynced && isUuid(targetCollectionId)
        ? () => {
            const activeIds = moveIds.filter((id) => {
              const pending = pendingMoveCollectionRef.current.get(id);
              if (!pending || pending.nextCollectionId !== targetCollectionId) {
                return false;
              }
              pendingMoveCollectionRef.current.delete(id);
              return true;
            });
            for (let i = 0; i < activeIds.length; i += 100) {
              const chunk = activeIds.slice(i, i + 100);
              const revertChunk = () => {
                const chunkSet = new Set(chunk);
                setItems((prev) =>
                  prev.map((it) => {
                    if (!chunkSet.has(it.id)) return it;
                    const prevCol = prevColById.get(it.id);
                    return prevCol && it.collectionId === targetCollectionId
                      ? { ...it, collectionId: prevCol }
                      : it;
                  }),
                );
                showToast(
                  "Failed to move items — restored previous location",
                  true,
                );
              };
              void fetch("/api/references/batch", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "move",
                  ids: chunk,
                  collectionId: targetCollectionId,
                }),
              })
                .then((res) => {
                  if (!res.ok) revertChunk();
                })
                .catch(revertChunk);
            }
          }
        : undefined,
    );
    setItems((prev) =>
      prev.map((it) =>
        movedIdSet.has(it.id)
          ? { ...it, collectionId: targetCollectionId }
          : it,
      ),
    );
    clearSelection();
    playSound(soundOn, "save");
    triggerHaptic(12);
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
    playSound(soundOn, "tick");
    triggerHaptic(8);
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  };

  const startLongPress = (id: string, e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (selectionMode || selectedIds.length > 0) return;
    cancelLongPress();
    longPressOriginRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressClickIdRef.current = id;
      schedule(() => {
        if (suppressClickIdRef.current === id)
          suppressClickIdRef.current = null;
      }, 400);
      setSelectionMode(true);
      setSelectedIds([id]);
      playSound(soundOn, "open");
      triggerHaptic(16);
    }, 450);
  };

  const moveLongPress = (e: React.PointerEvent) => {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 8) {
      cancelLongPress();
    }
  };

  const handleUndo = () => {
    if (!undoState) return;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    pendingUndoCommitRef.current = null;
    pendingMoveCollectionRef.current.clear();
    setItems(undoState.items);
    setCollections(undoState.collections);
    setUndoState(null);
    setClearedOnce(false);
    playSound(soundOn, "undo");
  };

  const closePopovers = () => {
    setAccountOpen(false);
    setSettingsOpen(false);
    setConfirmClear(false);
  };

  const openComposer = (targetCollectionId?: string) => {
    closePopovers();
    closeSearch();
    setMicError(null);
    setComposerColPickerOpen(false);
    setComposerCreatingCol(false);
    setComposerCollectionId(
      targetCollectionId ?? activeCollectionId ?? unsortedId,
    );
    setComposerOpen(true);
    playSound(soundOn, "open");
  };

  const handleCloseComposer = () => {
    stopRecording(true);
    setComposerColPickerOpen(false);
    setComposerCreatingCol(false);
    setComposerOpen(false);
    playSound(soundOn, "tick");
  };

  const updatePreferenceRemote = (patch: {
    soundEnabled?: boolean;
    avatarPack?: WinkfoldPack;
  }) => {
    if (!isRemoteSynced) return;
    void fetch("/api/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => {});
  };

  const clearPrivateState = useCallback(() => {
    bootstrapSeqRef.current += 1;
    allowLocalPersistRef.current = false;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    pendingUndoCommitRef.current = null;
    setUndoState(null);
    setAuthenticated(false);
    setUserEmail(null);
    setItems([]);
    setCollections(SEED_COLLECTIONS.slice(0, 1));
    setSelectedId(null);
    setSelectedIds([]);
    setSelectionMode(false);
    setMovePickerOpen(false);
    setActiveCollectionId(null);
    setRemoteSearchResults(null);
    setQuery("");
    setSearchKind("all");
    setAccountOpen(false);
  }, []);

  const handleSignedOut = useCallback(() => {
    clearPrivateState();
    showToast("Signed out");
  }, [clearPrivateState, showToast]);

  const handleClerkSessionChange = useCallback(() => {
    clearPrivateState();
    fetchBootstrap();
  }, [clearPrivateState, fetchBootstrap]);

  const localSearchResults = useMemo(
    () => searchItemsLocal(items, collectionMap, query, searchKind),
    [items, collectionMap, query, searchKind],
  );

  const searchResults = remoteSearchResults ?? localSearchResults;

  const updateQuery = useCallback((next: string) => {
    setQuery(next);
    setSearchCursor(0);
  }, []);

  const updateSearchKind = useCallback((next: ItemKind | "all") => {
    setSearchKind(next);
    setSearchCursor(0);
  }, []);

  const mascotMood: MascotMood = composerOpen
    ? recording
      ? "listening"
      : detectedUrl
        ? "link"
        : "idle"
    : mascotSaved
      ? "saved"
      : hasQueued
        ? "queued"
        : "idle";

  const renderCard = (item: SavedItem, layout: "rail" | "list" | "grid") => {
    const selecting = selectionMode || selectedIds.length > 0;
    return (
      <ItemCard
        key={item.id}
        item={item}
        layout={layout}
        collection={
          collectionMap[item.collectionId] ?? collectionMap[unsortedId]
        }
        hideCollectionPill={Boolean(activeCollection)}
        isFlash={flashId === item.id}
        selecting={selecting}
        selectedIndex={selectedIds.indexOf(item.id)}
        onToggleSelect={
          layout === "list" || layout === "grid"
            ? () => {
                setSelectionMode(true);
                setSelectedIds((prev) =>
                  prev.includes(item.id)
                    ? prev.filter((x) => x !== item.id)
                    : [...prev, item.id],
                );
                playSound(soundOn, "tick");
                triggerHaptic(8);
              }
            : undefined
        }
        onPointerDown={(e) => startLongPress(item.id, e)}
        onPointerMove={moveLongPress}
        onPointerUpOrCancel={cancelLongPress}
        onContextMenu={(e) => {
          if (selectedIds.length > 0 || longPressOriginRef.current) {
            e.preventDefault();
          }
        }}
        onPress={() => {
          if (suppressClickIdRef.current === item.id) {
            suppressClickIdRef.current = null;
            return;
          }
          suppressClickIdRef.current = null;
          if (selecting) {
            toggleSelectId(item.id);
            return;
          }
          closePopovers();
          setCollectionPickerOpen(false);
          setSaveState("idle");
          setSelectedId(item.id);
          playSound(soundOn, "tick");
        }}
      />
    );
  };

  return (
    <div className="relative min-h-screen bg-[#f6f2ea] text-[#181614] antialiased selection:bg-[#181614] selection:text-[#f6f2ea]">
      {clerkEnabled && (
        <ClerkSessionSync
          onSessionChange={handleClerkSessionChange}
          onEmailChange={setUserEmail}
        />
      )}
      <input
        ref={detailMediaInputRef}
        type="file"
        accept="image/*,*/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (selectedId) handleAddMediaToItem(selectedId, e.target.files);
          e.target.value = "";
        }}
      />

      {(accountOpen || settingsOpen) && !composerOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-20 bg-[#181614]/15 backdrop-blur-[1.5px] transition-opacity"
          onClick={closePopovers}
        />
      )}

      <header className="relative z-30 mx-auto flex max-w-4xl items-center justify-between px-5 pt-6 pb-3">
        <div className="flex min-h-[44px] items-center">
          <h1 className="steal-wordmark select-none text-[32px] text-[#181614] sm:text-[36px]">
            Steal
          </h1>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setConfirmClear(false);
              setAccountOpen((v) => !v);
              playSound(soundOn, "tick");
            }}
            aria-label="Account & avatar"
            aria-expanded={accountOpen}
            className={`flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-b-[2.5px] bg-[#f3ecde] shadow-[0_4px_10px_-3px_rgba(24,20,14,0.22)] transition-all duration-100 active:translate-y-[1.5px] active:border-b active:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${
              accountOpen
                ? "border-[#181614] border-b-black ring-2 ring-[#d6b22d]/60"
                : "border-[#e2d9c8] border-b-[#cabda6] hover:border-[#c9bda6]"
            }`}
          >
            <img
              src={winkfoldUrl(avatarPack, userEmail ?? "steal-user", 80)}
              alt="Account avatar"
              className="h-full w-full object-cover"
            />
          </button>

          {accountOpen && (
            <div
              role="dialog"
              aria-label="Account menu"
              className="steal-pop absolute top-13 right-0 z-40 w-72 rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-3.5 shadow-[0_22px_48px_-18px_rgba(24,20,14,0.35)]"
            >
              <div className="flex items-center gap-3 px-0.5 pb-3">
                <img
                  src={winkfoldUrl(avatarPack, userEmail ?? "steal-user", 96)}
                  alt=""
                  className="h-11 w-11 shrink-0 rounded-full border border-[#e4dbc9] bg-[#f3ecde] object-cover"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#181614]">
                    {userEmail ?? "Your library"}
                  </p>
                  <p className="text-[11.5px] text-[#6a6359] tabular-nums">
                    {pluralize(items.length, "item")} ·{" "}
                    {pluralize(collections.length, "collection")}
                  </p>
                </div>
              </div>

              <div className="border-t border-[#ece5d7] pt-2.5 pb-1">
                <p className="px-0.5 pb-2 text-[11px] font-medium text-[#6a6359]">
                  Avatar
                </p>
                <div
                  role="radiogroup"
                  aria-label="Avatar style"
                  className="flex items-start justify-between gap-1"
                >
                  {WINKFOLD_PACKS.map((pack) => {
                    const active = avatarPack === pack.id;
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: Avatar buttons need custom illustrated radio styling.
                      <button
                        key={pack.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => {
                          setAvatarPack(pack.id);
                          updatePreferenceRemote({ avatarPack: pack.id });
                          playSound(soundOn, "boop");
                        }}
                        aria-label={`${pack.label} avatar`}
                        className="flex flex-col items-center gap-1 focus-visible:outline-none"
                      >
                        <span
                          className={`flex h-10 w-10 items-center justify-center overflow-hidden rounded-full border transition-transform hover:scale-105 active:scale-92 ${
                            active
                              ? "border-[#181614] ring-2 ring-[#d6b22d]/80"
                              : "border-[#e4dbc9] bg-white opacity-85 hover:opacity-100"
                          }`}
                        >
                          <img
                            src={winkfoldUrl(
                              pack.id,
                              userEmail ?? "steal-user",
                              72,
                            )}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        </span>
                        <span
                          className={`text-[9.5px] font-medium ${active ? "text-[#181614]" : "text-[#7a7367]"}`}
                        >
                          {pack.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-2 border-t border-[#ece5d7] pt-2.5">
                {dataMode === "supabase" && clerkEnabled ? (
                  <ClerkAuthControls
                    authenticated={authenticated}
                    onCloseMenu={() => setAccountOpen(false)}
                    onSignedOut={handleSignedOut}
                    onError={(msg) => showToast(msg, true)}
                  />
                ) : (
                  <p className="flex items-center gap-1.5 px-1 text-[11px] text-[#7a7367]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#d6b22d]" />
                    Local mode · saved in this browser
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-4xl px-5 pt-1 pb-44">
        <div className="space-y-6">
          <section aria-label="Recent captures">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-baseline gap-2">
                <h2 className="text-[15px] font-semibold tracking-tight text-[#181614]">
                  Recent
                </h2>
                <span className="text-[11.5px] font-medium text-[#6a6359] tabular-nums">
                  {items.length}
                </span>
              </div>
              {items.length > 2 && (
                <div className="hidden items-center gap-1.5 sm:flex">
                  <button
                    type="button"
                    onClick={() =>
                      recentRailRef.current?.scrollBy({
                        left: -260,
                        behavior: "smooth",
                      })
                    }
                    aria-label="Scroll recent left"
                    className={`flex h-8 w-8 items-center justify-center rounded-full text-[#4a443b] ${TACTILE_LIGHT}`}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      recentRailRef.current?.scrollBy({
                        left: 260,
                        behavior: "smooth",
                      })
                    }
                    aria-label="Scroll recent right"
                    className={`flex h-8 w-8 items-center justify-center rounded-full text-[#4a443b] ${TACTILE_LIGHT}`}
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {items.length === 0 ? (
              <div className="rounded-[24px] border border-dashed border-[#dfd6c5] bg-white/55 px-6 py-10 text-center">
                <p className="text-[15px] font-semibold text-[#181614]">
                  Your stash is empty
                </p>
                <p className="mt-1 text-[12.5px] text-[#6a6359]">
                  Tap + below to capture something.
                </p>
                {clearedOnce && !isRemoteSynced && (
                  <button
                    type="button"
                    onClick={() => {
                      if (undoTimerRef.current) {
                        window.clearTimeout(undoTimerRef.current);
                      }
                      pendingUndoCommitRef.current = null;
                      setUndoState(null);
                      setItems(SEED_ITEMS);
                      setCollections(SEED_COLLECTIONS);
                      setClearedOnce(false);
                      playSound(soundOn, "undo");
                    }}
                    className="mt-3 inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[#6a6359] underline decoration-[#d6ccba] underline-offset-4 hover:text-[#181614]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restore demo
                  </button>
                )}
              </div>
            ) : (
              <div className="relative -mx-5">
                <div
                  ref={recentRailRef}
                  className="steal-no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto px-5 pt-1 pb-2"
                >
                  {items.map((it) => renderCard(it, "rail"))}
                </div>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 right-0 w-14 bg-gradient-to-l from-[#f6f2ea] via-[#f6f2ea]/65 to-transparent"
                />
              </div>
            )}
          </section>

          <section
            aria-label="Collections"
            className="steal-graph-bg -mx-5 rounded-t-[32px] border-t border-[#e8e0d1]/70 px-5 pt-5 pb-8 sm:mx-0 sm:rounded-[32px] sm:border sm:border-[#e6ddd0]/80 sm:px-6"
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-[22px] font-bold tracking-tight text-[#181614]">
                Collections
              </h2>
              <div className="flex items-center gap-2.5">
                <span className="text-[12.5px] font-medium text-[#6a6359] tabular-nums">
                  {pluralize(collections.length, "folder")}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingCollection(true);
                    playSound(soundOn, "open");
                  }}
                  aria-label="New collection"
                  aria-expanded={creatingCollection}
                  className={`flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${TACTILE_STONE}`}
                >
                  <FolderPlus className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-5 md:grid-cols-3">
              {collections.map((col, idx) => (
                <FolderCard
                  key={col.id}
                  collection={col}
                  items={itemsByCollection[col.id] ?? []}
                  flipLip={idx % 2 === 1}
                  onClick={() => {
                    closePopovers();
                    setSaveState("idle");
                    setActiveCollectionId(col.id);
                    playSound(soundOn, "open");
                  }}
                />
              ))}
            </div>
          </section>
        </div>
      </main>

      {searchOpen && !composerOpen && !selectedItem && !activeCollection && (
        <SearchStudio
          items={items}
          collections={collections}
          collectionMap={collectionMap}
          itemsByCollection={itemsByCollection}
          query={query}
          setQuery={updateQuery}
          searchKind={searchKind}
          setSearchKind={updateSearchKind}
          searchCursor={searchCursor}
          setSearchCursor={setSearchCursor}
          searchResults={searchResults}
          mascotBlink={mascotBlink}
          searchInputRef={searchInputRef}
          onClose={() => {
            closeSearch();
            playSound(soundOn, "tick");
          }}
          onOpenItem={(id) => {
            setSelectedId(id);
            playSound(soundOn, "open");
          }}
          onOpenCollection={(id) => {
            setActiveCollectionId(id);
            playSound(soundOn, "open");
          }}
          onTick={() => playSound(soundOn, "tick")}
          onHaptic={(ms) => triggerHaptic(ms)}
        />
      )}

      {creatingCollection && !composerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New collection"
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#181614]/25 p-3 backdrop-blur-[2px] sm:items-center sm:p-6"
        >
          <button
            type="button"
            aria-label="Close new collection dialog"
            tabIndex={-1}
            onClick={() => {
              setCreatingCollection(false);
              setNewColName("");
              setNewColCustomHex(undefined);
            }}
            className="fixed inset-0 cursor-default"
          />
          <div className="relative z-10 max-h-[90dvh] w-full max-w-md overflow-y-auto pb-1">
            <CreateCollectionForm
              name={newColName}
              setName={setNewColName}
              colorId={newColColor}
              setColorId={setNewColColor}
              customHex={newColCustomHex}
              setCustomHex={setNewColCustomHex}
              icon={newColIcon}
              setIcon={setNewColIcon}
              onSubmit={(e) => handleCreateCollection(e, false)}
              onCancel={() => {
                setCreatingCollection(false);
                setNewColName("");
                setNewColCustomHex(undefined);
              }}
              inputRef={newColInputRef}
            />
          </div>
        </div>
      )}

      {(undoState || toast) && !composerOpen && (
        <div
          role={toast?.error ? "alert" : "status"}
          className={`steal-pop fixed bottom-[106px] left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 overflow-hidden whitespace-nowrap rounded-full px-4 py-2 text-xs font-medium shadow-[0_14px_34px_-12px_rgba(24,20,14,0.45)] ${
            toast?.error
              ? "bg-rose-700 text-white"
              : "bg-[#181614] text-[#f6f2ea]"
          }`}
        >
          {undoState ? (
            <>
              <span>{undoState.label}</span>
              <button
                type="button"
                onClick={handleUndo}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[#d6b22d] px-3 py-0.5 font-semibold text-[#181614] active:scale-95"
              >
                <Undo2 className="h-3 w-3" />
                Undo
              </button>
              <span
                key={undoState.label}
                aria-hidden="true"
                className="steal-countdown pointer-events-none absolute inset-x-0 bottom-0 h-[2.5px] bg-[#d6b22d]"
              />
            </>
          ) : (
            <>
              {toast && !toast.error && (
                <Check className="h-3.5 w-3.5 shrink-0 text-[#d6b22d]" />
              )}
              <span>{toast?.msg}</span>
            </>
          )}
        </div>
      )}

      {(selectionMode || selectedIds.length > 0) &&
        !composerOpen &&
        !selectedItem && (
          <>
            {movePickerOpen && (
              <div
                aria-hidden="true"
                onClick={() => setMovePickerOpen(false)}
                className="fixed inset-0 z-[45]"
              />
            )}
            <div
              role="toolbar"
              aria-label="Selection actions"
              className="steal-pop fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/85 bg-[#f0e8da]/96 px-2 py-2 shadow-[0_3px_0_0_#d7ccba,0_18px_42px_-14px_rgba(24,20,14,0.34)] backdrop-blur-md sm:bottom-6 sm:gap-2 sm:px-2.5"
            >
              {movePickerOpen && (
                <div
                  role="dialog"
                  aria-label="Move selected items to collection"
                  className="steal-pop absolute bottom-full left-1/2 z-50 mb-3 w-[min(calc(100vw-2rem),310px)] -translate-x-1/2 overflow-hidden rounded-[22px] border border-[#dfd5c3] bg-[#fbf8f2] shadow-[0_22px_50px_-16px_rgba(24,20,14,0.38)]"
                >
                  <div className="flex items-center justify-between border-b border-[#ece5d7] px-4 py-2.5">
                    <p className="text-xs font-semibold text-[#181614] tabular-nums">
                      Move {selectedIds.length}{" "}
                      {selectedIds.length === 1 ? "item" : "items"} to…
                    </p>
                    <button
                      type="button"
                      onClick={() => setMovePickerOpen(false)}
                      aria-label="Close move picker"
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[#6a6359] transition-colors hover:bg-[#efe8da] hover:text-[#181614]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="max-h-[340px] space-y-0.5 overflow-y-auto p-1.5">
                    {collections.map((c) => {
                      const colTheme = resolveCollectionColor(c);
                      const count = (itemsByCollection[c.id] ?? []).length;
                      const isCurrent =
                        selectedIds.length > 0 &&
                        items
                          .filter((it) => selectedIds.includes(it.id))
                          .every((it) => it.collectionId === c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          disabled={isCurrent}
                          onClick={() => handleMoveSelected(c.id)}
                          className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-[14px] px-2.5 py-1.5 text-left transition-colors ${
                            isCurrent
                              ? "cursor-default bg-[#f1ebdf]/75 text-[#7a7266]"
                              : "text-[#181614] hover:bg-[#f1ebdf] active:bg-[#e8e0cf]"
                          }`}
                        >
                          <span
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-black/8 shadow-2xs"
                            style={{ backgroundColor: colTheme.front }}
                          >
                            <FolderGlyph
                              icon={c.icon}
                              className="h-3.5 w-3.5"
                              color={colTheme.textInk}
                            />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                            {c.name}
                          </span>
                          <span className="shrink-0 text-[11px] font-medium text-[#756d61] tabular-nums">
                            {isCurrent ? "Current" : count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={clearSelection}
                aria-label="Cancel selection"
                title="Cancel (Esc)"
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#181614] ${TACTILE_LIGHT}`}
              >
                <X className="h-4 w-4" />
              </button>

              {activeCollection && (
                <button
                  type="button"
                  onClick={() => {
                    const colIds = (
                      itemsByCollection[activeCollection.id] ?? []
                    ).map((it) => it.id);
                    const allSelected =
                      colIds.length > 0 &&
                      colIds.every((id) => selectedIds.includes(id));
                    setSelectedIds(allSelected ? [] : colIds);
                    if (allSelected) setMovePickerOpen(false);
                    playSound(soundOn, "tick");
                  }}
                  className={`min-h-[40px] shrink-0 rounded-full px-3.5 text-xs font-semibold text-[#4a443b] ${TACTILE_LIGHT}`}
                >
                  {(itemsByCollection[activeCollection.id] ?? []).length > 0 &&
                  (itemsByCollection[activeCollection.id] ?? []).every((it) =>
                    selectedIds.includes(it.id),
                  )
                    ? "Clear"
                    : "All"}
                </button>
              )}

              <button
                type="button"
                disabled={selectedIds.length === 0}
                aria-expanded={movePickerOpen}
                aria-label="Move selected items"
                onClick={() => {
                  setMovePickerOpen((v) => !v);
                  playSound(soundOn, "tick");
                }}
                className={`inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold sm:px-4 ${
                  selectedIds.length === 0
                    ? "cursor-not-allowed border border-[#dcd2c0] bg-[#ebe4d7] text-[#8f877b]"
                    : movePickerOpen
                      ? TACTILE_DARK
                      : `${TACTILE_LIGHT} text-[#181614]`
                }`}
              >
                <FolderInput className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" />
                <span>Move</span>
              </button>

              <button
                type="button"
                disabled={selectedIds.length === 0}
                aria-label="Delete selected items"
                onClick={handleDeleteSelected}
                className={`inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full p-0 text-xs font-semibold sm:w-auto sm:px-4 ${
                  selectedIds.length === 0
                    ? "cursor-not-allowed border border-[#dcd2c0] bg-[#ebe4d7] text-[#8f877b]"
                    : TACTILE_ROSE
                }`}
              >
                <Trash2 className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" />
                <span className="hidden sm:inline">Delete</span>
              </button>
            </div>
          </>
        )}

      {!composerOpen &&
        !selectedItem &&
        !activeCollection &&
        !selectionMode &&
        selectedIds.length === 0 &&
        !creatingCollection &&
        !searchOpen && (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none fixed inset-x-0 bottom-0 z-20 h-24 bg-gradient-to-t from-[#f6f2ea] via-[#f6f2ea]/85 to-transparent"
            />
            <nav
              aria-label="Primary actions"
              onMouseLeave={() => {
                setEyeShift(0);
                setHoverSlot(null);
              }}
              className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2"
            >
              {settingsOpen && (
                <div className="steal-pop absolute right-0 bottom-22 z-40 w-64 rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-3 shadow-[0_22px_48px_-18px_rgba(24,20,14,0.35)]">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={soundOn}
                    onClick={() => {
                      const next = !soundOn;
                      setSoundOn(next);
                      updatePreferenceRemote({ soundEnabled: next });
                      if (next) playSound(true, "save");
                    }}
                    className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-2.5 text-left text-sm font-medium text-[#24211d] hover:bg-[#f0e9db]"
                  >
                    <span className="flex items-center gap-2">
                      {soundOn ? (
                        <Volume2 className="h-4 w-4 text-[#181614]" />
                      ) : (
                        <VolumeX className="h-4 w-4 text-[#6a6359]" />
                      )}
                      Micro-sounds
                    </span>
                    <span
                      aria-hidden="true"
                      className={`relative h-6 w-10 rounded-full border transition-colors ${
                        soundOn
                          ? "border-[#181614] bg-[#181614]"
                          : "border-[#d8cebc] bg-[#e5ddd0]"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
                          soundOn ? "translate-x-[17px]" : "translate-x-0.5"
                        }`}
                      />
                    </span>
                  </button>

                  <div className="mt-1 border-t border-[#ece5d7] pt-1">
                    {!confirmClear ? (
                      <button
                        type="button"
                        disabled={items.length === 0}
                        onClick={() => setConfirmClear(true)}
                        className={`flex min-h-[44px] w-full items-center gap-2 rounded-xl px-2.5 text-left text-sm ${
                          items.length === 0
                            ? "cursor-not-allowed text-[#948c7e]"
                            : "text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                        }`}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        Clear items
                      </button>
                    ) : (
                      <div
                        role="alertdialog"
                        aria-label={`Clear ${pluralize(items.length, "item")}?`}
                        aria-describedby="clear-items-confirm-desc"
                        className="mt-1 space-y-2 rounded-xl bg-rose-50 px-3 py-2.5"
                      >
                        <p
                          id="clear-items-confirm-desc"
                          className="text-xs font-medium text-rose-900"
                        >
                          Clear {pluralize(items.length, "item")}?{" "}
                          <span className="text-rose-700">Undoable.</span>
                        </p>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmClear(false)}
                            className="min-h-[34px] rounded-full px-3 text-xs font-medium text-[#5c554a] hover:bg-white"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={handleClearFeed}
                            className="min-h-[34px] rounded-full bg-rose-700 px-3 text-xs font-semibold text-white"
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="relative flex h-[74px] items-center gap-1 rounded-full border border-white/85 bg-[#f0e8da]/95 px-3 shadow-[0_3px_0_0_#d7ccba,0_18px_42px_-14px_rgba(24,20,14,0.3)] backdrop-blur-md">
                <button
                  type="button"
                  onMouseEnter={() => {
                    setEyeShift(-2.6);
                    setHoverSlot("search");
                  }}
                  onClick={() => {
                    closePopovers();
                    setSearchOpen(true);
                    playSound(soundOn, "tick");
                  }}
                  aria-label="Search library"
                  aria-pressed={searchOpen}
                  className="relative flex h-12 w-12 items-center justify-center rounded-full border border-transparent text-[#181614] transition-all duration-100 hover:border-[#ded4c2] hover:border-b-2 hover:border-b-[#c9bda8] hover:bg-[#f7f2e8] hover:shadow-[0_3px_6px_-2px_rgba(24,20,14,0.12)] active:translate-y-[1.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
                >
                  <Search
                    className={`h-[22px] w-[22px] transition-transform ${hoverSlot === "search" ? "scale-110 -rotate-6" : ""}`}
                    strokeWidth={1.9}
                  />
                </button>

                <span
                  aria-hidden="true"
                  className="mx-1 h-7 w-px bg-[#d6ccba]"
                />

                <button
                  type="button"
                  onMouseEnter={() => {
                    setEyeShift(-0.3);
                    setHoverSlot("mascot");
                  }}
                  onClick={() => {
                    closePopovers();
                    closeSearch();
                    setMascotSaved(true);
                    playSound(soundOn, "boop");
                    triggerHaptic(8);
                    schedule(() => setMascotSaved(false), 480);
                  }}
                  aria-label="Steal home"
                  className={`flex h-12 w-12 items-center justify-center rounded-[15px] border-b-[3px] border-black bg-[#141513] shadow-[0_8px_16px_-6px_rgba(20,21,19,0.5)] transition-all duration-100 hover:-translate-y-0.5 active:translate-y-[1.5px] active:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${
                    mascotSaved ? "steal-hop" : ""
                  }`}
                >
                  <StealMascot
                    size={46}
                    mood={mascotMood}
                    blink={mascotBlink}
                    eyeShift={eyeShift}
                  />
                </button>

                <button
                  type="button"
                  onMouseEnter={() => {
                    setEyeShift(1.9);
                    setHoverSlot("plus");
                  }}
                  onClick={() => openComposer(unsortedId)}
                  aria-label="New capture"
                  className="mx-1.5 flex h-[54px] w-[54px] items-center justify-center rounded-full border-b-[3px] border-black bg-[#1b1a17] text-white shadow-[0_10px_24px_-8px_rgba(22,21,19,0.55)] transition-all duration-100 hover:bg-[#2a2824] active:translate-y-[2px] active:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/40 focus-visible:ring-offset-2 focus-visible:ring-offset-[#f0e8da]"
                >
                  <span
                    className={`text-[29px] font-light leading-none transition-transform duration-200 ${hoverSlot === "plus" ? "rotate-90" : ""}`}
                  >
                    +
                  </span>
                </button>

                <span
                  aria-hidden="true"
                  className="mx-1 h-7 w-px bg-[#d6ccba]"
                />

                <button
                  type="button"
                  onMouseEnter={() => {
                    setEyeShift(2.8);
                    setHoverSlot("settings");
                  }}
                  onClick={() => {
                    setAccountOpen(false);
                    setConfirmClear(false);
                    setSettingsOpen((v) => !v);
                    playSound(soundOn, "tick");
                  }}
                  aria-label="Preferences"
                  aria-pressed={settingsOpen}
                  className={`flex h-12 w-12 items-center justify-center rounded-full transition-all duration-100 active:translate-y-[1.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30 ${
                    settingsOpen
                      ? "border border-[#d1c5b0] border-b-2 border-b-[#bcae96] bg-[#e6dcc9] text-[#181614] shadow-[0_3px_6px_-2px_rgba(24,20,14,0.16)]"
                      : "border border-transparent text-[#181614] hover:border-[#ded4c2] hover:border-b-2 hover:border-b-[#c9bda8] hover:bg-[#f7f2e8] hover:shadow-[0_3px_6px_-2px_rgba(24,20,14,0.12)]"
                  }`}
                >
                  <Settings
                    className={`h-[22px] w-[22px] transition-transform duration-300 ${hoverSlot === "settings" || settingsOpen ? "rotate-45" : ""}`}
                    strokeWidth={settingsOpen ? 2.4 : 1.9}
                  />
                </button>
              </div>
            </nav>
          </>
        )}

      {activeCollection && !selectedItem && !composerOpen && (
        <CollectionView
          collection={activeCollection}
          items={itemsByCollection[activeCollection.id] ?? []}
          saveState={saveState}
          customizingCol={customizingCol}
          setCustomizingCol={setCustomizingCol}
          selecting={selectionMode || selectedIds.length > 0}
          onToggleSelectMode={() => {
            if (selectionMode || selectedIds.length > 0) {
              clearSelection();
            } else {
              setSelectionMode(true);
            }
          }}
          onClearSelection={clearSelection}
          mascotBlink={mascotBlink}
          onBack={() => {
            clearSelection();
            setActiveCollectionId(null);
            setCustomizingCol(false);
            setSaveState("idle");
            playSound(soundOn, "tick");
          }}
          onAdd={() => openComposer(activeCollection.id)}
          onDeleteCollection={() => handleDeleteCollection(activeCollection)}
          onUpdateCollection={(patch) =>
            updateCollection(activeCollection.id, patch)
          }
          onScroll={flushSaveOnScroll}
          onTick={() => playSound(soundOn, "tick")}
          renderItemCard={(it) => renderCard(it, "grid")}
        />
      )}

      {selectedItem && !composerOpen && (
        <ItemDetailView
          key={selectedItem.id}
          item={selectedItem}
          collections={collections}
          canRenameAttachments={!isRemoteSynced}
          collectionMap={collectionMap}
          saveState={saveState}
          copied={copiedId === selectedItem.id}
          collectionPickerOpen={collectionPickerOpen}
          setCollectionPickerOpen={setCollectionPickerOpen}
          detailMediaInputRef={detailMediaInputRef}
          detailLoading={detailLoadingId === selectedItem.id}
          detailError={
            detailError?.id === selectedItem.id ? detailError.message : null
          }
          retrying={Boolean(retryingIds[selectedItem.id])}
          retryFeedback={
            retryFeedback && retryFeedback.id === selectedItem.id
              ? {
                  message: retryFeedback.message,
                  error: retryFeedback.error,
                }
              : null
          }
          onReloadDetail={
            isRemoteSynced && isUuid(selectedItem.id)
              ? () => setDetailReloadNonce((n) => n + 1)
              : undefined
          }
          onRetry={
            isRemoteSynced && isUuid(selectedItem.id)
              ? () => void handleRetryItem(selectedItem.id)
              : undefined
          }
          onBack={() => {
            setSelectedId(null);
            setCollectionPickerOpen(false);
            setSaveState("idle");
            playSound(soundOn, "tick");
          }}
          onCopy={() => void copyForAgent(selectedItem)}
          onDelete={() => handleDeleteItem(selectedItem)}
          onUpdateItem={(updater) => updateItem(selectedItem.id, updater)}
          onRemoveAttachment={(att) =>
            removeItemAttachment(selectedItem.id, att)
          }
          onScroll={flushSaveOnScroll}
          onTick={() => playSound(soundOn, "tick")}
        />
      )}

      {composerOpen && (
        <CaptureComposer
          collections={collections}
          collectionMap={collectionMap}
          composerCollectionId={composerCollectionId}
          setComposerCollectionId={setComposerCollectionId}
          composerColPickerOpen={composerColPickerOpen}
          setComposerColPickerOpen={setComposerColPickerOpen}
          composerCreatingCol={composerCreatingCol}
          setComposerCreatingCol={setComposerCreatingCol}
          newColName={newColName}
          setNewColName={setNewColName}
          newColColor={newColColor}
          setNewColColor={setNewColColor}
          newColCustomHex={newColCustomHex}
          setNewColCustomHex={setNewColCustomHex}
          newColIcon={newColIcon}
          setNewColIcon={setNewColIcon}
          onCreateCollection={(e) => handleCreateCollection(e, true)}
          draft={draft}
          setDraft={setDraft}
          detectedUrls={detectedUrls}
          onDismissUrl={(u) =>
            setDismissedUrls((prev) => (prev.includes(u) ? prev : [...prev, u]))
          }
          primaryKind={primaryKind}
          canSave={canSave}
          attachments={attachments}
          onRemoveAttachment={removeComposerAttachment}
          recording={recording}
          recordSeconds={recordSeconds}
          pitchBars={pitchBars}
          micError={micError}
          setMicError={setMicError}
          voiceMemo={voiceMemo}
          onDiscardVoiceMemo={discardVoiceMemo}
          onToggleRecording={toggleRecording}
          onFilesSelected={handleFilesSelected}
          onAudioFileSelected={(f) => {
            pendingAudioBlobRef.current = f;
            const audioUrl = URL.createObjectURL(f);
            setVoiceMemo({
              durationSec: 0,
              audioUrl,
              transcriptStatus: "pending",
            });
            const probe = new Audio(audioUrl);
            probe.preload = "metadata";
            probe.onloadedmetadata = () => {
              const durationSec =
                Number.isFinite(probe.duration) && probe.duration > 0
                  ? Math.max(1, Math.round(probe.duration))
                  : 0;
              if (durationSec > 0) {
                setVoiceMemo((cur) =>
                  cur && cur.audioUrl === audioUrl
                    ? { ...cur, durationSec }
                    : cur,
                );
              }
            };
            setMicError(null);
          }}
          onSave={handleSave}
          onClose={handleCloseComposer}
          onTick={() => playSound(soundOn, "tick")}
          textareaRef={textareaRef}
          imageInputRef={imageInputRef}
          fileInputRef={fileInputRef}
          audioFileInputRef={audioFileInputRef}
          composerNewColInputRef={composerNewColInputRef}
        />
      )}
    </div>
  );
}
