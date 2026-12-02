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
  /** Reference montage for style matching: 100 Hz audio onsets (beats) + video features. */
  styleMode?: boolean;
}

export interface RawFeatures {
  duration: number;
  audioRate: number;
  loudness: number[];
  onset: number[]; // high-passed transients (gunshots, hi-hats)
  onsetFull: number[]; // full-band energy rises (kick drums, the beat)
  videoRate: number;
  motion: number[];
  bannerLevel: number[];
  feedLevel: number[];
  quality: number[]; // sharpness * colorfulness
  // per-frame look & editing features (style matching, colour matching)
  histDiff: number[]; // 0..1 colour-histogram change vs previous frame (hard cuts)
  histDiff3: number[]; // 0..1 change vs 3 frames back (dissolves)
  luma: number[]; // 0..1 mean brightness
  lumaStd: number[]; // 0..1 brightness spread (contrast)
  sat: number[]; // 0..1 mean saturation
  vignette: number[]; // centre minus edge brightness, 0..1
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
  const audioRate = req.beatMode || req.styleMode ? 100 : req.audioRate;
  const res: RawFeatures = {
    duration,
    audioRate,
    loudness: [],
    onset: [],
    onsetFull: [],
    videoRate: req.videoFps,
    motion: [],
    bannerLevel: [],
    feedLevel: [],
    quality: [],
    histDiff: [],
    histDiff3: [],
    luma: [],
    lumaStd: [],
    sat: [],
    vignette: [],
  };

  // ---------------- audio ----------------
  const atrack = await input.getPrimaryAudioTrack();
  if (atrack && (await atrack.canDecode())) {
    const n = Math.ceil(duration * audioRate);
    const energy = new Float64Array(n);
    const count = new Uint32Array(n);
    const hfFlux = new Float64Array(n);
    const fullFlux = new Float64Array(n);
    let subFull = 0;
    let prevSubFull = 0;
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
            const ef = subFull / subCount;
            const fluxFull = Math.max(0, Math.sqrt(ef) - Math.sqrt(prevSubFull));
            if (fluxFull > fullFlux[b]) fullFlux[b] = fluxFull;
            prevSubFull = ef;
          }
          subIndex = si;
          subEnergy = 0;
          subFull = 0;
          subCount = 0;
        }
        subEnergy += hp * hp;
        subFull += x * x;
        subCount++;
      }
      if (timestamp - lastReport > 10) {
        lastReport = timestamp;
        post({ type: 'progress', stage: 'Listening to audio', progress: Math.min(1, timestamp / duration) * (req.beatMode ? 1 : 0.35) });
      }
    }
    res.loudness = Array.from(energy, (e, i) => (count[i] ? Math.sqrt(e / count[i]) : 0));
    res.onset = Array.from(hfFlux);
    res.onsetFull = Array.from(fullFlux);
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
    const hists: Float32Array[] = []; // last 3 frames' 64-bin RGB histograms
    const histDist = (a: Float32Array, b: Float32Array) => {
      let d = 0;
      for (let i = 0; i < 64; i++) d += Math.abs(a[i] - b[i]);
      return d / 2;
    };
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
        res.histDiff.push(0);
        res.histDiff3.push(0);
        res.luma.push(res.luma[res.luma.length - 1] ?? 0);
        res.lumaStd.push(res.lumaStd[res.lumaStd.length - 1] ?? 0);
        res.sat.push(res.sat[res.sat.length - 1] ?? 0);
        res.vignette.push(res.vignette[res.vignette.length - 1] ?? 0);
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
      const hist = new Float32Array(64);
      let lSum = 0;
      let lSq = 0;
      let satSum = 0;
      let innerN = 0;
      let cSum = 0;
      let cN = 0;
      let eSum = 0;
      let eN = 0;
      for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
        const r = px[p];
        const g = px[p + 1];
        const b = px[p + 2];
        luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        hist[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)]++;
        const x = i % W;
        const y = (i / W) | 0;
        const inner = x >= W * 0.12 && x <= W * 0.88 && y >= H * 0.12 && y <= H * 0.88;
        if (inner) {
          // brightness / contrast / saturation from the inner frame, so vignettes don't skew them
          lSum += luma[i];
          lSq += luma[i] * luma[i];
          const mx = Math.max(r, g, b);
          satSum += mx ? (mx - Math.min(r, g, b)) / mx : 0;
          innerN++;
        }
        if (x > W * 0.25 && x < W * 0.75 && y > H * 0.25 && y < H * 0.75) {
          cSum += luma[i];
          cN++;
        } else if (x < W * 0.12 || x > W * 0.88 || y < H * 0.12 || y > H * 0.88) {
          eSum += luma[i];
          eN++;
        }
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
      for (let i = 0; i < 64; i++) hist[i] /= N;
      res.histDiff.push(hists.length ? histDist(hist, hists[hists.length - 1]) : 0);
      res.histDiff3.push(hists.length >= 3 ? histDist(hist, hists[0]) : 0);
      hists.push(hist);
      if (hists.length > 3) hists.shift();
      const mean = lSum / Math.max(1, innerN);
      res.luma.push(mean / 255);
      res.lumaStd.push(Math.sqrt(Math.max(0, lSq / Math.max(1, innerN) - mean * mean)) / 255);
      res.sat.push(satSum / Math.max(1, innerN));
      res.vignette.push(Math.max(0, (cN ? cSum / cN : 0) - (eN ? eSum / eN : 0)) / 255);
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
