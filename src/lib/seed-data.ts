import type { Collection, SavedItem } from "./types.ts";

function makeMiniThumb(
  bg: string,
  accent: string,
  shape: "pill" | "grid" | "cards" | "ring" | "type" | "bars",
): string {
  const art =
    shape === "pill"
      ? `<rect x="16" y="18" width="64" height="14" rx="7" fill="${accent}"/><rect x="12" y="42" width="72" height="22" rx="6" fill="#fff" fill-opacity="0.9"/>`
      : shape === "grid"
        ? `<rect x="10" y="10" width="36" height="26" rx="5" fill="${accent}"/><rect x="52" y="10" width="34" height="18" rx="5" fill="#fff" fill-opacity="0.88"/><rect x="10" y="42" width="36" height="22" rx="5" fill="#fff" fill-opacity="0.74"/><rect x="52" y="34" width="34" height="30" rx="5" fill="${accent}" fill-opacity="0.58"/>`
        : shape === "cards"
          ? `<rect x="14" y="15" width="68" height="16" rx="5" fill="#fff" fill-opacity="0.92"/><rect x="14" y="37" width="46" height="10" rx="5" fill="${accent}"/><rect x="14" y="53" width="60" height="8" rx="4" fill="#fff" fill-opacity="0.68"/>`
          : shape === "type"
            ? `<text x="14" y="44" font-family="Georgia,serif" font-size="34" font-weight="700" fill="${accent}">Aa</text><rect x="14" y="53" width="54" height="6" rx="3" fill="${accent}" fill-opacity="0.28"/>`
            : shape === "bars"
              ? `<rect x="14" y="32" width="8" height="14" rx="4" fill="${accent}" fill-opacity="0.4"/><rect x="28" y="20" width="8" height="34" rx="4" fill="${accent}"/><rect x="42" y="26" width="8" height="22" rx="4" fill="${accent}" fill-opacity="0.75"/><rect x="56" y="16" width="8" height="42" rx="4" fill="#fff" fill-opacity="0.9"/><rect x="70" y="28" width="8" height="18" rx="4" fill="${accent}" fill-opacity="0.55"/>`
              : `<circle cx="48" cy="36" r="19" fill="none" stroke="${accent}" stroke-width="6"/><circle cx="48" cy="36" r="7" fill="#fff"/>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 72"><rect width="96" height="72" rx="10" fill="${bg}"/>${art}</svg>`,
  )}`;
}

export const SEED_COLLECTIONS: Collection[] = [
  {
    id: "unsorted",
    name: "Unsorted",
    colorId: "stone",
    icon: "inbox",
    isSystem: true,
    systemKey: "unsorted",
  },
  { id: "hero-nav", name: "Hero & Nav", colorId: "yellow", icon: "sparkles" },
  { id: "motion", name: "Motion", colorId: "blue", icon: "zap" },
  { id: "patterns", name: "UI Patterns", colorId: "orange", icon: "layers" },
  { id: "voice", name: "Voice Notes", colorId: "lavender", icon: "mic" },
  { id: "typography", name: "Typography", colorId: "mint", icon: "type" },
];

export const SEED_ITEMS: SavedItem[] = [
  {
    id: "ref-dia-01",
    kind: "link",
    collectionId: "hero-nav",
    title: "Dia Browser sunlit hero",
    note: "Floating white pill nav, oversized wordmark peeking behind a rounded pastel window, single black CTA.",
    why: "Floating pill chrome and calm sunlit palette.",
    url: "https://www.diabrowser.com",
    originalUrl: "https://www.diabrowser.com",
    domain: "diabrowser.com",
    createdAt: "2m ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-1",
        name: "dia-hero.svg",
        size: 42800,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#f6d55c", "#181614", "pill"),
      },
      {
        id: "demo-img-2",
        name: "dia-sidebar.svg",
        size: 31200,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#ebe5d8", "#d6b22d", "cards"),
      },
    ],
    lenses: [
      {
        key: "receipts",
        label: "Receipts",
        dot: "bg-emerald-500",
        kind: "evidence",
        body: "“More than a browser. A better workday.” Single pill CTA sitting on a curved cream horizon.",
        originalBody:
          "“More than a browser. A better workday.” Single pill CTA sitting on a curved cream horizon.",
      },
      {
        key: "brief",
        label: "The Brief",
        dot: "bg-sky-500",
        kind: "ai",
        body: "Homepage for The Browser Company's Dia browser, positioning calm speed with warm daylight photography.",
        originalBody:
          "Homepage for The Browser Company's Dia browser, positioning calm speed with warm daylight photography.",
      },
      {
        key: "masterclass",
        label: "Steal Masterclass",
        dot: "bg-amber-500",
        kind: "ai",
        body: "One floating pill replaces a full header bar. Depth comes from letting the wordmark peek behind the window.",
        originalBody:
          "One floating pill replaces a full header bar. Depth comes from letting the wordmark peek behind the window.",
      },
      {
        key: "angles",
        label: "Angles",
        dot: "bg-violet-500",
        kind: "ai",
        body: "Frame Steal's live capture bar over a subtle warm canvas instead of showing a feature matrix.",
        originalBody:
          "Frame Steal's live capture bar over a subtle warm canvas instead of showing a feature matrix.",
      },
      {
        key: "catch",
        label: "The Catch",
        dot: "bg-rose-500",
        kind: "ai",
        body: "Heavy yellow works once on a marketing hero; keep the inside of the app quiet parchment.",
        originalBody:
          "Heavy yellow works once on a marketing hero; keep the inside of the app quiet parchment.",
      },
    ],
  },
  {
    id: "ref-cal-02",
    kind: "note",
    collectionId: "patterns",
    title: "Cal AI photo callout pills",
    note: "Pin floating white label pills directly onto captured photos instead of walls of descriptive text.",
    why: "Visual scan speed on mobile",
    createdAt: "18m ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-3",
        name: "cal-ai-board.svg",
        size: 54100,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#e6eadf", "#2f4f3e", "ring"),
      },
      {
        id: "demo-img-4",
        name: "cal-ai-grid.svg",
        size: 48600,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#f3efe6", "#d6b22d", "grid"),
      },
      {
        id: "demo-img-5",
        name: "cal-ai-pills.svg",
        size: 29400,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#e8e2d5", "#181614", "cards"),
      },
    ],
  },
  {
    id: "ref-voice-03",
    kind: "audio",
    collectionId: "voice",
    title: "Capture flow & mascot wink",
    note: "Thought recorded after testing the floating bottom bar on mobile.",
    createdAt: "1h ago",
    status: "ready",
    voiceMemo: {
      durationSec: 24,
      transcriptStatus: "pending",
      note: "Keep the dock quiet until hover.",
    },
    attachments: [
      {
        id: "demo-img-voice",
        name: "waveform-note.svg",
        size: 18400,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#e9def8", "#5e3d8c", "bars"),
      },
    ],
  },
  {
    id: "ref-folder-04",
    kind: "image",
    collectionId: "unsorted",
    title: "Peeking folder grid reference",
    note: "Two-column rounded folders with tilted thumbnails peeking over the lip on subtle graph paper.",
    why: "Instant visual memory per collection",
    createdAt: "2h ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-unsorted-1",
        name: "folder-grid.svg",
        size: 44100,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#ffe082", "#181614", "cards"),
      },
      {
        id: "demo-img-unsorted-2",
        name: "curled-corner.svg",
        size: 26300,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#cde4ff", "#1d5fa8", "grid"),
      },
    ],
  },
  {
    id: "ref-60fps-05",
    kind: "link",
    collectionId: "motion",
    title: "60fps.design iOS motion archive",
    note: "2,219 UI animations from 509 shipped iOS apps including Duolingo, Opal, and Gentler Streak.",
    url: "https://60fps.design/apps",
    originalUrl: "https://60fps.design/apps",
    domain: "60fps.design",
    createdAt: "Yesterday",
    status: "ready",
    attachments: [
      {
        id: "demo-img-6",
        name: "60fps-gallery.svg",
        size: 38900,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#d7e8fb", "#1d5fa8", "grid"),
      },
    ],
    lenses: [
      {
        key: "brief",
        label: "The Brief",
        dot: "bg-sky-500",
        kind: "ai",
        body: "Filterable archive of shipped iOS UI animations sorted by gesture, pattern, effect, and element.",
        originalBody:
          "Filterable archive of shipped iOS UI animations sorted by gesture, pattern, effect, and element.",
      },
    ],
  },
  {
    id: "ref-type-06",
    kind: "link",
    collectionId: "typography",
    title: "Instrument Serif + Inter pairing",
    note: "Tight editorial serif display headlines paired with quiet sans metadata.",
    url: "https://fonts.google.com/specimen/Instrument+Serif",
    originalUrl: "https://fonts.google.com/specimen/Instrument+Serif",
    domain: "fonts.google.com",
    createdAt: "2d ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-type-1",
        name: "instrument-spec.svg",
        size: 21500,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#dff5e9", "#146e43", "type"),
      },
      {
        id: "demo-img-type-2",
        name: "scale-study.svg",
        size: 19200,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#f4f1ea", "#181614", "cards"),
      },
    ],
  },
  {
    id: "ref-craft-07",
    kind: "link",
    collectionId: "hero-nav",
    title: "Craft sunlit notebook shelf",
    note: "Warm paper canvas with rounded document tiles that feel physical without heavy shadows.",
    url: "https://www.craft.do",
    originalUrl: "https://www.craft.do",
    domain: "craft.do",
    createdAt: "3d ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-craft",
        name: "craft-shelf.svg",
        size: 31800,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#f9e49c", "#3d3110", "grid"),
      },
    ],
  },
  {
    id: "ref-spring-08",
    kind: "note",
    collectionId: "motion",
    title: "Tactile bottom-lip button physics",
    note: "A 2-3px darker bottom border collapses on press so primary taps feel like keycaps.",
    why: "Instant click confidence",
    createdAt: "4d ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-spring",
        name: "keycap-press.svg",
        size: 24900,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#e2eeff", "#2563eb", "pill"),
      },
    ],
  },
  {
    id: "ref-notion-09",
    kind: "note",
    collectionId: "patterns",
    title: "Borderless inline editing",
    note: "Text itself is the input, auto-growing silently and saving on keystroke or scroll.",
    why: "Zero-friction editing",
    createdAt: "5d ago",
    status: "ready",
    attachments: [
      {
        id: "demo-img-notion",
        name: "inline-edit.svg",
        size: 22100,
        mime: "image/svg+xml",
        kind: "image",
        previewUrl: makeMiniThumb("#ffe6be", "#9e5700", "cards"),
      },
    ],
  },
  {
    id: "ref-unsorted-10",
    kind: "note",
    collectionId: "unsorted",
    title: "Paper color temperature test",
    note: "Compare #f5f3ef vs #f6f2ea outdoors on OLED phones.",
    createdAt: "6d ago",
    status: "ready",
  },
];
