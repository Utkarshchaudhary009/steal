"use client";

import { useId } from "react";

export type MascotMood = "idle" | "link" | "listening" | "queued" | "saved";

export function StealMascot({
  mood = "idle",
  blink,
  eyeShift = 0,
  size = 44,
}: {
  mood?: MascotMood;
  blink?: boolean;
  eyeShift?: number;
  size?: number;
}) {
  const uid = useId().replace(/:/g, "");
  const leftEyeClip = `steal-eye-l-${uid}`;
  const cardClip = `steal-card-${uid}`;
  const pupilX =
    mood === "link"
      ? 33
      : mood === "queued"
        ? 30.5 + eyeShift
        : 29.2 + eyeShift * 1.25;
  const eyeScaleY = blink
    ? 0.14
    : mood === "listening"
      ? 1.12
      : mood === "saved"
        ? 0.72
        : 1;
  const ribbonTransform =
    mood === "saved"
      ? "translateY(4px) rotate(-6.5deg)"
      : mood === "link"
        ? "translateY(2.5px) rotate(-2deg)"
        : "translateY(0px) rotate(-4.5deg)";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      className="block shrink-0"
    >
      <defs>
        <clipPath id={cardClip}>
          <rect width="100" height="100" rx="22" />
        </clipPath>
        <clipPath id={leftEyeClip}>
          <ellipse cx="29" cy="48.2" rx="18.6" ry="16" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${cardClip})`}>
        <rect width="100" height="100" fill="#141513" />
        <g
          className="steal-svg-part"
          style={{
            transformOrigin: "50px 51px",
            transform: `scaleY(${eyeScaleY})`,
            transition: "transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1)",
          }}
        >
          <ellipse cx="29" cy="48.2" rx="18.6" ry="16" fill="#F1EDE0" />
          <ellipse cx="69.2" cy="48.2" rx="18.6" ry="16" fill="#F1EDE0" />
          <g clipPath={`url(#${leftEyeClip})`}>
            <circle
              className="steal-svg-part"
              cx={pupilX}
              cy="44.8"
              r={mood === "listening" ? 8.4 : 7.8}
              fill="#141513"
              style={{
                transition: "cx 200ms cubic-bezier(0.34, 1.56, 0.64, 1)",
              }}
            />
          </g>
        </g>
        <path
          d="M-2 -2 H102 V38 Q86 43.2 70 43.5 L50 42.5 Q29 44.8 11 38 Z"
          fill="#141513"
        />
        <g
          className="steal-svg-part"
          style={{
            transformOrigin: "50px 0px",
            transform: ribbonTransform,
            transition: "transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1)",
          }}
        >
          <path
            d="M32 -12 H68 V49.5 C68 55.6 62.2 58 58 54.6 L50 48.2 L42 54.6 C37.8 58 32 55.6 32 49.5 Z"
            fill="#D6B22D"
          />
        </g>
      </g>
    </svg>
  );
}
