// Pure signal-processing helpers used by the AI highlight detector. No DOM access — unit tested in Node.
import type { Highlight } from '../types';
import { clamp, normalize, percentile, smooth, uid } from '../lib/util';
import { killLabel } from '../lib/presets';

export interface Peak {
  index: number;
  value: number;
}

/** Local maxima above `threshold`, at least `minGap` samples apart (keeps the stronger peak). */
export function detectPeaks(arr: number[], threshold: number, minGap: number): Peak[] {
  const cands: Peak[] = [];
  for (let i = 1; i < arr.length - 1; i++) {
    if (arr[i] >= threshold && arr[i] >= arr[i - 1] && arr[i] > arr[i + 1]) cands.push({ index: i, value: arr[i] });
  }
  if (arr.length === 1 && arr[0] >= threshold) cands.push({ index: 0, value: arr[0] });
  // non-maximum suppression
  cands.sort((a, b) => b.value - a.value);
  const kept: Peak[] = [];
  for (const c of cands) if (kept.every((k) => Math.abs(k.index - c.index) >= minGap)) kept.push(c);
  return kept.sort((a, b) => a.index - b.index);
}

/** Resample a series from one rate to another, taking the max within each output bin (keeps spikes). */
export function resampleMax(src: number[], srcRate: number, dstRate: number, dstLen: number): number[] {
  const out = new Array(dstLen).fill(0);
  if (!src.length) return out;
  for (let i = 0; i < src.length; i++) {
    const j = Math.floor((i / srcRate) * dstRate);
    if (j >= 0 && j < dstLen && src[i] > out[j]) out[j] = src[i];
  }
  // fill holes when upsampling
  let last = 0;
  for (let j = 0; j < dstLen; j++) {
    const i = Math.min(src.length - 1, Math.floor((j / dstRate) * srcRate));
    if (out[j] === 0) out[j] = src[i] ?? last;
    last = out[j];
  }
  return out;
}

/**
 * Turns the raw ROI activity series into a "something just popped up" signal:
 * positive deviation from a trailing baseline (median of the previous few seconds).
 */
export function onsetFromLevel(level: number[], rate: number, baselineSec = 0.8): number[] {
  // Baseline = minimum over a short trailing window. A banner that fades and then re-pops
  // (back-to-back kills) dips just before the second kill, so the new pop still stands out.
  const win = Math.max(1, Math.round(baselineSec * rate));
  const out = new Array(level.length).fill(0);
  for (let i = 0; i < level.length; i++) {
    let base = i > 0 ? Infinity : level[0];
    for (let j = Math.max(0, i - win); j < i; j++) base = Math.min(base, level[j]);
    out[i] = Math.max(0, level[i] - base);
  }
  return out;
}

export interface FuseInput {
  rate: number;
  loudness: number[];
  onset: number[];
  motion: number[];
  killSignal: number[];
}

export function fuseAction(f: FuseInput): number[] {
  const n = Math.max(f.loudness.length, f.onset.length, f.motion.length, f.killSignal.length);
  const raw = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    raw[i] = 0.32 * (f.onset[i] ?? 0) + 0.18 * (f.loudness[i] ?? 0) + 0.2 * (f.motion[i] ?? 0) + 0.3 * (f.killSignal[i] ?? 0);
  }
  return normalize(smooth(raw, Math.round(f.rate * 0.6)), 0.02, 0.995);
}

/**
 * Kill events = strong peaks in the kill-banner/killfeed signal, boosted when a gunshot-like
 * transient (audio onset) happens within ±1.2 s. `sensitivity` 0..1 (higher = more detections).
 */
export function findKillEvents(killSignal: number[], onset: number[], rate: number, sensitivity = 0.5): number[] {
  if (!killSignal.length) return [];
  const sm = smooth(killSignal, 1);
  const mean = sm.reduce((a, b) => a + b, 0) / sm.length;
  const std = Math.sqrt(sm.reduce((a, b) => a + (b - mean) ** 2, 0) / sm.length);
  const k = 3.2 - sensitivity * 2.2; // 3.2σ (strict) .. 1.0σ (loose)
  const threshold = Math.max(0.18, mean + k * std);
  // Rising-edge detector: fire when the signal climbs well above its minimum since the last event.
  // (Kill banners hold steady for ~1 s, so peak-picking would land late on the end of the plateau,
  // and a fading banner followed by a new one must still count as a second kill.)
  const minGap = Math.round(rate * 0.7);
  const peaks: Peak[] = [];
  let floor = sm[0];
  let last = -Infinity;
  for (let i = 0; i < sm.length; i++) {
    floor = Math.min(floor, sm[i]);
    if (sm[i] >= threshold && sm[i] - floor >= threshold * 0.6 && i - last >= minGap) {
      let peak = sm[i];
      for (let j = i; j < Math.min(sm.length, i + minGap); j++) peak = Math.max(peak, sm[j]);
      peaks.push({ index: i, value: peak });
      last = i;
      floor = peak;
    }
  }
  const reach = Math.round(rate * 1.2);
  const out: number[] = [];
  for (const p of peaks) {
    let nearOnset = 0;
    for (let j = Math.max(0, p.index - reach); j <= Math.min(onset.length - 1, p.index + reach); j++) nearOnset = Math.max(nearOnset, onset[j]);
    const conf = p.value * (0.55 + 0.45 * nearOnset);
    if (conf >= threshold * (0.75 - sensitivity * 0.25)) out.push(p.index / rate);
  }
  return out;
}

export interface HighlightOptions {
  preRoll: number;
  postRoll: number;
  mergeGap: number; // kills closer than this belong to the same play
  maxHighlights: number;
  includeNonKill: boolean;
}

export const DEFAULT_HL: HighlightOptions = { preRoll: 4, postRoll: 2.5, mergeGap: 7, maxHighlights: 40, includeNonKill: true };

export function buildHighlights(kills: number[], action: number[], rate: number, duration: number, o: HighlightOptions = DEFAULT_HL): Highlight[] {
  const hls: Highlight[] = [];
  const avg = (a: number, b: number) => {
    const i0 = Math.max(0, Math.floor(a * rate));
    const i1 = Math.min(action.length, Math.ceil(b * rate));
    if (i1 <= i0) return 0;
    let s = 0;
    for (let i = i0; i < i1; i++) s += action[i];
    return s / (i1 - i0);
  };
  // 1) cluster kills into plays
  const sorted = [...kills].sort((a, b) => a - b);
  let group: number[] = [];
  const flush = () => {
    if (!group.length) return;
    const start = Math.max(0, group[0] - o.preRoll);
    const end = Math.min(duration, group[group.length - 1] + o.postRoll);
    const n = group.length;
    const score = clamp(0.35 + 0.13 * n + 0.3 * avg(start, end), 0, 1);
    hls.push({ id: uid('hl_'), start, end, kills: n, label: killLabel(n), score, peak: group[group.length - 1] });
    group = [];
  };
  for (const k of sorted) {
    if (group.length && k - group[group.length - 1] > o.mergeGap) flush();
    group.push(k);
  }
  flush();

  // 2) high-action moments without detected kills (clutch moments, ability combos, hype comms)
  if (o.includeNonKill && action.length) {
    const sm = smooth(action, Math.round(rate));
    const thr = Math.max(0.55, percentile(sm, 0.93));
    for (const p of detectPeaks(sm, thr, Math.round(rate * 12))) {
      const t = p.index / rate;
      if (hls.some((h) => t >= h.start - 2 && t <= h.end + 2)) continue;
      const start = Math.max(0, t - o.preRoll);
      const end = Math.min(duration, t + o.postRoll + 1);
      hls.push({ id: uid('hl_'), start, end, kills: 0, label: 'Big play', score: clamp(p.value * 0.6, 0, 1), peak: t });
    }
  }

  // 3) merge overlaps, keep top N, chronological order
  hls.sort((a, b) => a.start - b.start);
  const merged: Highlight[] = [];
  for (const h of hls) {
    const last = merged[merged.length - 1];
    if (last && h.start <= last.end) {
      last.end = Math.max(last.end, h.end);
      last.kills += h.kills;
      last.label = killLabel(last.kills);
      last.score = Math.max(last.score, h.score);
      last.peak = h.kills > 0 ? h.peak : last.peak;
    } else merged.push({ ...h });
  }
  return merged
    .sort((a, b) => b.score - a.score)
    .slice(0, o.maxHighlights)
    .sort((a, b) => a.start - b.start);
}

/** Segments worth keeping for a "remove dead time" cut of a full match. */
export function keepSegments(action: number[], rate: number, duration: number, threshold = 0.25, pad = 1.5, minGap = 4): { start: number; end: number }[] {
  const sm = smooth(action, Math.round(rate * 1.5));
  const segs: { start: number; end: number }[] = [];
  let open = -1;
  for (let i = 0; i <= sm.length; i++) {
    const on = i < sm.length && sm[i] >= threshold;
    if (on && open < 0) open = i;
    if (!on && open >= 0) {
      segs.push({ start: Math.max(0, open / rate - pad), end: Math.min(duration, i / rate + pad) });
      open = -1;
    }
  }
  // merge segments separated by short gaps
  const merged: { start: number; end: number }[] = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    if (last && s.start - last.end < minGap) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  return merged.filter((s) => s.end - s.start >= 1);
}

/** Tempo + beat grid from an onset envelope (autocorrelation, 70–180 BPM). */
export function estimateBeats(onset: number[], rate: number, duration: number): { bpm: number; beats: number[] } {
  if (onset.length < rate * 4) return { bpm: 0, beats: [] };
  const local = smooth(onset, Math.round(rate));
  const env = onset.map((v, i) => Math.max(0, v - local[i]));
  const minLag = Math.round((60 / 180) * rate);
  const maxLag = Math.round((60 / 70) * rate);
  let bestLag = minLag;
  let best = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < env.length; i++) s += env[i] * env[i + lag];
    // mild preference for ~120 BPM to avoid half/double tempo errors
    const bpm = (60 * rate) / lag;
    s *= 1 - 0.15 * Math.abs(Math.log2(bpm / 120));
    if (s > best) {
      best = s;
      bestLag = lag;
    }
  }
  const period = bestLag / rate;
  // phase: offset with max summed onset
  let bestPhase = 0;
  let bestSum = -Infinity;
  for (let ph = 0; ph < bestLag; ph++) {
    let s = 0;
    for (let i = ph; i < env.length; i += bestLag) s += env[i];
    if (s > bestSum) {
      bestSum = s;
      bestPhase = ph;
    }
  }
  const beats: number[] = [];
  for (let t = bestPhase / rate; t < duration; t += period) beats.push(Math.round(t * 1000) / 1000);
  return { bpm: Math.round((60 / period) * 10) / 10, beats };
}

/** Snap a time to the nearest beat within `tolerance` seconds. */
export function snapToBeat(t: number, beats: number[] | undefined, tolerance = 0.25): number {
  if (!beats?.length) return t;
  let best = t;
  let bd = tolerance;
  for (const b of beats) {
    const d = Math.abs(b - t);
    if (d < bd) {
      bd = d;
      best = b;
    }
  }
  return best;
}
