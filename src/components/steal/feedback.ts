export function triggerHaptic(ms = 8) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // Ignore unsupported vibration APIs.
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function playSound(
  enabled: boolean,
  kind:
    | "tick"
    | "open"
    | "save"
    | "micOn"
    | "micOff"
    | "copy"
    | "boop"
    | "undo",
) {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const tone = (
      freq: number,
      endFreq: number,
      start: number,
      dur: number,
      vol = 0.04,
      type: OscillatorType = "sine",
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + start + dur);
      gain.gain.setValueAtTime(vol, now + start);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur + 0.025);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.03);
    };

    if (kind === "tick") tone(420, 460, 0, 0.04, 0.026);
    if (kind === "open") tone(440, 587, 0, 0.08, 0.038);
    if (kind === "save") {
      tone(523, 523, 0, 0.065, 0.038);
      tone(659, 784, 0.06, 0.11, 0.042);
    }
    if (kind === "micOn") tone(460, 690, 0, 0.085, 0.038);
    if (kind === "micOff") tone(640, 410, 0, 0.085, 0.032);
    if (kind === "copy") tone(720, 880, 0, 0.045, 0.028, "triangle");
    if (kind === "boop") tone(310, 560, 0, 0.09, 0.04);
    if (kind === "undo") tone(540, 420, 0, 0.08, 0.032);
  } catch {
    // Ignore blocked audio contexts.
  }
}
