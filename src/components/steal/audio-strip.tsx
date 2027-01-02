"use client";

import { AlertCircle, Download, Pause, Play, VolumeX } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { formatTimer } from "@/lib/items";
import type { VoiceMemo } from "@/lib/types";
import { TACTILE_DARK, TACTILE_MINI } from "./tactile";

const WAVE_HEIGHTS = [
  28, 52, 74, 42, 86, 58, 92, 46, 68, 36, 80, 62, 48, 90, 56, 72, 40, 84, 50,
  66, 34, 78, 60, 44, 88, 54, 70, 38, 64, 46, 76, 32,
];

const SPEEDS = [1, 1.5, 2] as const;

function getAudioDownloadName(url: string): string {
  const mimeMatch = /^data:audio\/([a-z0-9.+-]+)/i.exec(url);
  if (mimeMatch) {
    const sub = mimeMatch[1].toLowerCase();
    const ext =
      sub.includes("mpeg") || sub === "mp3"
        ? "mp3"
        : sub.includes("mp4") || sub.includes("m4a")
          ? "m4a"
          : sub.includes("ogg")
            ? "ogg"
            : sub.includes("webm")
              ? "webm"
              : sub.includes("wav")
                ? "wav"
                : null;
    return ext ? `voice-memo.${ext}` : "voice-memo";
  }
  const pathMatch = /\.(mp3|m4a|wav|ogg|webm|aac|flac)(?:$|[?#])/i.exec(url);
  if (pathMatch) return `voice-memo.${pathMatch[1].toLowerCase()}`;
  return "voice-memo";
}

export function AudioStrip({ memo }: { memo: VoiceMemo }) {
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(memo.durationSec || 0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const prevAudioUrlRef = useRef<string | undefined>(memo.audioUrl);

  const hasSource = Boolean(memo.audioUrl);
  const canPlay = hasSource;
  const speed = SPEEDS[speedIdx];
  const effectiveDuration = duration > 0 ? duration : memo.durationSec || 0;
  const progress =
    effectiveDuration > 0
      ? Math.min(1, Math.max(0, currentTime / effectiveDuration))
      : 0;

  const audioUrl = memo.audioUrl;
  const memoDuration = memo.durationSec || 0;
  useEffect(() => {
    setDuration(memoDuration);
    setAudioError(null);
    setPlaying(false);
    setCurrentTime(0);
    if (prevAudioUrlRef.current !== audioUrl) {
      prevAudioUrlRef.current = audioUrl;
      if (audioUrl && audioRef.current) {
        audioRef.current.load();
      }
    }
  }, [audioUrl, memoDuration]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed]);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!memo.audioUrl || !audioRef.current) return;
    setAudioError(null);
    if (playing) {
      audioRef.current.pause();
      setPlaying(false);
      return;
    }
    if (audioRef.current.error) {
      audioRef.current.load();
    }
    audioRef.current.playbackRate = speed;
    audioRef.current.play().then(
      () => setPlaying(true),
      () => {
        setPlaying(false);
        setAudioError("Could not play this audio file.");
      },
    );
  };

  const handleSeek = (ratio: number) => {
    if (!audioRef.current || effectiveDuration <= 0 || !canPlay) return;
    const nextTime = Math.max(
      0,
      Math.min(effectiveDuration, ratio * effectiveDuration),
    );
    audioRef.current.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const cycleSpeed = () => {
    setSpeedIdx((idx) => (idx + 1) % SPEEDS.length);
  };

  const statusText =
    memo.transcriptStatus === "ready"
      ? "Transcript ready"
      : memo.transcriptStatus === "pending"
        ? "Transcribing…"
        : "Transcript unavailable";

  const statusBadgeClass =
    memo.transcriptStatus === "ready"
      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
      : memo.transcriptStatus === "pending"
        ? "bg-[#fbf3d1] text-[#66500e] border-[#e8d58b]"
        : "bg-[#f2ede3] text-[#5c5344] border-[#e0d7c7]";

  return (
    <div className="space-y-2.5">
      <div
        className={`flex items-center gap-3 rounded-[20px] border p-3 transition-colors ${
          canPlay
            ? playing
              ? "border-[#d6b22d] bg-[#fdfaf0]"
              : "border-[#e6dfd1] bg-[#faf7f1]"
            : "border-dashed border-[#d8cebd] bg-[#f4efe6]"
        }`}
      >
        {memo.audioUrl && (
          <audio
            ref={audioRef}
            src={memo.audioUrl}
            preload="metadata"
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onEnded={() => {
              setPlaying(false);
              setCurrentTime(0);
            }}
            onError={() => {
              setPlaying(false);
              setAudioError("Audio stream failed to load or is unsupported.");
            }}
            className="hidden"
          >
            <track kind="captions" />
          </audio>
        )}

        <button
          type="button"
          disabled={!canPlay}
          onClick={toggle}
          aria-label={
            canPlay
              ? playing
                ? "Pause audio"
                : audioError
                  ? "Retry audio playback"
                  : "Play audio"
              : "Audio unavailable"
          }
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${
            canPlay
              ? TACTILE_DARK
              : "cursor-not-allowed border border-[#ddd4c4] bg-[#eae3d5] text-[#6f685d]"
          }`}
        >
          {!canPlay ? (
            <VolumeX className="h-4 w-4" />
          ) : playing ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : (
            <Play className="h-4 w-4 translate-x-[1px] fill-current" />
          )}
        </button>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div
            role="slider"
            tabIndex={canPlay && effectiveDuration > 0 ? 0 : -1}
            aria-label="Audio playback progress"
            aria-valuemin={0}
            aria-valuemax={Math.round(effectiveDuration)}
            aria-valuenow={Math.round(currentTime)}
            aria-disabled={!canPlay || effectiveDuration <= 0}
            onClick={(e) => {
              if (!canPlay || effectiveDuration <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              if (rect.width > 0) {
                handleSeek((e.clientX - rect.left) / rect.width);
              }
            }}
            onKeyDown={(e) => {
              if (!canPlay || effectiveDuration <= 0) return;
              if (e.key === "ArrowRight") {
                e.preventDefault();
                handleSeek((currentTime + 5) / effectiveDuration);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                handleSeek((currentTime - 5) / effectiveDuration);
              }
            }}
            className={`flex h-8 w-full items-center gap-[3px] rounded-lg px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d6b22d] ${
              canPlay && effectiveDuration > 0
                ? "cursor-pointer"
                : "cursor-default"
            }`}
          >
            {WAVE_HEIGHTS.map((h, i) => {
              const barRatio = (i + 1) / WAVE_HEIGHTS.length;
              const filled = barRatio <= progress;
              return (
                <span
                  key={`${i}-${h}`}
                  className={`h-7 flex-1 rounded-full transition-all duration-150 motion-reduce:transition-none ${
                    !canPlay
                      ? "bg-[#d8cfc0]"
                      : filled
                        ? "bg-[#181614]"
                        : playing
                          ? "bg-[#d6b22d]/65"
                          : "bg-[#cfc5b3]"
                  }`}
                  style={{
                    transform: `scaleY(${Math.max(0.2, h / 100)})`,
                  }}
                />
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <div className="flex items-center gap-2 text-[#575045] tabular-nums">
              <span className="font-semibold text-[#181614]">
                {canPlay
                  ? `${formatTimer(currentTime)} / ${formatTimer(effectiveDuration)}`
                  : `${formatTimer(effectiveDuration)} · No audio`}
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${statusBadgeClass}`}
              >
                {statusText}
              </span>
            </div>

            {canPlay && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={cycleSpeed}
                  aria-label={`Playback speed ${speed}x`}
                  className={`inline-flex min-h-[32px] min-w-[44px] items-center justify-center rounded-full px-2 text-[11px] font-bold tabular-nums ${TACTILE_MINI}`}
                >
                  {speed}×
                </button>
                {memo.audioUrl && (
                  <a
                    href={memo.audioUrl}
                    download={getAudioDownloadName(memo.audioUrl)}
                    aria-label="Download audio"
                    title="Download audio"
                    className={`inline-flex h-8 w-8 items-center justify-center rounded-full ${TACTILE_MINI}`}
                  >
                    <Download className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {!memo.audioUrl && (
        <p className="flex items-center gap-1.5 px-1 text-xs font-medium text-[#665c4e]">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#8a6a12]" />
          Audio file unavailable — original recording could not be loaded.
        </p>
      )}

      {audioError && (
        <p
          role="alert"
          className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {audioError}
        </p>
      )}
    </div>
  );
}
