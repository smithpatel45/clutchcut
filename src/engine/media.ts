// Media import: probe metadata, generate thumbnails & waveforms, all locally with WebCodecs (via mediabunny).
import { ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { Asset, AssetKind } from '../types';
import { WAVEFORM_RATE } from '../types';
import { uid } from '../lib/util';

export function kindFromFile(f: File): AssetKind | null {
  if (f.type.startsWith('video/') || /\.(mp4|mov|mkv|webm|m4v)$/i.test(f.name)) return 'video';
  if (f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(f.name)) return 'audio';
  if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(f.name)) return 'image';
  return null;
}

export function openInput(file: Blob) {
  return new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
}

function guessRole(name: string, kind: AssetKind): Asset['role'] {
  const n = name.toLowerCase();
  if (kind === 'audio') return /sfx|sound|effect/.test(n) ? 'sfx' : 'music';
  if (kind === 'image') return 'other';
  if (/face|cam|webcam/.test(n)) return 'facecam';
  return 'gameplay';
}

async function canvasToDataUrl(c: HTMLCanvasElement | OffscreenCanvas, w = 320): Promise<string> {
  const h = Math.round((c.height / c.width) * w);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d')!.drawImage(c as CanvasImageSource, 0, 0, w, h);
  return out.toDataURL('image/jpeg', 0.7);
}

export async function probeFile(file: File): Promise<Asset> {
  const kind = kindFromFile(file);
  if (!kind) throw new Error(`Unsupported file type: ${file.name}`);
  const base: Asset = {
    id: uid('ast_'),
    name: file.name,
    kind,
    mime: file.type,
    size: file.size,
    duration: 0,
    width: 0,
    height: 0,
    fps: 0,
    hasAudio: false,
    role: guessRole(file.name, kind),
  };

  if (kind === 'image') {
    const bmp = await createImageBitmap(file);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    return { ...base, width: bmp.width, height: bmp.height, thumbnail: await canvasToDataUrl(c, 240) };
  }

  const input = openInput(file);
  try {
    const duration = await input.computeDuration();
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    const asset: Asset = { ...base, duration, hasAudio: !!audio };
    if (video) {
      asset.width = await video.getDisplayWidth();
      asset.height = await video.getDisplayHeight();
      try {
        const stats = await video.computePacketStats(120);
        asset.fps = Math.round(stats.averagePacketRate) || 60;
      } catch {
        asset.fps = 60;
      }
      try {
        if (await video.canDecode()) {
          const sink = new CanvasSink(video, { width: 320, fit: 'contain' });
          const wc = await sink.getCanvas(Math.min(duration * 0.1, 10));
          if (wc) asset.thumbnail = await canvasToDataUrl(wc.canvas, 320);
        }
      } catch (e) {
        console.warn('thumbnail failed', e);
      }
    } else if (kind === 'video') {
      asset.kind = 'audio';
    }
    return asset;
  } finally {
    input.dispose();
  }
}

/**
 * Peak envelope for waveform drawing (WAVEFORM_RATE values per second).
 * Streams through the audio so it works on long recordings without loading everything into memory.
 */
export async function computeWaveform(file: File, onProgress?: (p: number) => void): Promise<number[] | undefined> {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return undefined;
    const duration = await input.computeDuration();
    const n = Math.max(1, Math.ceil(duration * WAVEFORM_RATE));
    const peaks = new Float32Array(n);
    const sink = new AudioBufferSink(track);
    let lastReport = 0;
    for await (const { buffer, timestamp } of sink.buffers()) {
      const ch = buffer.getChannelData(0);
      const sr = buffer.sampleRate;
      const step = Math.max(1, Math.floor(sr / 2000)); // subsample for speed
      for (let i = 0; i < ch.length; i += step) {
        const idx = Math.floor((timestamp + i / sr) * WAVEFORM_RATE);
        if (idx >= 0 && idx < n) {
          const v = Math.abs(ch[i]);
          if (v > peaks[idx]) peaks[idx] = v;
        }
      }
      if (onProgress && timestamp - lastReport > 5) {
        lastReport = timestamp;
        onProgress(Math.min(1, timestamp / duration));
      }
    }
    let max = 0;
    for (const v of peaks) max = Math.max(max, v);
    const norm = max || 1;
    return Array.from(peaks, (v) => Math.round((v / norm) * 100) / 100);
  } catch (e) {
    console.warn('waveform failed', e);
    return undefined;
  } finally {
    input.dispose();
  }
}

/** Grab one full-resolution frame from a video file at source time t. */
export async function grabSourceFrame(file: File, t: number, width?: number): Promise<HTMLCanvasElement | null> {
  const input = openInput(file);
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return null;
    const sink = new CanvasSink(video, width ? { width, fit: 'contain' } : {});
    const wc = await sink.getCanvas(t);
    if (!wc) return null;
    const c = document.createElement('canvas');
    c.width = wc.canvas.width;
    c.height = wc.canvas.height;
    c.getContext('2d')!.drawImage(wc.canvas as CanvasImageSource, 0, 0);
    return c;
  } finally {
    input.dispose();
  }
}
