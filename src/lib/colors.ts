import type { Collection, FolderColorId } from "./types.ts";

export const FOLDER_COLORS: Record<
  FolderColorId,
  {
    label: string;
    front: string;
    back: string;
    badgeInk: string;
    dot: string;
  }
> = {
  stone: {
    label: "Stone",
    front: "#e6dfd3",
    back: "#cfc6b7",
    badgeInk: "#4f483e",
    dot: "#c7bcab",
  },
  yellow: {
    label: "Sun",
    front: "#ffd428",
    back: "#e0b30f",
    badgeInk: "#9c7800",
    dot: "#f5c400",
  },
  blue: {
    label: "Sky",
    front: "#6bb2fc",
    back: "#3f8de0",
    badgeInk: "#1d5fa8",
    dot: "#4b9cf5",
  },
  orange: {
    label: "Citrus",
    front: "#ffa622",
    back: "#df8409",
    badgeInk: "#9e5700",
    dot: "#f5930a",
  },
  lavender: {
    label: "Iris",
    front: "#ccb2ed",
    back: "#ab8bd6",
    badgeInk: "#5e3d8c",
    dot: "#b895e4",
  },
  coral: {
    label: "Coral",
    front: "#ff7a75",
    back: "#de544f",
    badgeInk: "#a12c27",
    dot: "#f5605a",
  },
  mint: {
    label: "Mint",
    front: "#48d292",
    back: "#2cb173",
    badgeInk: "#146e43",
    dot: "#2ec27e",
  },
};

export const PICKABLE_COLORS: FolderColorId[] = [
  "yellow",
  "blue",
  "orange",
  "lavender",
  "coral",
  "mint",
];

export function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = ln - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const num = Number.parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const [rRaw, gRaw, bRaw] = hexToRgb(hex);
  const r = rRaw / 255;
  const g = gRaw / 255;
  const b = bRaw / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  return { h, s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function darkenHex(hex: string, factor = 0.2): string {
  const [r, g, b] = hexToRgb(hex);
  const m = 1 - factor;
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * m)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const n = c / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const DARK_INK = "#181614";
const LIGHT_INK = "#ffffff";
const DARK_INK_RGB: [number, number, number] = [24, 22, 20];
const LIGHT_INK_RGB: [number, number, number] = [255, 255, 255];

export function contrastRatio(a: string, b: string): number {
  const la = hexLuminance(a);
  const lb = hexLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function compositeInkOnHex(
  ink: [number, number, number],
  alpha: number,
  bgHex: string,
): string {
  const [bgR, bgG, bgB] = hexToRgb(bgHex);
  const toHex = (v: number) => Math.round(v).toString(16).padStart(2, "0");
  return `#${toHex(ink[0] * alpha + bgR * (1 - alpha))}${toHex(
    ink[1] * alpha + bgG * (1 - alpha),
  )}${toHex(ink[2] * alpha + bgB * (1 - alpha))}`;
}

export function resolveCollectionColor(
  col?: Pick<Collection, "colorId" | "customHex"> | null,
): {
  front: string;
  back: string;
  textInk: string;
  subInk: string;
  badgeInk: string;
  dot: string;
} {
  if (col?.customHex && /^#[0-9a-f]{6}$/i.test(col.customHex)) {
    const front = col.customHex.toLowerCase();
    const lum = hexLuminance(front);
    const useLightInk =
      contrastRatio(front, LIGHT_INK) > contrastRatio(front, DARK_INK);
    const inkRgb = useLightInk ? LIGHT_INK_RGB : DARK_INK_RGB;
    let subInk = useLightInk ? LIGHT_INK : DARK_INK;
    for (const alpha of [0.92, 0.96]) {
      const blended = compositeInkOnHex(inkRgb, alpha, front);
      if (contrastRatio(blended, front) >= 4.5) {
        subInk = useLightInk
          ? `rgba(255,255,255,${alpha})`
          : `rgba(24,22,20,${alpha})`;
        break;
      }
    }
    return {
      front,
      back: darkenHex(front, 0.2),
      textInk: useLightInk ? LIGHT_INK : DARK_INK,
      subInk,
      badgeInk: lum > 0.22 ? darkenHex(front, 0.42) : front,
      dot: front,
    };
  }
  const preset = FOLDER_COLORS[col?.colorId ?? "stone"];
  return {
    front: preset.front,
    back: preset.back,
    textInk: "#181614",
    subInk: "rgba(24,22,20,0.66)",
    badgeInk: preset.badgeInk,
    dot: preset.dot,
  };
}

export function xyToSpectrumHex(x: number, y: number): string {
  const cx = Math.max(0, Math.min(1, x));
  const cy = Math.max(0, Math.min(1, y));
  // Clamp to 359 so dragging to the far right edge never wraps back to hue 0.
  const h = Math.min(359, Math.round(cx * 360));
  const s = 86;
  const l = Math.round(86 - cy * 56);
  return hslToHex(h, s, l);
}

export function hexToSpectrumXY(hex: string): { x: number; y: number } {
  const { h, l } = hexToHsl(hex);
  return {
    x: Math.max(0, Math.min(1, h / 360)),
    y: Math.max(0, Math.min(1, (86 - l) / 56)),
  };
}
