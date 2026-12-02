// Pure timeline helpers. They operate on plain objects (or immer drafts) so they are easy to unit test.
import type { Asset, Clip, MediaClip, Project, TextClip, TextPreset, Track, TrackKind } from '../types';
import { DEFAULT_FILTERS, DEFAULT_TRANSFORM, clipEnd } from '../types';
import { TEXT_PRESETS } from '../lib/presets';
import { deepClone, uid } from '../lib/util';

export const MIN_CLIP = 1 / 30;

export function newTrack(kind: TrackKind, name?: string): Track {
  const names: Record<TrackKind, string> = { video: 'Gameplay', overlay: 'Overlay / Facecam', audio: 'Audio', text: 'Text' };
  return { id: uid('trk_'), kind, name: name ?? names[kind], muted: false, hidden: false, locked: false, clips: [] };
}

export function newProject(name: string, width = 1920, height = 1080, fps = 60): Project {
  const now = Date.now();
  return {
    id: uid('prj_'),
    name,
    createdAt: now,
    updatedAt: now,
    settings: { width, height, fps, background: '#000000' },
    // index 0 = top layer
    tracks: [newTrack('text', 'Captions'), newTrack('text', 'Callouts'), newTrack('overlay'), newTrack('video'), newTrack('audio', 'Music')],
    assets: [],
    markers: [],
  };
}

export function createMediaClip(asset: Asset, start: number, opts: Partial<MediaClip> = {}): MediaClip {
  const dur = asset.kind === 'image' ? 5 : asset.duration;
  return {
    id: uid('clp_'),
    type: 'media',
    assetId: asset.id,
    start,
    duration: dur,
    in: 0,
    speed: 1,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transform: { ...DEFAULT_TRANSFORM, crop: { ...DEFAULT_TRANSFORM.crop } },
    filters: { ...DEFAULT_FILTERS },
    mask: 'none',
    border: { width: 0, color: '#ff4655', glow: false },
    opacity: 1,
    transitionIn: { kind: 'none', duration: 0.3 },
    transitionOut: { kind: 'none', duration: 0.3 },
    zooms: [],
    shake: 0,
    ...opts,
  };
}

export function createTextClip(preset: TextPreset, text: string, start: number, duration = 2, opts: Partial<TextClip> = {}): TextClip {
  const p = TEXT_PRESETS[preset];
  return {
    id: uid('txt_'),
    type: 'text',
    start,
    duration,
    text,
    preset,
    style: { ...p.style },
    x: 0.5,
    y: p.y,
    animation: p.animation,
    ...opts,
  };
}

export function trackForKind(kind: Clip['type'], assetKind?: Asset['kind']): TrackKind[] {
  if (kind === 'text') return ['text'];
  if (assetKind === 'audio') return ['audio'];
  return ['video', 'overlay'];
}

export function canHost(track: Track, clip: Clip, asset?: Asset): boolean {
  return trackForKind(clip.type, asset?.kind).includes(track.kind);
}

export function projectDuration(p: Project): number {
  let d = 0;
  for (const t of p.tracks) for (const c of t.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function trackEnd(t: Track): number {
  return t.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
}

export function sortClips(t: Track) {
  t.clips.sort((a, b) => a.start - b.start);
}

export function findClip(p: Project, clipId: string): { track: Track; clip: Clip; index: number } | null {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index], index };
  }
  return null;
}

/** Returns the closest start >= desired (or before it if it fits) that doesn't overlap other clips. */
export function findFreeStart(track: Track, desired: number, duration: number, ignoreId?: string): number {
  const others = track.clips.filter((c) => c.id !== ignoreId).sort((a, b) => a.start - b.start);
  let start = Math.max(0, desired);
  // Try desired position first, then push right past any overlap.
  for (let guard = 0; guard < 1000; guard++) {
    const hit = others.find((c) => start < clipEnd(c) - 1e-6 && start + duration > c.start + 1e-6);
    if (!hit) return start;
    // If we overlap mostly with the left part of `hit`, try placing just before it.
    const before = hit.start - duration;
    if (before >= 0 && desired < hit.start + hit.duration / 2) {
      const blocker = others.find((c) => before < clipEnd(c) - 1e-6 && before + duration > c.start + 1e-6);
      if (!blocker) return before;
    }
    start = clipEnd(hit);
  }
  return start;
}

/** Source time inside the media for a given timeline time. */
export function sourceTime(clip: MediaClip, t: number): number {
  return clip.in + (t - clip.start) * clip.speed;
}

/** Split a clip at timeline time `t`. Returns the new right-hand clip, or null if t is outside the clip. */
export function splitClip(track: Track, clipId: string, t: number): Clip | null {
  const idx = track.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return null;
  const c = track.clips[idx];
  if (t <= c.start + MIN_CLIP || t >= clipEnd(c) - MIN_CLIP) return null;
  const leftDur = t - c.start;
  const right: Clip = deepClone(c);
  right.id = uid(c.type === 'text' ? 'txt_' : 'clp_');
  right.start = t;
  right.duration = c.duration - leftDur;
  if (right.type === 'media' && c.type === 'media') {
    right.in = c.in + leftDur * c.speed;
    right.fadeIn = 0;
    right.transitionIn = { kind: 'none', duration: c.transitionIn.duration };
    right.zooms = c.zooms.filter((z) => z.at >= leftDur).map((z) => ({ ...z, at: z.at - leftDur }));
    c.zooms = c.zooms.filter((z) => z.at < leftDur);
    c.fadeOut = 0;
    c.transitionOut = { kind: 'none', duration: c.transitionOut.duration };
  }
  if (right.type === 'text' && c.type === 'text' && c.words) {
    right.words = c.words.filter((w) => w.end > leftDur).map((w) => ({ ...w, start: Math.max(0, w.start - leftDur), end: w.end - leftDur }));
    c.words = c.words.filter((w) => w.start < leftDur);
  }
  c.duration = leftDur;
  track.clips.splice(idx + 1, 0, right);
  return right;
}

/** Remove the time range [a, b) from every unlocked track and close the gap (ripple). */
export function rippleDeleteRange(p: Project, a: number, b: number) {
  const len = b - a;
  if (len <= 0) return;
  for (const track of p.tracks) {
    if (track.locked) continue;
    // split at boundaries
    for (const c of [...track.clips]) if (c.start < a && clipEnd(c) > a) splitClip(track, c.id, a);
    for (const c of [...track.clips]) if (c.start < b && clipEnd(c) > b) splitClip(track, c.id, b);
    track.clips = track.clips.filter((c) => !(c.start >= a - 1e-6 && clipEnd(c) <= b + 1e-6));
    for (const c of track.clips) if (c.start >= b - 1e-6) c.start -= len;
    sortClips(track);
  }
  p.markers = p.markers.filter((m) => m.time < a || m.time >= b).map((m) => (m.time >= b ? { ...m, time: m.time - len } : m));
}

/** Close the gap left after deleting a clip on its own track. */
export function closeGapAfter(track: Track, at: number, len: number) {
  for (const c of track.clips) if (c.start >= at - 1e-6) c.start = Math.max(0, c.start - len);
  sortClips(track);
}

/** Change a media clip's speed while keeping the same source range. */
export function setClipSpeed(clip: MediaClip, speed: number) {
  const srcLen = clip.duration * clip.speed;
  clip.speed = speed;
  clip.duration = Math.max(MIN_CLIP, srcLen / speed);
}

/** Clip trimming. edge = 'start' moves the in-point, 'end' moves the out-point. */
export function trimClip(clip: Clip, edge: 'start' | 'end', newTime: number, asset?: Asset) {
  if (edge === 'end') {
    let maxDur = Infinity;
    if (clip.type === 'media' && asset && asset.kind !== 'image') maxDur = (asset.duration - clip.in) / clip.speed;
    clip.duration = Math.max(MIN_CLIP, Math.min(maxDur, newTime - clip.start));
  } else {
    const end = clipEnd(clip);
    let newStart = Math.min(newTime, end - MIN_CLIP);
    if (clip.type === 'media' && asset && asset.kind !== 'image') {
      const minStart = clip.start - clip.in / clip.speed; // can't go before source 0
      newStart = Math.max(newStart, minStart);
      clip.in += (newStart - clip.start) * clip.speed;
    }
    newStart = Math.max(0, newStart);
    clip.duration = end - newStart;
    clip.start = newStart;
  }
}

/** Snap a time to nearby clip edges / markers / playhead. */
export function snapTime(p: Project, t: number, threshold: number, ignoreIds: string[] = [], extra: number[] = []): number {
  let best = t;
  let bestD = threshold;
  const consider = (x: number) => {
    const d = Math.abs(x - t);
    if (d < bestD) {
      bestD = d;
      best = x;
    }
  };
  consider(0);
  for (const x of extra) consider(x);
  for (const m of p.markers) consider(m.time);
  for (const tr of p.tracks)
    for (const c of tr.clips) {
      if (ignoreIds.includes(c.id)) continue;
      consider(c.start);
      consider(clipEnd(c));
    }
  return best;
}

/** Active clips at time t on a track (normally 0 or 1). */
export function clipsAt(track: Track, t: number): Clip[] {
  return track.clips.filter((c) => t >= c.start && t < clipEnd(c));
}
