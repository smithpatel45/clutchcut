// Frame-accurate export using WebCodecs (hardware encoding when available) via mediabunny.
// Video frames are decoded sequentially per clip, composited with the same renderer as the preview,
// and audio is mixed in 1-second chunks so even long videos don't need huge amounts of memory.
import {
  AudioBufferSink,
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  VideoSampleSink,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type Input,
  type InputAudioTrack,
  type VideoCodec,
  type VideoSample,
  type WrappedAudioBuffer,
} from 'mediabunny';
import type { Asset, MediaClip, Project } from '../types';
import { clipEnd } from '../types';
import { projectDuration, sourceTime } from '../store/timelineOps';
import { clamp } from '../lib/util';
import { openInput } from './media';
import { renderFrame, type FrameProvider } from './compositor';

export const SAMPLE_RATE = 48000;

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  bitrate: number; // bits/sec
  container: 'mp4' | 'webm';
  range?: { start: number; end: number };
  /** Write directly to a file picked with showSaveFilePicker (no memory limit). */
  fileHandle?: FileSystemFileHandle;
  onProgress?: (p: number, info: { frame: number; frames: number; fps: number; eta: number }) => void;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------- video frame readers

class FrameReader {
  private iter: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private current: VideoSample | null = null;
  private pending: VideoSample | null = null;
  private last = -Infinity;
  private done = false;
  constructor(private sink: VideoSampleSink) {}

  async get(t: number): Promise<VideoSample | null> {
    const jumpBack = t < this.last - 1e-3;
    const jumpFar = this.current && t - this.current.timestamp > 3;
    if (!this.iter || jumpBack || jumpFar) await this.restart(t);
    this.last = t;
    while (!this.done) {
      if (!this.pending) {
        const r = await this.iter!.next();
        if (r.done) {
          this.done = true;
          break;
        }
        this.pending = r.value;
      }
      if (this.pending.timestamp <= t + 1e-4) {
        this.current?.close();
        this.current = this.pending;
        this.pending = null;
      } else break;
    }
    return this.current;
  }

  private async restart(t: number) {
    await this.close();
    this.done = false;
    this.iter = this.sink.samples(Math.max(0, t));
  }

  async close() {
    this.current?.close();
    this.pending?.close();
    this.current = this.pending = null;
    if (this.iter) await this.iter.return(undefined).catch(() => {});
    this.iter = null;
  }
}

// ---------------------------------------------------------------- audio readers

class AudioReader {
  private iter: AsyncGenerator<WrappedAudioBuffer, void, unknown> | null = null;
  private bufs: WrappedAudioBuffer[] = [];
  private done = false;
  constructor(private sink: AudioBufferSink) {}

  private async restart(t: number) {
    if (this.iter) await this.iter.return(undefined).catch(() => {});
    this.bufs = [];
    this.done = false;
    this.iter = this.sink.buffers(Math.max(0, t));
  }

  /** Reads source range [s0, s1) resampled to n output frames (stereo). */
  async read(s0: number, s1: number, n: number, outL: Float32Array, outR: Float32Array, gain: (i: number) => number) {
    if (!this.iter || (this.bufs.length && s0 < this.bufs[0].timestamp - 0.05) || (this.bufs.length && s0 - this.bufs[this.bufs.length - 1].timestamp > 5)) {
      await this.restart(s0);
    }
    // load until we cover s1
    while (!this.done && (!this.bufs.length || this.bufs[this.bufs.length - 1].timestamp + this.bufs[this.bufs.length - 1].duration < s1)) {
      const r = await this.iter!.next();
      if (r.done) {
        this.done = true;
        break;
      }
      this.bufs.push(r.value);
    }
    // drop old buffers
    while (this.bufs.length > 1 && this.bufs[0].timestamp + this.bufs[0].duration < s0 - 0.1) this.bufs.shift();
    let bi = 0;
    for (let i = 0; i < n; i++) {
      const st = s0 + ((s1 - s0) * i) / n;
      while (bi < this.bufs.length - 1 && st >= this.bufs[bi].timestamp + this.bufs[bi].duration) bi++;
      const wb = this.bufs[bi];
      if (!wb) break;
      const pos = (st - wb.timestamp) * wb.buffer.sampleRate;
      if (pos < 0 || pos >= wb.buffer.length) continue;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const i1 = Math.min(i0 + 1, wb.buffer.length - 1);
      const l = wb.buffer.getChannelData(0);
      const r = wb.buffer.numberOfChannels > 1 ? wb.buffer.getChannelData(1) : l;
      const g = gain(i);
      outL[i] += (l[i0] + (l[i1] - l[i0]) * frac) * g;
      outR[i] += (r[i0] + (r[i1] - r[i0]) * frac) * g;
    }
  }

  async close() {
    if (this.iter) await this.iter.return(undefined).catch(() => {});
    this.iter = null;
    this.bufs = [];
  }
}

// ---------------------------------------------------------------- shared source cache

class SourceBank {
  private inputs = new Map<string, Input>();
  private videoReaders = new Map<string, FrameReader>();
  private audioReaders = new Map<string, AudioReader>();
  private images = new Map<string, ImageBitmap>();
  private audioTracks = new Map<string, InputAudioTrack | null>();
  constructor(private files: Record<string, File>) {}

  input(assetId: string): Input {
    let i = this.inputs.get(assetId);
    if (!i) {
      const f = this.files[assetId];
      if (!f) throw new Error('Missing media file. Re-link it from the media bin.');
      i = openInput(f);
      this.inputs.set(assetId, i);
    }
    return i;
  }

  async image(asset: Asset): Promise<ImageBitmap> {
    let b = this.images.get(asset.id);
    if (!b) {
      b = await createImageBitmap(this.files[asset.id]);
      this.images.set(asset.id, b);
    }
    return b;
  }

  async videoReader(clip: MediaClip): Promise<FrameReader | null> {
    let r = this.videoReaders.get(clip.id);
    if (!r) {
      const track = await this.input(clip.assetId).getPrimaryVideoTrack();
      if (!track) return null;
      r = new FrameReader(new VideoSampleSink(track));
      this.videoReaders.set(clip.id, r);
    }
    return r;
  }

  async audioReader(clip: MediaClip): Promise<AudioReader | null> {
    let r = this.audioReaders.get(clip.id);
    if (r) return r;
    if (!this.audioTracks.has(clip.assetId)) {
      const t = await this.input(clip.assetId).getPrimaryAudioTrack();
      this.audioTracks.set(clip.assetId, t && (await t.canDecode()) ? t : null);
    }
    const track = this.audioTracks.get(clip.assetId);
    if (!track) return null;
    r = new AudioReader(new AudioBufferSink(track));
    this.audioReaders.set(clip.id, r);
    return r;
  }

  async releaseFinished(project: Project, t: number) {
    for (const [id, r] of this.videoReaders) {
      const f = findMedia(project, id);
      if (!f || clipEnd(f) < t - 0.5) {
        await r.close();
        this.videoReaders.delete(id);
      }
    }
    for (const [id, r] of this.audioReaders) {
      const f = findMedia(project, id);
      if (!f || clipEnd(f) < t - 1.5) {
        await r.close();
        this.audioReaders.delete(id);
      }
    }
  }

  async dispose() {
    for (const r of this.videoReaders.values()) await r.close();
    for (const r of this.audioReaders.values()) await r.close();
    for (const i of this.inputs.values()) i.dispose();
    for (const b of this.images.values()) b.close();
  }
}

function findMedia(p: Project, id: string): MediaClip | undefined {
  for (const t of p.tracks) for (const c of t.clips) if (c.id === id && c.type === 'media') return c;
  return undefined;
}

/** Collects the frame source for every visible media clip at time t. */
async function gatherFrames(project: Project, bank: SourceBank, t: number): Promise<Map<string, { image: CanvasImageSource; width: number; height: number }>> {
  const frames = new Map<string, { image: CanvasImageSource; width: number; height: number }>();
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  for (const track of project.tracks) {
    if (track.hidden || track.kind === 'audio' || track.kind === 'text') continue;
    for (const clip of track.clips) {
      if (clip.type !== 'media' || t < clip.start || t >= clipEnd(clip)) continue;
      const asset = assets.get(clip.assetId);
      if (!asset || asset.kind === 'audio') continue;
      if (asset.kind === 'image') {
        const b = await bank.image(asset);
        frames.set(clip.id, { image: b, width: b.width, height: b.height });
        continue;
      }
      const reader = await bank.videoReader(clip);
      const sample = reader ? await reader.get(sourceTime(clip, t)) : null;
      if (sample) frames.set(clip.id, { image: sample.toCanvasImageSource(), width: sample.displayWidth, height: sample.displayHeight });
    }
  }
  return frames;
}

/** Mixes all audible clips for timeline range [t0, t0 + n/SAMPLE_RATE). */
async function mixAudio(project: Project, bank: SourceBank, t0: number, n: number): Promise<[Float32Array, Float32Array]> {
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const t1 = t0 + n / SAMPLE_RATE;
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  for (const track of project.tracks) {
    if (track.muted || track.kind === 'text') continue;
    for (const clip of track.clips) {
      if (clip.type !== 'media' || clip.muted || clip.volume <= 0) continue;
      const asset = assets.get(clip.assetId);
      if (!asset || asset.kind === 'image' || !asset.hasAudio) continue;
      const a = Math.max(t0, clip.start);
      const b = Math.min(t1, clipEnd(clip));
      if (b <= a) continue;
      const reader = await bank.audioReader(clip);
      if (!reader) continue;
      const i0 = Math.round((a - t0) * SAMPLE_RATE);
      const cnt = Math.max(0, Math.min(n - i0, Math.round((b - a) * SAMPLE_RATE)));
      if (!cnt) continue;
      const tmpL = new Float32Array(cnt);
      const tmpR = new Float32Array(cnt);
      const gain = (i: number) => {
        const local = a + i / SAMPLE_RATE - clip.start;
        let g = clip.volume;
        if (clip.fadeIn > 0) g *= clamp(local / clip.fadeIn, 0, 1);
        if (clip.fadeOut > 0) g *= clamp((clip.duration - local) / clip.fadeOut, 0, 1);
        return g;
      };
      await reader.read(sourceTime(clip, a), sourceTime(clip, b), cnt, tmpL, tmpR, gain);
      for (let i = 0; i < cnt; i++) {
        L[i0 + i] += tmpL[i];
        R[i0 + i] += tmpR[i];
      }
    }
  }
  // soft limiter so stacked game audio + music doesn't clip harshly
  for (let i = 0; i < n; i++) {
    const l = L[i];
    const r = R[i];
    L[i] = Math.abs(l) > 0.95 ? Math.sign(l) * (0.95 + 0.05 * Math.tanh((Math.abs(l) - 0.95) * 10)) : l;
    R[i] = Math.abs(r) > 0.95 ? Math.sign(r) * (0.95 + 0.05 * Math.tanh((Math.abs(r) - 0.95) * 10)) : r;
  }
  return [L, R];
}

export async function pickCodecs(container: 'mp4' | 'webm', width: number, height: number, bitrate: number) {
  const videoCandidates: VideoCodec[] = container === 'mp4' ? ['avc', 'hevc', 'av1'] : ['vp9', 'av1', 'vp8'];
  const audioCandidates: AudioCodec[] = container === 'mp4' ? ['aac', 'opus'] : ['opus', 'vorbis'];
  let video: VideoCodec | null = null;
  for (const c of videoCandidates) if (await canEncodeVideo(c, { width, height, bitrate })) { video = c; break; }
  let audio: AudioCodec | null = null;
  for (const c of audioCandidates) if (await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: SAMPLE_RATE, bitrate: 192_000 })) { audio = c; break; }
  return { video, audio };
}

export async function exportVideo(project: Project, files: Record<string, File>, opts: ExportOptions): Promise<Blob | null> {
  const { width, height, fps, bitrate, container } = opts;
  const start = opts.range?.start ?? 0;
  const end = opts.range?.end ?? projectDuration(project);
  if (end - start <= 0) throw new Error('Nothing to export — the timeline is empty.');

  const codecs = await pickCodecs(container, width, height, bitrate);
  if (!codecs.video) throw new Error(`Your browser can't encode ${container.toUpperCase()} video at ${width}x${height}. Try a lower resolution, or use Chrome/Edge.`);

  await document.fonts.ready;

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const sx = width / project.settings.width;
  const sy = height / project.settings.height;

  let writable: FileSystemWritableFileStream | null = null;
  const target = opts.fileHandle
    ? new StreamTarget((writable = await opts.fileHandle.createWritable()) as unknown as WritableStream<{ type: 'write'; data: Uint8Array<ArrayBuffer>; position: number }>, { chunked: true })
    : new BufferTarget();
  const output = new Output({
    format: container === 'mp4' ? new Mp4OutputFormat({ fastStart: opts.fileHandle ? false : 'in-memory' }) : new WebMOutputFormat(),
    target,
  });
  const videoSource = new CanvasSource(canvas, { codec: codecs.video, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(videoSource, { frameRate: fps });
  let audioSource: AudioSampleSource | null = null;
  if (codecs.audio) {
    audioSource = new AudioSampleSource({ codec: codecs.audio, bitrate: 192_000 });
    output.addAudioTrack(audioSource);
  }
  output.setMetadataTags({ title: project.name, comment: 'Edited with ClutchCut' });
  await output.start();

  const bank = new SourceBank(files);
  const frames = Math.ceil((end - start) * fps);
  const t0 = performance.now();
  let audioCursor = start;
  try {
    for (let i = 0; i < frames; i++) {
      if (opts.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      const t = start + i / fps;
      const frameMap = await gatherFrames(project, bank, t);
      const provider: FrameProvider = (clip) => frameMap.get(clip.id) ?? null;
      ctx.setTransform(sx, 0, 0, sy, 0, 0);
      renderFrame(ctx, project, t, provider);
      await videoSource.add((t - start), 1 / fps);

      // keep audio roughly interleaved with video, one second at a time
      while (audioSource && audioCursor < Math.min(end, t + 1)) {
        const chunkEnd = Math.min(end, audioCursor + 1);
        const n = Math.round((chunkEnd - audioCursor) * SAMPLE_RATE);
        if (n <= 0) break;
        const [L, R] = await mixAudio(project, bank, audioCursor, n);
        const planar = new Float32Array(n * 2);
        planar.set(L, 0);
        planar.set(R, n);
        const sample = new AudioSample({ data: planar, format: 'f32-planar', numberOfChannels: 2, sampleRate: SAMPLE_RATE, timestamp: audioCursor - start });
        await audioSource.add(sample);
        sample.close();
        audioCursor = chunkEnd;
      }

      if (i % 30 === 0) {
        await bank.releaseFinished(project, t);
        const elapsed = (performance.now() - t0) / 1000;
        const rate = (i + 1) / Math.max(elapsed, 0.001);
        opts.onProgress?.((i + 1) / frames, { frame: i + 1, frames, fps: rate, eta: (frames - i - 1) / rate });
      }
    }
    opts.onProgress?.(1, { frame: frames, frames, fps: 0, eta: 0 });
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    if (writable) await writable.abort().catch(() => {});
    throw e;
  } finally {
    await bank.dispose();
  }
  if (target instanceof BufferTarget && target.buffer) {
    return new Blob([target.buffer], { type: container === 'mp4' ? 'video/mp4' : 'video/webm' });
  }
  return null;
}

/** Renders a single full-quality still frame (used by the thumbnail studio). */
export async function renderStill(project: Project, files: Record<string, File>, t: number, width = project.settings.width, height = project.settings.height, skipText = true): Promise<HTMLCanvasElement> {
  const bank = new SourceBank(files);
  try {
    await document.fonts.ready;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d')!;
    const frameMap = await gatherFrames(project, bank, t);
    ctx.setTransform(width / project.settings.width, 0, 0, height / project.settings.height, 0, 0);
    renderFrame(ctx, project, t, (clip) => frameMap.get(clip.id) ?? null, { skipText });
    return c;
  } finally {
    await bank.dispose();
  }
}
