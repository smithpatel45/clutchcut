// Main-thread side of the AI highlight detector.
import type { Asset, AssetAnalysis, GamePreset } from '../types';
import { GAME_PRESETS } from '../lib/presets';
import { normalize, smooth } from '../lib/util';
import type { AnalyzeRequest, RawFeatures, WorkerMsg } from './analysis.worker';
import { colorStats, extractStyle, type MontageStyle } from './style';
import { DEFAULT_HL, buildHighlights, estimateBeats, findKillEvents, fuseAction, onsetFromLevel, resampleMax, type HighlightOptions } from './dsp';

export const ANALYSIS_RATE = 10; // feature values per second stored on the asset
export const ANALYSIS_VERSION = 1;

function runWorker(req: AnalyzeRequest, onProgress: (stage: string, p: number) => void, signal?: AbortSignal): Promise<RawFeatures> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      worker.terminate();
      reject(new DOMException('Analysis cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', stop, { once: true });
    worker.onmessage = (ev: MessageEvent<WorkerMsg>) => {
      const m = ev.data;
      if (m.type === 'progress') onProgress(m.stage, m.progress);
      else {
        signal?.removeEventListener('abort', stop);
        worker.terminate();
        if (m.type === 'done') resolve(m.features);
        else reject(new Error(m.message));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'Analysis worker crashed'));
    };
    worker.postMessage(req);
  });
}

export interface AnalyzeOptions {
  game: GamePreset;
  fps: number;
  sensitivity: number;
  highlight?: Partial<HighlightOptions>;
  onProgress: (stage: string, p: number) => void;
  signal?: AbortSignal;
}

export async function analyzeGameplay(asset: Asset, file: File, o: AnalyzeOptions): Promise<AssetAnalysis> {
  const raw = await runWorker(
    { type: 'analyze', file, roi: GAME_PRESETS[o.game], videoFps: o.fps, audioRate: ANALYSIS_RATE, beatMode: false },
    o.onProgress,
    o.signal,
  );
  const n = Math.ceil(raw.duration * ANALYSIS_RATE);
  const R = ANALYSIS_RATE;
  const loudness = normalize(resampleMax(raw.loudness, raw.audioRate, R, n));
  const onset = normalize(resampleMax(raw.onset, raw.audioRate, R, n), 0.1, 0.998);
  const motion = normalize(smooth(resampleMax(raw.motion, raw.videoRate, R, n), 2));
  const roi = GAME_PRESETS[o.game];
  const bannerOn = onsetFromLevel(raw.bannerLevel, raw.videoRate);
  const feedOn = onsetFromLevel(raw.feedLevel, raw.videoRate);
  const killRaw = bannerOn.map((b, i) => roi.bannerWeight * b + roi.feedWeight * (feedOn[i] ?? 0));
  const killSignal = normalize(resampleMax(killRaw, raw.videoRate, R, n), 0.5, 0.999);
  const quality = normalize(resampleMax(raw.quality, raw.videoRate, R, n));

  const analysis: AssetAnalysis = {
    version: ANALYSIS_VERSION,
    rate: R,
    loudness: round(loudness),
    onset: round(onset),
    motion: round(motion),
    killSignal: round(killSignal),
    kills: [],
    action: [],
    highlights: [],
    thumbnailTimes: [],
    color: colorStats(raw),
    game: o.game,
    analyzedAt: Date.now(),
  };
  const derived = deriveHighlights(analysis, raw.duration, o.sensitivity, o.highlight);
  // thumbnail candidates: sharp, colorful, action-packed frames, spread out, preferring kill moments
  const scored = quality.map((q, i) => ({ t: i / R, s: q * (0.4 + derived.action[i]) * (derived.kills.some((k) => Math.abs(k - i / R) < 1.5) ? 1.5 : 1) }));
  scored.sort((a, b) => b.s - a.s);
  const thumbs: number[] = [];
  for (const c of scored) {
    if (thumbs.length >= 8) break;
    if (thumbs.every((t) => Math.abs(t - c.t) > 8)) thumbs.push(Math.round(c.t * 10) / 10);
  }
  return { ...analysis, ...derived, thumbnailTimes: thumbs };
}

/** Recompute kills / highlights from stored features (instant — used by the sensitivity slider). */
export function deriveHighlights(a: AssetAnalysis, duration: number, sensitivity: number, hl?: Partial<HighlightOptions>) {
  const action = round(fuseAction({ rate: a.rate, loudness: a.loudness, onset: a.onset, motion: a.motion, killSignal: a.killSignal }));
  const kills = findKillEvents(a.killSignal, a.onset, a.rate, sensitivity).map((k) => Math.round(k * 100) / 100);
  const highlights = buildHighlights(kills, action, a.rate, duration, { ...DEFAULT_HL, ...hl });
  return { action, kills, highlights };
}

export async function analyzeMusic(file: File, onProgress: (stage: string, p: number) => void, signal?: AbortSignal) {
  const raw = await runWorker(
    { type: 'analyze', file, roi: GAME_PRESETS.generic, videoFps: 1, audioRate: 100, beatMode: true },
    onProgress,
    signal,
  );
  return estimateBeats(beatEnvelope(raw), raw.audioRate, raw.duration);
}

/** Measures how a reference montage is edited (style matching). Only numbers come back, never frames. */
export async function analyzeReference(file: File, onProgress: (stage: string, p: number) => void, signal?: AbortSignal): Promise<MontageStyle> {
  const raw = await runWorker(
    { type: 'analyze', file, roi: GAME_PRESETS.generic, videoFps: 15, audioRate: 100, beatMode: false, styleMode: true },
    onProgress,
    signal,
  );
  if (!raw.luma.length) throw new Error('This file has no video track your browser can decode.');
  return extractStyle({ ...raw, onset: beatEnvelope(raw), rate: raw.videoRate }, file.name.replace(/\.[^.]+$/, ''));
}

/** Onset envelope for music: mostly the full-band "thump" (kicks), plus some high-end snap (snares). */
function beatEnvelope(raw: RawFeatures): number[] {
  const full = normalize(raw.onsetFull ?? []);
  const hf = normalize(raw.onset);
  if (!full.length) return hf;
  return full.map((v, i) => Math.max(v, 0.6 * (hf[i] ?? 0)));
}

function round(arr: number[]): number[] {
  return arr.map((v) => Math.round(v * 1000) / 1000);
}
