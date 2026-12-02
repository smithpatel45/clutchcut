// Real-time preview engine. Uses <video>/<audio> elements as frame & sound sources and keeps them
// in sync with a master clock. The final export uses frame-accurate decoding instead (see exporter.ts).
import type { Asset, MediaClip, Project } from '../types';
import { clipEnd } from '../types';
import { sourceTime } from '../store/timelineOps';
import { clamp } from '../lib/util';
import type { FrameProvider, FrameSource } from './compositor';

interface Slot {
  el: HTMLVideoElement | HTMLAudioElement;
  assetId: string;
  lastUsed: number;
}

const PRELOAD = 1.5; // seconds before a clip starts
const RELEASE_AFTER = 8000; // ms

export class PlaybackEngine {
  private urls = new Map<string, string>();
  private slots = new Map<string, Slot>(); // by clip id
  private images = new Map<string, ImageBitmap | 'loading'>();
  private files: Record<string, File> = {};

  setFiles(files: Record<string, File>) {
    if (files === this.files) return;
    this.files = files;
  }

  private urlFor(assetId: string): string | null {
    let u = this.urls.get(assetId);
    if (!u) {
      const f = this.files[assetId];
      if (!f) return null;
      u = URL.createObjectURL(f);
      this.urls.set(assetId, u);
    }
    return u;
  }

  private slotFor(clip: MediaClip, asset: Asset): Slot | null {
    let s = this.slots.get(clip.id);
    if (s && s.assetId !== clip.assetId) {
      this.releaseSlot(clip.id);
      s = undefined;
    }
    if (!s) {
      const url = this.urlFor(asset.id);
      if (!url) return null;
      const el = asset.kind === 'audio' ? new Audio() : document.createElement('video');
      el.preload = 'auto';
      el.src = url;
      (el as HTMLVideoElement).playsInline = true;
      el.crossOrigin = 'anonymous';
      // pitch follows speed, like the exporter (slow-mo sounds deep, which suits montages)
      (el as HTMLMediaElement & { preservesPitch?: boolean }).preservesPitch = false;
      el.currentTime = clip.in;
      s = { el, assetId: asset.id, lastUsed: performance.now() };
      this.slots.set(clip.id, s);
    }
    s.lastUsed = performance.now();
    return s;
  }

  private releaseSlot(id: string) {
    const s = this.slots.get(id);
    if (!s) return;
    s.el.pause();
    s.el.removeAttribute('src');
    s.el.load();
    this.slots.delete(id);
  }

  /** Called every animation frame. */
  sync(project: Project, t: number, playing: boolean) {
    const now = performance.now();
    const assets = new Map(project.assets.map((a) => [a.id, a]));
    const live = new Set<string>();
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        if (clip.type !== 'media') continue;
        const asset = assets.get(clip.assetId);
        if (!asset || asset.kind === 'image') continue;
        const end = clipEnd(clip);
        const active = t >= clip.start && t < end;
        const upcoming = !active && t < clip.start && clip.start - t < PRELOAD;
        if (!active && !upcoming) continue;
        const slot = this.slotFor(clip, asset);
        if (!slot) continue;
        live.add(clip.id);
        const el = slot.el;
        if (upcoming) {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - clip.in) > 0.05) el.currentTime = clip.in;
          continue;
        }
        const target = sourceTime(clip, t);
        // audio level
        const local = t - clip.start;
        let vol = clip.muted || track.muted ? 0 : clip.volume;
        if (clip.fadeIn > 0) vol *= clamp(local / clip.fadeIn, 0, 1);
        if (clip.fadeOut > 0) vol *= clamp((clip.duration - local) / clip.fadeOut, 0, 1);
        el.volume = clamp(vol, 0, 1);
        el.muted = !playing || vol === 0;
        if (el.playbackRate !== clip.speed) el.playbackRate = clamp(clip.speed, 0.0625, 16);
        if (playing) {
          if (Math.abs(el.currentTime - target) > 0.2) el.currentTime = target;
          if (el.paused) el.play().catch(() => {});
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - target) > 1 / 120) el.currentTime = target;
        }
      }
    }
    for (const [id, s] of this.slots) {
      if (live.has(id)) continue;
      if (!s.el.paused) s.el.pause();
      if (now - s.lastUsed > RELEASE_AFTER) this.releaseSlot(id);
    }
  }

  pauseAll() {
    for (const s of this.slots.values()) s.el.pause();
  }

  provider: FrameProvider = (clip, asset): FrameSource | null => {
    if (asset.kind === 'image') {
      const img = this.images.get(asset.id);
      if (img && img !== 'loading') return { image: img, width: img.width, height: img.height };
      if (!img && this.files[asset.id]) {
        this.images.set(asset.id, 'loading');
        createImageBitmap(this.files[asset.id]).then((b) => this.images.set(asset.id, b)).catch(() => this.images.delete(asset.id));
      }
      return null;
    }
    const s = this.slots.get(clip.id);
    if (!s) return null;
    const v = s.el as HTMLVideoElement;
    if (v.readyState < 2 || !v.videoWidth) return null;
    return { image: v, width: v.videoWidth, height: v.videoHeight };
  };

  dispose() {
    for (const id of [...this.slots.keys()]) this.releaseSlot(id);
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
  }
}

export const playback = new PlaybackEngine();
