"use client";

import {
  Compass,
  Files,
  FileText,
  Image as ImageIcon,
  Inbox,
  Layers,
  Link2,
  Mic,
  Palette,
  Sparkles,
  Type,
  Video,
  Zap,
} from "lucide-react";
import React, { useEffect, useMemo, useState } from "react";
import {
  fetchReiconSvg,
  getCachedReiconSvg,
  LUCIDE_TO_REICON,
  REICON_ICONS,
} from "@/lib/reicon";
import type { FolderIconId, ItemKind } from "@/lib/types";
import { TACTILE_DARK } from "./tactile";

export function FolderGlyph({
  icon,
  className = "h-4 w-4",
  color = "#181614",
}: {
  icon: FolderIconId;
  className?: string;
  color?: string;
}) {
  const resolved = LUCIDE_TO_REICON[icon] ?? icon;
  const isReicon = REICON_ICONS.includes(resolved);
  const [svg, setSvg] = useState<string | null>(() =>
    isReicon ? getCachedReiconSvg(resolved) : null,
  );

  useEffect(() => {
    let alive = true;
    if (!isReicon) {
      setSvg(null);
      return;
    }
    const cached = getCachedReiconSvg(resolved);
    if (cached) {
      setSvg(cached);
      return;
    }
    setSvg(null);
    void fetchReiconSvg(resolved).then((loaded) => {
      if (alive && loaded) setSvg(loaded);
    });
    return () => {
      alive = false;
    };
  }, [resolved, isReicon]);

  if (svg) {
    const tinted = svg.replace(/#e4e4e7/gi, color);
    const src = `data:image/svg+xml;utf8,${encodeURIComponent(tinted)}`;
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        className={`shrink-0 object-contain ${className}`}
      />
    );
  }

  if (icon === "inbox" || resolved === "Inbox") {
    return <Inbox className={className} style={{ color }} />;
  }
  if (icon === "zap" || resolved === "Bolt") {
    return <Zap className={className} style={{ color }} />;
  }
  if (icon === "layers" || resolved === "Layers") {
    return <Layers className={className} style={{ color }} />;
  }
  if (icon === "mic" || resolved === "Mic") {
    return <Mic className={className} style={{ color }} />;
  }
  if (icon === "type" || resolved === "Text") {
    return <Type className={className} style={{ color }} />;
  }
  if (icon === "compass" || resolved === "Compass") {
    return <Compass className={className} style={{ color }} />;
  }
  if (icon === "palette" || resolved === "Palette") {
    return <Palette className={className} style={{ color }} />;
  }
  return <Sparkles className={className} style={{ color }} />;
}

export function KindGlyph({
  kind,
  className = "h-3.5 w-3.5",
}: {
  kind: ItemKind;
  className?: string;
}) {
  if (kind === "link") return <Link2 className={className} />;
  if (kind === "note") return <FileText className={className} />;
  if (kind === "image") return <ImageIcon className={className} />;
  if (kind === "file") return <Files className={className} />;
  if (kind === "video") return <Video className={className} />;
  return <Mic className={className} />;
}

export function CollectionIconPicker({
  value,
  onChange,
  compact = false,
}: {
  value: FolderIconId;
  onChange: (next: FolderIconId) => void;
  compact?: boolean;
}) {
  const [iconQuery, setIconQuery] = useState("");
  const current = LUCIDE_TO_REICON[value] ?? value;
  const visible = useMemo(() => {
    const q = iconQuery.trim().toLowerCase();
    if (!q) return REICON_ICONS;
    return REICON_ICONS.filter((n) => n.toLowerCase().includes(q));
  }, [iconQuery]);

  return (
    <div className="w-full space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[#6a6359]">
          Icons · Reicon ({visible.length})
        </span>
        <input
          type="text"
          value={iconQuery}
          onChange={(e) => setIconQuery(e.target.value)}
          placeholder="Search icons…"
          aria-label="Search collection icons"
          className="h-8 w-36 rounded-full border border-[#e3dbcd] bg-[#faf7f1] px-3 text-[16px] text-[#181614] placeholder:text-[#8a8173] focus:border-[#d6b22d] focus:outline-none sm:text-[11px]"
        />
      </div>
      <div className="relative">
        <div
          className={`grid grid-cols-7 gap-1.5 overflow-y-auto rounded-2xl border border-[#ece5d7] bg-[#faf7f1]/70 p-2 pb-4 sm:grid-cols-9 ${
            compact ? "max-h-[132px]" : "max-h-[164px]"
          }`}
        >
          {visible.length === 0 ? (
            <p className="col-span-full py-4 text-center text-[11px] text-[#7a7367]">
              No icons match
            </p>
          ) : (
            visible.map((iconName) => {
              const active = current === iconName;
              return (
                <button
                  key={iconName}
                  type="button"
                  title={iconName}
                  onClick={() => onChange(iconName)}
                  aria-label={`Icon ${iconName}`}
                  aria-pressed={active}
                  className={`flex h-9 w-full items-center justify-center rounded-xl transition-all duration-100 ${
                    active
                      ? TACTILE_DARK
                      : "border border-transparent bg-white/75 text-[#575045] hover:border-[#e0d6c5] hover:border-b-2 hover:border-b-[#c8bca6] hover:bg-white active:translate-y-[1px]"
                  }`}
                >
                  <FolderGlyph
                    icon={iconName}
                    className="h-[18px] w-[18px]"
                    color={active ? "#ffffff" : "#4a443b"}
                  />
                </button>
              );
            })
          )}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5 rounded-b-2xl bg-gradient-to-t from-[#faf7f1] to-transparent"
        />
      </div>
    </div>
  );
}

export function renderHighlighted(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.split(new RegExp(`(${escaped})`, "gi")).map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={`${i}-${part}`}
        className="rounded-[4px] bg-[#f6e8ae] px-0.5 text-[#181614]"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={`${i}-${part}`}>{part}</React.Fragment>
    ),
  );
}
