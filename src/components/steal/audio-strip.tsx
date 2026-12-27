"use client";

import { Pause, Play } from "lucide-react";
import type React from "react";
import { useRef, useState } from "react";
import { formatTimer } from "@/lib/items";
import type { VoiceMemo } from "@/lib/types";
import { TACTILE_DARK } from "./tactile";

const WAVE_HEIGHTS = [35, 65, 90, 50, 80, 45, 70, 55, 40, 85, 60, 42, 74, 52];

export function AudioStrip({ memo }: { memo: VoiceMemo }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!memo.audioUrl || !audioRef.current) return;
    if (playing) {
      audioRef.current.pause();
      setPlaying(false);
    } else {
      audioRef.current.play().then(
        () => setPlaying(true),
        () => setPlaying(false),
      );
    }
  };

  return (
    <div className="flex items-center gap-3 rounded-2xl border border-[#e8e1d4] bg-[#faf7f1] px-3 py-2.5">
      {memo.audioUrl && (
        <audio
          ref={audioRef}
          src={memo.audioUrl}
          onEnded={() => setPlaying(false)}
          onError={() => setPlaying(false)}
          className="hidden"
        >
          <track kind="captions" />
        </audio>
      )}
      <button
        type="button"
        disabled={!memo.audioUrl}
        onClick={toggle}
        aria-label={
          memo.audioUrl
            ? playing
              ? "Pause audio"
              : "Play audio"
            : "Audio unavailable"
        }
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
          memo.audioUrl
            ? TACTILE_DARK
            : "cursor-not-allowed border border-[#e2dacb] border-b-2 border-b-[#cec4b1] bg-[#efe9dc] text-[#6f685d]"
        }`}
      >
        {playing ? (
          <Pause className="h-3.5 w-3.5 fill-current" />
        ) : (
          <Play className="h-3.5 w-3.5 translate-x-[1px] fill-current" />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {WAVE_HEIGHTS.map((h, i) => (
            <span
              key={`${i}-${h}`}
              className={`h-4 w-1 rounded-full ${playing ? "bg-[#d6b22d]" : "bg-[#cfc5b3]"}`}
              style={{ transform: `scaleY(${h / 100})` }}
            />
          ))}
        </div>
        <p className="mt-1 text-[11px] text-[#6a6359]">
          {formatTimer(memo.durationSec)} ·{" "}
          {memo.transcriptStatus === "ready"
            ? "Transcript ready"
            : memo.transcriptStatus === "pending"
              ? "Transcript pending"
              : "Transcript unavailable"}
        </p>
      </div>
    </div>
  );
}
