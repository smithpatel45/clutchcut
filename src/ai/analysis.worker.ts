/// <reference lib="webworker" />
// Runs entirely in a Web Worker: decodes the recording locally and extracts features
// (loudness, transients, motion, kill-banner/killfeed activity, thumbnail quality).
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { pcmChunks } from './workerAudio';
import type { GameRoi } from '../lib/presets';

export interface AnalyzeRequest {
  type: 'analyze';
  file: File;
  roi: GameRoi;
  videoFps: number; // frames sampled per second
  audioRate: number; // feature values per second
  beatMode: boolean; // music: produce a 100 Hz onset envelope for beat tracking
}

export interface RawFeatures {
  duration: number;
  audioRate: number;
  loudness: number[];
  onset: number[];
  videoRate: number;
  motion: number[];
  bannerLevel: number[];
  feedLevel: number[];
  quality: number[]; // sharpness * colorfulness
}

export type WorkerMsg =
  | { type: 'progress'; stage: string; progress: number }
  | { type: 'done'; features: RawFeatures }
  | { type: 'error'; message: string };

const post = (m: WorkerMsg) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (ev: MessageEvent<AnalyzeRequest>) => {
  if (ev.data.type !== 'analyze') return;
  try {
    const features = await analyze(ev.data);
    post({ type: 'done', features });
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};

async function analyze(req: AnalyzeRequest): Promise<RawFeatures> {
  const input = new Input({ source: new BlobSource(req.file), formats: ALL_FORMATS });
  const duration = await input.computeDuration();
  const audioRate = req.beatMode ? 100 : req.audioRate;
  const res: RawFeatures = {
    duration,
    audioRate,
    loudness: [],
    onset: [],
    videoRate: req.videoFps,
    motion: [],
    bannerLevel: [],
    feedLevel: [],
    quality: [],
  };

  // ---------------- audio ----------------
  const atrack = await input.getPrimaryAudioTrack();
  if (atrack && (await atrack.canDecode())) {
    const n = Math.ceil(duration * audioRate);
    const energy = new Float64Array(n);
    const count = new Uint32Array(n);
    const hfFlux = new Float64Array(n);
    // transient detector: high-passed energy in 10 ms sub-frames, positive differences
    const SUB = 0.01;
    let prevSample = 0;
    let subEnergy = 0;
    let subCount = 0;
    let subIndex = -1;
    let prevSubEnergy = 0;
    let lastReport = 0;
    for await (const { c0, c1, sampleRate: sr, timestamp } of pcmChunks(atrack)) {
      for (let i = 0; i < c0.length; i++) {
        const x = (c0[i] + c1[i]) * 0.5;
        const t = timestamp + i / sr;
        const bin = Math.floor(t * audioRate);
        if (bin < 0 || bin >= n) continue;
        energy[bin] += x * x;
        count[bin]++;
        const hp = x - prevSample;
        prevSample = x;
        const si = Math.floor(t / SUB);
        if (si !== subIndex) {
          if (subIndex >= 0 && subCount) {
            const e = subEnergy / subCount;
            const flux = Math.max(0, Math.sqrt(e) - Math.sqrt(prevSubEnergy));
            const b = Math.min(n - 1, Math.floor(subIndex * SUB * audioRate));
            if (flux > hfFlux[b]) hfFlux[b] = flux;
            prevSubEnergy = e;
          }
          subIndex = si;
          subEnergy = 0;
          subCount = 0;
        }
        subEnergy += hp * hp;
        subCount++;
      }
      if (timestamp - lastReport > 10) {
        lastReport = timestamp;
        post({ type: 'progress', stage: 'Listening to audio', progress: Math.min(1, timestamp / duration) * (req.beatMode ? 1 : 0.35) });
      }
    }
    res.loudness = Array.from(energy, (e, i) => (count[i] ? Math.sqrt(e / count[i]) : 0));
    res.onset = Array.from(hfFlux);
  }
  if (req.beatMode) {
    input.dispose();
    return res;
  }

  // ---------------- video ----------------
  const vtrack = await input.getPrimaryVideoTrack();
  if (vtrack && (await vtrack.canDecode())) {
    const W = 320;
    const H = 180;
    const sink = new CanvasSink(vtrack, { width: W, height: H, fit: 'fill', poolSize: 2 });
    const work = new OffscreenCanvas(W, H);
    const wctx = work.getContext('2d', { willReadFrequently: true })!;
    const step = 1 / req.videoFps;
    const times = function* () {
      for (let t = 0; t < duration; t += step) yield t;
    };
    let prevLuma: Float32Array | null = null;
    const roiPx = (r: GameRoi['banner']) => ({
      x0: Math.floor(r.x * W),
      y0: Math.floor(r.y * H),
      x1: Math.min(W, Math.ceil((r.x + r.w) * W)),
      y1: Math.min(H, Math.ceil((r.y + r.h) * H)),
    });
    const banner = roiPx(req.roi.banner);
    const feed = roiPx(req.roi.feed);
    let k = 0;
    for await (const wc of sink.canvasesAtTimestamps(times())) {
      k++;
      if (!wc) {
        res.motion.push(0);
        res.bannerLevel.push(0);
        res.feedLevel.push(0);
        res.quality.push(0);
        continue;
      }
      wctx.drawImage(wc.canvas as OffscreenCanvas, 0, 0, W, H);
      const px = wctx.getImageData(0, 0, W, H).data;
      const luma = new Float32Array(W * H);
      let motion = 0;
      let lapVar = 0;
      let rg = 0;
      let yb = 0;
      let rg2 = 0;
      let yb2 = 0;
      for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
        const r = px[p];
        const g = px[p + 1];
        const b = px[p + 2];
        luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        if (prevLuma) motion += Math.abs(luma[i] - prevLuma[i]);
        const a = r - g;
        const c = 0.5 * (r + g) - b;
        rg += a;
        yb += c;
        rg2 += a * a;
        yb2 += c * c;
      }
      const N = luma.length;
      // sharpness: variance of Laplacian on a sparse grid
      let lapSum = 0;
      let lapSq = 0;
      let lapN = 0;
      for (let y = 1; y < H - 1; y += 2)
        for (let x = 1; x < W - 1; x += 2) {
          const i = y * W + x;
          const l = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - W] - luma[i + W];
          lapSum += l;
          lapSq += l * l;
          lapN++;
        }
      lapVar = lapSq / lapN - (lapSum / lapN) ** 2;
      const colorfulness = Math.sqrt(rg2 / N - (rg / N) ** 2 + (yb2 / N - (yb / N) ** 2)) + 0.3 * Math.sqrt((rg / N) ** 2 + (yb / N) ** 2);

      res.motion.push(prevLuma ? motion / N : 0);
      res.bannerLevel.push(roiActivity(px, W, banner));
      res.feedLevel.push(roiActivity(px, W, feed));
      res.quality.push(Math.sqrt(Math.max(0, lapVar)) * (1 + colorfulness / 60));
      prevLuma = luma;
      if (k % 20 === 0) post({ type: 'progress', stage: 'Watching gameplay', progress: 0.35 + 0.65 * Math.min(1, (k * step) / duration) });
    }
  }
  input.dispose();
  return res;
}

/**
 * Fraction of "HUD-popup-like" pixels in a region: bright, or strongly saturated & bright
 * (kill banners, red/yellow/green killfeed highlights, hit markers).
 */
function roiActivity(px: Uint8ClampedArray, W: number, r: { x0: number; y0: number; x1: number; y1: number }): number {
  let hits = 0;
  let total = 0;
  for (let y = r.y0; y < r.y1; y++)
    for (let x = r.x0; x < r.x1; x++) {
      const p = (y * W + x) * 4;
      const R = px[p];
      const G = px[p + 1];
      const B = px[p + 2];
      const max = Math.max(R, G, B);
      const min = Math.min(R, G, B);
      const sat = max ? (max - min) / max : 0;
      if (max > 235 || (sat > 0.55 && max > 170)) hits++;
      total++;
    }
  return total ? hits / total : 0;
}
