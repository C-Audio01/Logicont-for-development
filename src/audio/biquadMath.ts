import type { EqBand } from '../types/dsp';

export const MIN_FREQ_HZ = 20;
export const MAX_FREQ_HZ = 20000;
export const MIN_GAIN_DB = -20;
export const MAX_GAIN_DB = 20;
export const MIN_PREGAIN_DB = -24;
export const MAX_PREGAIN_DB = 12;
export const MIN_Q = 0.2;
export const MAX_Q = 15;

const LOG_MIN = Math.log10(MIN_FREQ_HZ);
const LOG_MAX = Math.log10(MAX_FREQ_HZ);
const LOG_SPAN = LOG_MAX - LOG_MIN;

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function freqToNorm(freqHz: number): number {
  const f = clamp(freqHz, MIN_FREQ_HZ, MAX_FREQ_HZ);
  return (Math.log10(f) - LOG_MIN) / LOG_SPAN;
}

export function normToFreq(norm: number): number {
  const n = clamp(norm, 0, 1);
  return Math.pow(10, LOG_MIN + n * LOG_SPAN);
}

export function freqToX(freqHz: number, x0: number, width: number): number {
  return x0 + freqToNorm(freqHz) * width;
}

export function xToFreq(x: number, x0: number, width: number): number {
  if (width <= 0) return MIN_FREQ_HZ;
  return normToFreq((x - x0) / width);
}

export function dbToY(db: number, y0: number, height: number, minDb = -12, maxDb = 12): number {
  const norm = (maxDb - clamp(db, minDb, maxDb)) / (maxDb - minDb);
  return y0 + norm * height;
}

export function yToDb(y: number, y0: number, height: number, minDb = -12, maxDb = 12): number {
  if (height <= 0) return 0;
  const norm = clamp((y - y0) / height, 0, 1);
  return maxDb - norm * (maxDb - minDb);
}

/**
 * Robert Bristow-Johnson Audio EQ Cookbook Peaking EQ biquad magnitude response in dB.
 */
export function biquadPeakingMagnitudeDb(
  freqHz: number,
  band: EqBand,
  sampleRateHz: number
): number {
  if (Math.abs(band.gainDb) < 0.001) return 0;
  const nyquist = sampleRateHz * 0.495;
  const fc = clamp(band.freqHz, MIN_FREQ_HZ, nyquist);
  const f = clamp(freqHz, MIN_FREQ_HZ, nyquist);
  const Q = clamp(band.q, MIN_Q, MAX_Q);

  const A = Math.pow(10, band.gainDb / 40);
  const w0 = (2 * Math.PI * fc) / sampleRateHz;
  const alpha = Math.sin(w0) / (2 * Q);
  const cosW0 = Math.cos(w0);

  const b0 = 1 + alpha * A;
  const b1 = -2 * cosW0;
  const b2 = 1 - alpha * A;
  const a0 = 1 + alpha / A;
  const a1 = -2 * cosW0;
  const a2 = 1 - alpha / A;

  const w = (2 * Math.PI * f) / sampleRateHz;
  const cosW = Math.cos(w);
  const cos2W = Math.cos(2 * w);

  // |H(e^jw)|^2 using half-angle trigonometric identity
  const num =
    b0 * b0 +
    b1 * b1 +
    b2 * b2 +
    2 * (b0 * b1 + b1 * b2) * cosW +
    2 * (b0 * b2) * cos2W;
  const den =
    a0 * a0 +
    a1 * a1 +
    a2 * a2 +
    2 * (a0 * a1 + a1 * a2) * cosW +
    2 * (a0 * a2) * cos2W;

  if (den <= 1e-12 || num <= 1e-12) return 0;
  return 10 * Math.log10(num / den);
}

export function computeTotalResponseDb(
  freqHz: number,
  preGainDb: number,
  bands: EqBand[],
  sampleRateHz: number
): number {
  let total = preGainDb;
  for (let i = 0; i < bands.length; i++) {
    total += biquadPeakingMagnitudeDb(freqHz, bands[i], sampleRateHz);
  }
  return total;
}

export function generateLogFrequencies(count = 140): number[] {
  const freqs: number[] = [];
  for (let i = 0; i < count; i++) {
    freqs.push(normToFreq(i / (count - 1)));
  }
  return freqs;
}

export function formatFreq(freqHz: number): string {
  if (freqHz >= 1000) {
    const khz = freqHz / 1000;
    return khz >= 10 ? `${khz.toFixed(1)} kHz` : `${khz.toFixed(2)} kHz`;
  }
  return `${Math.round(freqHz)} Hz`;
}

export function formatFreqCompact(freqHz: number): string {
  if (freqHz >= 1000) {
    const khz = freqHz / 1000;
    return khz >= 10 ? `${khz.toFixed(1)}k` : `${khz.toFixed(2)}k`;
  }
  return `${Math.round(freqHz)}`;
}

export function formatDb(db: number, withUnit = true): string {
  const fixed = db.toFixed(1);
  const signed = db > 0.04 ? `+${fixed}` : fixed === '-0.0' ? '0.0' : fixed;
  return withUnit ? `${signed} dB` : signed;
}
