export type ItemKind = "link" | "note" | "image" | "file" | "audio" | "video";

export type LensKey =
  | "brief"
  | "masterclass"
  | "receipts"
  | "ai_receipts"
  | "angles"
  | "catch";

export type FolderColorId =
  | "stone"
  | "yellow"
  | "blue"
  | "orange"
  | "lavender"
  | "coral"
  | "mint";

export type FolderIconId = string;

export const WINKFOLD_PACKS = [
  { id: "blots", label: "Blots" },
  { id: "bauhaus", label: "Bauhaus" },
  { id: "blocks", label: "Blocks" },
  { id: "stamps", label: "Stamps" },
  { id: "doodles", label: "Doodles" },
] as const;

export type WinkfoldPack = (typeof WINKFOLD_PACKS)[number]["id"];

export type Collection = {
  id: string;
  name: string;
  colorId: FolderColorId;
  customHex?: string;
  icon: FolderIconId;
  isSystem?: boolean;
  systemKey?: "unsorted";
  sortOrder?: number;
};

export type Attachment = {
  id: string;
  name: string;
  size: number;
  mime: string;
  kind: "image" | "file";
  previewUrl?: string;
  bucket?: string;
  storagePath?: string;
};

export type VoiceMemo = {
  durationSec: number;
  audioUrl?: string;
  transcriptStatus: "pending" | "unavailable" | "ready";
  note?: string;
  assetId?: string;
};

export type LensItem = (
  | { key: "receipts"; kind: "evidence" }
  | { key: Exclude<LensKey, "receipts">; kind: "ai" }
) & {
  label: string;
  dot: string;
  body: string;
  originalBody?: string;
};

export type ReferenceStatus =
  | "pending"
  | "processing"
  | "preview_ready"
  | "completed"
  | "partial"
  | "failed";

export type Transcript = {
  text: string;
  provider?: string;
  model?: string;
};

export type ExtractedContent = {
  extractor: string;
  markdown: string;
  ocrText: string;
  imageDescription: string;
  imageTags: string[];
  extractedAt: string;
};

export type SavedItem = {
  id: string;
  kind: ItemKind;
  collectionId: string;
  title: string;
  note: string;
  why?: string;
  url?: string;
  extraUrls?: string[];
  originalUrl?: string;
  domain?: string;
  createdAt: string;
  createdAtIso?: string;
  status: "ready" | "queued" | "failed";
  rawStatus?: ReferenceStatus;
  lastError?: string | null;
  voiceMemo?: VoiceMemo;
  attachments?: Attachment[];
  extractedContent?: ExtractedContent;
  transcript?: Transcript;
  lenses?: LensItem[];
};

export type UserPreferences = {
  soundEnabled: boolean;
  avatarPack: WinkfoldPack;
};

export type EvidenceTag =
  | "Title"
  | "Link"
  | "Note"
  | "Why"
  | "Quote"
  | "Collection"
  | "Type"
  | "Extracted"
  | "Transcript"
  | "Lens";

export type SearchMatch = {
  item: SavedItem;
  evidence: string[];
  snippet?: string;
};

export type DataMode = "supabase" | "local";

export type BootstrapPayload = {
  mode: DataMode;
  authenticated: boolean;
  userEmail?: string | null;
  collections: Collection[];
  items: SavedItem[];
  preferences: UserPreferences;
};
