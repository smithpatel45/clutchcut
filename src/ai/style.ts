// Style matching: measure how a reference montage is edited (pacing, cuts on the beat,
// transitions, colour) and turn that into settings for the montage builder.
// Pure functions only (no DOM), so everything here is unit tested in Node.
import type { ColorFilters, ColorStats, TransitionKind } from '../types';
import { DEFAULT_FILTERS } from '../types';
import { COLOR_PRESETS } from '../lib/presets';
import { clamp, normalize, percentile } from '../lib/util';
import { detectPeaks, estimateBeats } from './dsp';

export type CutKind = 'cut' | 'flash' | 'fade';

export interface Cut {
  t: number; // seconds (the cut happened in the frame interval ending here)
  kind: CutKind;
}

export interface MontageStyle {
  id: string;
  name: string;
  builtin?: boolean;
  /** File name of the reference montage (only the numbers below are kept, never the video). */
  source?: string;
  createdAt: number;
  duration: number; // reference length, seconds
  shotMedian: number; // typical shot length, seconds
  shotMean: number;
  cutsPerMinute: number;
  /** Shot length across the video in 5 equal parts, relative to shotMedian (<1 = faster). */
  pacing: number[];
  /** 0..1: how much more often cuts land on a strong music hit than chance would give. */
  beatSync: number;
  bpm: number;
  transitions: Record<CutKind, number>; // fractions, sum to 1
  /** Measured look of the reference (colour is matched relative to your footage). */
  color?: ColorStats;
  /** Fixed grade for built-in styles. */
  filters?: ColorFilters;
}

export interface CutFeatures {
  rate: number; // video samples per second
  histDiff: number[];
  histDiff3: number[];
  luma: number[];
  motion: number[]; // mean absolute luma difference, 0..255
}

export interface StyleFeatures extends CutFeatures {
  duration: number;
  audioRate: number;
  onset: number[];
  lumaStd: number[];
  sat: number[];
  vignette: number[];
}

/** Typical look of raw FPS gameplay, used when footage was analyzed before colour stats existed. */
export const DEFAULT_SOURCE_COLOR: ColorStats = { luma: 0.42, contrast: 0.2, saturation: 0.35, vignette: 0.03 };

const median = (a: number[]) => percentile(a, 0.5);
const r2 = (v: number) => Math.round(v * 100) / 100;

function windowMedian(a: number[], i0: number, i1: number): number | undefined {
  const s = a.slice(Math.max(0, i0), Math.max(0, Math.min(a.length, i1)));
  return s.length ? median(s) : undefined;
}

/**
 * Finds edit points in a video from per-frame features:
 * - flash: a short burst of brightness well above the surrounding shots
 * - fade: a dip to black, or a gradual dissolve (big change over 3 frames, small change per frame)
 * - cut: a sudden colour-histogram change (or a big pixel change with a moderate histogram change)
 */
export function detectCuts(f: CutFeatures): Cut[] {
  const { rate, histDiff: hd, histDiff3: hd3, luma, motion } = f;
  const n = hd.length;
  const w = Math.max(3, Math.round(rate * 0.8));
  const flashMax = Math.max(2, Math.round(rate * 0.6));
  const events: Cut[] = [];

  for (let i = 1; i < n; i++) {
    const before = windowMedian(luma, i - w, i - 1) ?? 1;
    // flash: bright now, wasn't a frame ago, and gone again within ~0.6 s
    const after = windowMedian(luma, i + flashMax, i + flashMax + w) ?? 1;
    const base = Math.min(before, after);
    const lift = (j: number) => (luma[j] ?? 0) - base;
    if (luma[i] > 0.55 && lift(i) > 0.2 && lift(i - 1) <= 0.2 && lift(i + flashMax) <= 0.2) {
      events.push({ t: i / rate, kind: 'flash' });
      continue;
    }
    // fade through black
    if (luma[i] < 0.07 && luma[i - 1] >= 0.07 && before > 0.15) {
      let j = i;
      while (j < n && luma[j] < 0.07) j++;
      if ((j - i) / rate <= 1.5 && j < n) events.push({ t: i / rate, kind: 'fade' });
      continue;
    }
    // dissolve
    if (i >= 3 && hd3[i] >= 0.4) {
      const steps = [hd[i - 2], hd[i - 1], hd[i]];
      if (Math.max(...steps) < 0.3 && Math.min(...steps) >= 0.05) events.push({ t: (i - 1) / rate, kind: 'fade' });
    }
  }

  const hdMed = median(hd);
  const mMed = median(motion);
  const T = Math.max(0.3, hdMed * 5);
  for (let i = 1; i < n; i++) {
    const hdPeak = hd[i] >= (hd[i - 1] ?? 0) && hd[i] >= (hd[i + 1] ?? 0);
    const strong = hdPeak && hd[i] >= T;
    const combo = hdPeak && hd[i] >= 0.18 && motion[i] >= Math.max(25, mMed * 5);
    // jump cut between similar-looking shots: one frame changes far more than its neighbours do
    const around = Math.max(windowMedian(motion, i - 3, i) ?? 0, windowMedian(motion, i + 1, i + 4) ?? 0);
    const jump = motion[i] >= 15 && motion[i] >= 3 * Math.max(around, 1) && motion[i] >= (motion[i - 1] ?? 0) && motion[i] >= (motion[i + 1] ?? 0);
    if (strong || combo || jump) events.push({ t: i / rate, kind: 'cut' });
  }

  // merge detections of the same edit (a flash also changes the histogram, etc.)
  const rank: Record<CutKind, number> = { flash: 3, fade: 2, cut: 1 };
  events.sort((a, b) => a.t - b.t);
  const merged: Cut[] = [];
  for (const e of events) {
    const last = merged[merged.length - 1];
    if (last && e.t - last.t < 0.35) {
      if (rank[e.kind] > rank[last.kind]) last.kind = e.kind;
    } else merged.push({ ...e });
  }
  return merged;
}

/** Median look of a video. */
export function colorStats(f: { luma: number[]; lumaStd: number[]; sat: number[]; vignette: number[] }): ColorStats | undefined {
  if (!f.luma.length) return undefined;
  return { luma: r2(median(f.luma)), contrast: r2(median(f.lumaStd)), saturation: r2(median(f.sat)), vignette: r2(median(f.vignette)) };
}

/**
 * How strongly cuts follow the music: the share of cuts that land on a strong audio hit,
 * compared with how often a random moment would (so 0 = no relation, 1 = every cut on a hit).
 */
export function beatSyncScore(cuts: number[], onset: number[], audioRate: number, videoRate: number, duration: number): number {
  if (cuts.length < 4 || onset.length < audioRate * 4) return 0;
  const env = normalize(onset, 0.1, 0.995);
  const peaks = detectPeaks(env, Math.max(0.3, percentile(env, 0.9)), Math.round(audioRate * 0.1)).map((p) => p.index / audioRate);
  if (peaks.length < 4) return 0;
  const tol = 0.07;
  const frame = 1 / videoRate;
  const hits = (t: number) => {
    // binary search for the first peak after t - frame - tol
    let lo = 0;
    let hi = peaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (peaks[mid] < t - frame - tol) lo = mid + 1;
      else hi = mid;
    }
    return lo < peaks.length && peaks[lo] <= t + tol;
  };
  const hitRate = cuts.filter(hits).length / cuts.length;
  let chanceHits = 0;
  let chanceN = 0;
  for (let t = 0.5; t < duration - 0.5; t += 0.05) {
    chanceN++;
    if (hits(t)) chanceHits++;
  }
  const chance = chanceN ? chanceHits / chanceN : 0;
  return r2(clamp((hitRate - chance) / Math.max(0.05, 1 - chance), 0, 1));
}

export function extractStyle(f: StyleFeatures, name: string, id = `style_${Date.now().toString(36)}`): MontageStyle {
  const cuts = detectCuts(f).filter((c) => c.t > 0.2 && c.t < f.duration - 0.2);
  const bounds = [0, ...cuts.map((c) => c.t), f.duration];
  const shots: { mid: number; len: number }[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) shots.push({ mid: (bounds[i] + bounds[i + 1]) / 2, len: bounds[i + 1] - bounds[i] });
  const lens = shots.map((s) => s.len);
  const shotMedian = Math.max(0.2, median(lens) || f.duration);
  const pacing = [0, 1, 2, 3, 4].map((k) => {
    const seg = shots.filter((s) => Math.min(4, Math.floor((s.mid / f.duration) * 5)) === k).map((s) => s.len);
    return seg.length ? r2(clamp(median(seg) / shotMedian, 0.4, 2.5)) : 1;
  });
  const counts: Record<CutKind, number> = { cut: 0, flash: 0, fade: 0 };
  for (const c of cuts) counts[c.kind]++;
  const total = cuts.length || 1;
  const bpm = f.onset.length > f.audioRate * 4 ? estimateBeats(normalize(f.onset), f.audioRate, f.duration).bpm : 0;
  return {
    id,
    name,
    source: name,
    createdAt: Date.now(),
    duration: r2(f.duration),
    shotMedian: r2(shotMedian),
    shotMean: r2(lens.reduce((a, b) => a + b, 0) / lens.length),
    cutsPerMinute: Math.round(cuts.length / (f.duration / 60)),
    pacing,
    beatSync: beatSyncScore(cuts.map((c) => c.t), f.onset, f.audioRate, f.rate, f.duration),
    bpm,
    transitions: cuts.length ? { cut: r2(counts.cut / total), flash: r2(counts.flash / total), fade: r2(counts.fade / total) } : { cut: 1, flash: 0, fade: 0 },
    color: colorStats(f),
  };
}

/** Colour grade that moves `src` footage towards the reference look (CSS filter order: brightness → contrast → saturate). */
export function styleFilters(style: MontageStyle, src: ColorStats = DEFAULT_SOURCE_COLOR): ColorFilters {
  if (style.filters) return { ...style.filters };
  const ref = style.color;
  if (!ref) return { ...DEFAULT_FILTERS };
  const s = {
    luma: Math.max(0.05, src.luma),
    contrast: Math.max(0.02, src.contrast),
    saturation: Math.max(0.02, src.saturation),
    vignette: src.vignette,
  };
  let b = 1;
  let c = 1;
  for (let k = 0; k < 4; k++) {
    c = clamp(ref.contrast / (s.contrast * b), 0.8, 1.45);
    b = clamp(((ref.luma - 0.5) / c + 0.5) / s.luma, 0.8, 1.25);
  }
  return {
    ...DEFAULT_FILTERS,
    brightness: r2(b),
    contrast: r2(c),
    // CSS saturate()+contrast() raise measured HSV saturation faster than linearly; the 0.8 power
    // was calibrated by round-tripping a known grade (Neon pop) through export + analysis.
    saturation: r2(clamp((ref.saturation / s.saturation) ** 0.8, 0, 1.8)),
    vignette: r2(clamp((ref.vignette - s.vignette) * 5, 0, 0.7)),
  };
}

/** Spreads transitions in the measured proportions, evenly (deterministic). */
export function transitionPicker(mix: Record<CutKind, number>): () => TransitionKind {
  const kinds: CutKind[] = ['cut', 'flash', 'fade'];
  const sum = kinds.reduce((a, k) => a + (mix[k] ?? 0), 0) || 1;
  const counts: Record<CutKind, number> = { cut: 0, flash: 0, fade: 0 };
  let j = 0;
  return () => {
    j++;
    let best: CutKind = 'cut';
    let bestScore = -Infinity;
    for (const k of kinds) {
      const score = ((mix[k] ?? 0) / sum) * j - counts[k];
      if (score > bestScore + 1e-9) {
        best = k;
        bestScore = score;
      }
    }
    counts[best]++;
    return best === 'cut' ? 'none' : best;
  };
}

/** Montage form values implied by a style (the user can still change them). */
export function styleToOptions(style: MontageStyle) {
  return {
    ...(style.builtin ? {} : { targetLength: clamp(Math.round(style.duration / 5) * 5, 15, 180) }),
    transition: 'match' as const,
    colorPreset: style.color || style.filters ? 'match' : 'vibrant',
    beatSync: style.beatSync >= 0.3,
  };
}

export function styleSummary(s: MontageStyle): string {
  const parts = [`${s.shotMedian.toFixed(1)}s shots`, `${s.cutsPerMinute} cuts/min`];
  if (!s.builtin && s.bpm) parts.push(`${Math.round(s.beatSync * 100)}% beat-synced`);
  return parts.join(' · ');
}

export const BUILTIN_STYLES: MontageStyle[] = [
  {
    id: 'builtin-hype',
    name: 'Hype: fast cuts',
    builtin: true,
    createdAt: 0,
    duration: 60,
    shotMedian: 1.6,
    shotMean: 1.8,
    cutsPerMinute: 33,
    pacing: [1.25, 1.05, 1, 0.85, 0.75],
    beatSync: 0.9,
    bpm: 0,
    transitions: { cut: 0.55, flash: 0.45, fade: 0 },
    filters: { ...COLOR_PRESETS.neon.filters },
  },
  {
    id: 'builtin-cinematic',
    name: 'Cinematic: slow and moody',
    builtin: true,
    createdAt: 0,
    duration: 90,
    shotMedian: 4.5,
    shotMean: 5,
    cutsPerMinute: 12,
    pacing: [1.3, 1.1, 1, 0.95, 1.2],
    beatSync: 0.6,
    bpm: 0,
    transitions: { cut: 0.45, flash: 0, fade: 0.55 },
    filters: { ...COLOR_PRESETS.cinematic.filters },
  },
  {
    id: 'builtin-clean',
    name: 'Clean: whole plays',
    builtin: true,
    createdAt: 0,
    duration: 90,
    shotMedian: 9,
    shotMean: 9,
    cutsPerMinute: 6,
    pacing: [1, 1, 1, 1, 1],
    beatSync: 0.5,
    bpm: 0,
    transitions: { cut: 0.8, flash: 0.2, fade: 0 },
    filters: { ...COLOR_PRESETS.vibrant.filters },
  },
];
