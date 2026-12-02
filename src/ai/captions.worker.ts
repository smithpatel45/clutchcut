/// <reference lib="webworker" />
// Local speech-to-text with Whisper (transformers.js). The model is downloaded once from the
// Hugging Face hub and cached by the browser; audio never leaves the device.
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { pcmChunks } from './workerAudio';
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;

export interface CaptionRequest {
  type: 'transcribe';
  file: File;
  start: number;
  end: number;
  model: string;
  language: string; // '' = auto
}

export interface Word {
  text: string;
  start: number;
  end: number;
}

export type CaptionMsg =
  | { type: 'progress'; stage: string; progress: number }
  | { type: 'done'; words: Word[]; text: string }
  | { type: 'error'; message: string };

const post = (m: CaptionMsg) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let asr: any = null;
let loadedModel = '';

async function getAsr(model: string) {
  if (asr && loadedModel === model) return asr;
  const hasGpu = 'gpu' in navigator && !!(await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter().catch(() => null));
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status === 'progress' && p.file) {
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 1 });
      let l = 0;
      let t = 0;
      for (const f of files.values()) {
        l += f.loaded;
        t += f.total;
      }
      post({ type: 'progress', stage: 'Downloading speech model (first time only)', progress: t ? l / t : 0 });
    }
  };
  asr = await pipeline('automatic-speech-recognition', model, hasGpu
    ? { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, progress_callback }
    : { device: 'wasm', dtype: 'q8', progress_callback });
  loadedModel = model;
  return asr;
}

async function decode16k(file: File, start: number, end: number): Promise<Float32Array> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('This clip has no audio track.');
    const SR = 16000;
    const out = new Float32Array(Math.ceil((end - start) * SR));
    const acc = new Float32Array(out.length);
    const cnt = new Uint16Array(out.length);
    for await (const { c0, c1, sampleRate: sr, timestamp } of pcmChunks(track, start, end)) {
      for (let i = 0; i < c0.length; i++) {
        const j = Math.floor((timestamp + i / sr - start) * SR); // box-filter downsampling
        if (j < 0 || j >= out.length) continue;
        acc[j] += (c0[i] + c1[i]) * 0.5;
        cnt[j]++;
      }
      post({ type: 'progress', stage: 'Extracting voice audio', progress: Math.min(1, (timestamp - start) / (end - start)) });
    }
    for (let i = 0; i < out.length; i++) out[i] = cnt[i] ? acc[i] / cnt[i] : 0;
    return out;
  } finally {
    input.dispose();
  }
}

self.onmessage = async (ev: MessageEvent<CaptionRequest>) => {
  const req = ev.data;
  if (req.type !== 'transcribe') return;
  try {
    const audio = await decode16k(req.file, req.start, req.end);
    const model = await getAsr(req.model);
    post({ type: 'progress', stage: 'Transcribing speech', progress: 0.5 });
    const isEnglishOnly = req.model.endsWith('.en');
    const opts: Record<string, unknown> = { chunk_length_s: 30, stride_length_s: 5 };
    if (!isEnglishOnly) {
      opts.task = 'transcribe';
      if (req.language) opts.language = req.language;
    }
    let words: Word[] = [];
    let text = '';
    try {
      const out = await model(audio, { ...opts, return_timestamps: 'word' });
      text = out.text;
      words = (out.chunks ?? []).map((c: { text: string; timestamp: [number, number | null] }) => ({
        text: c.text.trim(),
        start: c.timestamp[0],
        end: c.timestamp[1] ?? c.timestamp[0] + 0.3,
      }));
    } catch {
      // models without alignment heads: fall back to phrase timestamps, spread words evenly
      const out = await model(audio, { ...opts, return_timestamps: true });
      text = out.text;
      for (const c of out.chunks ?? []) {
        const ws = String(c.text).trim().split(/\s+/).filter(Boolean);
        const s = c.timestamp[0];
        const e = c.timestamp[1] ?? s + ws.length * 0.35;
        ws.forEach((w: string, i: number) => words.push({ text: w, start: s + ((e - s) * i) / ws.length, end: s + ((e - s) * (i + 1)) / ws.length }));
      }
    }
    words = words
      .filter((w) => w.text && !/^\[.*\]$|^\(.*\)$/.test(w.text)) // drop [Music], (laughs) etc.
      .map((w) => ({ text: w.text, start: w.start + req.start, end: Math.max(w.start + 0.05, w.end) + req.start }));
    post({ type: 'done', words, text });
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
