// 85 verified MIT-licensed icons from reicon.dev (reicon@1.2.6 via jsDelivr)
export const REICON_ICONS: string[] = [
  "Sparkles",
  "Bolt",
  "Layers",
  "Mic",
  "Text",
  "Compass",
  "Palette",
  "Inbox",
  "Star",
  "Heart",
  "Bookmark",
  "Flame",
  "Camera",
  "Image",
  "Video",
  "Film",
  "Music",
  "Headphones",
  "Speaker",
  "BookOpen",
  "Notebook",
  "Brush",
  "Pen",
  "Feather",
  "Code",
  "Globe",
  "Map",
  "Rocket",
  "Trophy",
  "Award",
  "Target",
  "Clock",
  "Calendar",
  "Sun",
  "Moon",
  "Cloud",
  "Coffee",
  "Leaf",
  "Lightbulb",
  "Key",
  "Lock",
  "Shield",
  "Tag",
  "Home",
  "Bag",
  "Atom",
  "Cpu",
  "Gamepad",
  "Puzzle",
  "Flag",
  "Pin",
  "Link",
  "Crown",
  "Gift",
  "Eye",
  "Bell",
  "Chat",
  "Users",
  "Archive",
  "Folder",
  "Briefcase",
  "Cart",
  "Flask",
  "Glasses",
  "HeartPulse",
  "Hourglass",
  "Laptop",
  "Magnet",
  "Medal",
  "Paperclip",
  "Phone",
  "Plane",
  "Radio",
  "Scissors",
  "Send",
  "Snowflake",
  "Sparkle",
  "Suitcase",
  "Ticket",
  "Timer",
  "Trash",
  "Umbrella",
  "Wallet",
  "Watch",
  "Wifi",
];

export const LUCIDE_TO_REICON: Record<string, string> = {
  inbox: "Inbox",
  sparkles: "Sparkles",
  zap: "Bolt",
  layers: "Layers",
  mic: "Mic",
  type: "Text",
  compass: "Compass",
  palette: "Palette",
};

const reiconCache = new Map<string, string>();
const reiconInflight = new Map<string, Promise<string | null>>();

export function getCachedReiconSvg(name: string): string | null {
  return reiconCache.get(name) ?? null;
}

export function fetchReiconSvg(name: string): Promise<string | null> {
  const cached = reiconCache.get(name);
  if (cached) return Promise.resolve(cached);
  const existing = reiconInflight.get(name);
  if (existing) return existing;
  if (!REICON_ICONS.includes(name)) return Promise.resolve(null);

  const p = fetch(`https://cdn.jsdelivr.net/npm/reicon@1.2.6/icons/${name}.js`)
    .then((r) => (r.ok ? r.text() : ""))
    .then((txt) => {
      const m = txt.match(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/);
      if (!m) return null;
      const svg = atob(m[1]);
      reiconCache.set(name, svg);
      return svg;
    })
    .catch(() => null)
    .finally(() => {
      reiconInflight.delete(name);
    });
  reiconInflight.set(name, p);
  return p;
}
