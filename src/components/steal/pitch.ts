export const IDLE_PITCH_BARS = [0.16, 0.16, 0.16, 0.16, 0.16, 0.16, 0.16];

/**
 * Estimates normalized speaking pitch (0..1) from live mic PCM/FFT buffers.
 */
export function samplePitchLevel(
  timeBuf: Float32Array,
  freqBuf: Uint8Array,
  sampleRate: number,
): number {
  let sumSq = 0;
  for (let i = 0; i < timeBuf.length; i += 1) sumSq += timeBuf[i] * timeBuf[i];
  const rms = Math.sqrt(sumSq / timeBuf.length);
  if (rms < 0.012) return 0;

  const minLag = Math.max(2, Math.floor(sampleRate / 1100));
  const maxLag = Math.min(
    Math.floor(timeBuf.length / 2),
    Math.floor(sampleRate / 80),
  );
  const corrs = new Float32Array(maxLag + 1);
  let bestCorr = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let cross = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < timeBuf.length - maxLag; i += 2) {
      const a = timeBuf[i];
      const b = timeBuf[i + lag];
      cross += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    const corr = denom > 0 ? cross / denom : 0;
    corrs[lag] = corr;
    if (corr > bestCorr) bestCorr = corr;
  }

  let bestLag = -1;
  if (bestCorr > 0.35) {
    const threshold = Math.max(0.45, bestCorr * 0.9);
    for (let lag = minLag + 1; lag < maxLag; lag += 1) {
      if (
        corrs[lag] >= threshold &&
        corrs[lag] >= corrs[lag - 1] &&
        corrs[lag] >= corrs[lag + 1]
      ) {
        bestLag = lag;
        break;
      }
    }
  }

  let hz = 0;
  if (bestLag > 0 && bestCorr > 0.35) {
    hz = sampleRate / bestLag;
  } else {
    const binHz = sampleRate / (freqBuf.length * 2);
    const startBin = Math.max(1, Math.floor(100 / binHz));
    const endBin = Math.min(freqBuf.length - 1, Math.ceil(2400 / binHz));
    let weighted = 0;
    let energy = 0;
    for (let i = startBin; i <= endBin; i += 1) {
      const v = freqBuf[i];
      weighted += i * binHz * v;
      energy += v;
    }
    if (energy > 0) hz = (weighted / energy) * 0.45;
  }

  if (hz <= 0) return Math.min(0.24, rms * 2.5);
  const logNorm = Math.log2(Math.max(85, hz) / 85) / Math.log2(900 / 85);
  const clamped = Math.max(0, Math.min(1, logNorm));
  const energyGain = Math.min(1, 0.55 + rms * 5.5);
  return Math.max(0.18, Math.min(1, (0.18 + clamped * 0.82) * energyGain));
}
