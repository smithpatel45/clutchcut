// AI auto-editors: turn analyzed gameplay into a finished timeline.
import type { Asset, Highlight, MediaClip, Project, TextClip, TransitionKind } from '../types';
import { COLOR_PRESETS, FACECAM_LAYOUTS, calloutText } from '../lib/presets';
import { uid } from '../lib/util';
import { createMediaClip, createTextClip, newProject, newTrack } from '../store/timelineOps';
import { keepSegments, snapToBeat } from './dsp';

export interface HighlightRef {
  asset: Asset;
  highlight: Highlight;
}

export interface MontageOptions {
  name: string;
  targetLength: number; // seconds, 0 = use all selected
  order: 'chronological' | 'best-last' | 'best-first';
  transition: TransitionKind;
  zoomOnKills: boolean;
  callouts: boolean;
  killCounter: boolean;
  slowmoFinale: boolean;
  introTitle: string;
  endCard: string;
  colorPreset: string;
  music?: Asset;
  musicVolume: number;
  beatSync: boolean;
  width: number;
  height: number;
  fps: number;
  facecam?: Asset;
}

export const DEFAULT_MONTAGE: Omit<MontageOptions, 'name' | 'width' | 'height' | 'fps'> = {
  targetLength: 90,
  order: 'best-last',
  transition: 'flash',
  zoomOnKills: true,
  callouts: true,
  killCounter: false,
  slowmoFinale: true,
  introTitle: '',
  endCard: 'SUBSCRIBE FOR MORE',
  colorPreset: 'vibrant',
  musicVolume: 0.35,
  beatSync: true,
};

function killsIn(asset: Asset, h: Highlight): number[] {
  return (asset.analysis?.kills ?? []).filter((k) => k >= h.start && k <= h.end);
}

export function selectHighlights(refs: HighlightRef[], target: number, order: MontageOptions['order']): HighlightRef[] {
  let chosen = refs;
  if (target > 0) {
    const byScore = [...refs].sort((a, b) => b.highlight.score - a.highlight.score);
    chosen = [];
    let total = 0;
    for (const r of byScore) {
      const d = r.highlight.end - r.highlight.start;
      if (total + d > target * 1.1 && chosen.length) continue;
      chosen.push(r);
      total += d;
      if (total >= target) break;
    }
  }
  const chrono = [...chosen].sort((a, b) => (a.asset.id === b.asset.id ? a.highlight.start - b.highlight.start : a.asset.name.localeCompare(b.asset.name)));
  if (order === 'chronological') return chrono;
  const best = [...chosen].sort((a, b) => b.highlight.score - a.highlight.score)[0];
  const rest = chrono.filter((r) => r !== best);
  return order === 'best-last' ? [...rest, best] : [best, ...rest];
}

/** Builds a complete highlight montage project. `base` provides the asset list. */
export function buildMontage(base: Project, refs: HighlightRef[], o: MontageOptions): Project {
  const p = newProject(o.name, o.width, o.height, o.fps);
  p.assets = structuredClone(base.assets);
  const [captions, callouts, overlay, video, music] = p.tracks;
  const filters = { ...(COLOR_PRESETS[o.colorPreset] ?? COLOR_PRESETS.none).filters };
  const beats = o.music?.analysis?.beats;
  const vertical = o.height > o.width;

  const list = selectHighlights(refs, o.targetLength, o.order);
  let cursor = 0;
  let killCount = 0;
  list.forEach((ref, idx) => {
    const { asset, highlight: h } = ref;
    const isFinale = idx === list.length - 1 && o.order !== 'best-first';
    let srcStart = h.start;
    let srcEnd = Math.min(asset.duration, h.end);
    // beat sync: nudge the cut so the next clip lands on a beat
    if (o.beatSync && beats?.length) {
      const desiredEnd = cursor + (srcEnd - srcStart);
      const snapped = snapToBeat(desiredEnd, beats, 0.6);
      srcEnd = Math.min(asset.duration, Math.max(srcStart + 1, srcEnd + (snapped - desiredEnd)));
    }
    const kills = killsIn(asset, h);
    const lastKill = kills[kills.length - 1];
    const transform = vertical ? { fit: 'blur-fill' as const, scale: 1.25 } : {};
    const mk = (inPt: number, outPt: number, speed: number): MediaClip =>
      createMediaClip(asset, cursor, {
        in: inPt,
        duration: (outPt - inPt) / speed,
        speed,
        filters: { ...filters },
        transform: { ...createMediaClip(asset, 0).transform, ...transform },
        label: h.label,
      });

    const pieces: MediaClip[] = [];
    if (o.slowmoFinale && isFinale && lastKill !== undefined && lastKill - 0.5 > srcStart && lastKill + 0.9 < srcEnd) {
      const a = lastKill - 0.5;
      const b = lastKill + 0.9;
      pieces.push(mk(srcStart, a, 1));
      pieces.push(mk(a, b, 0.4));
      pieces.push(mk(b, srcEnd, 1));
    } else pieces.push(mk(srcStart, srcEnd, 1));

    for (const clip of pieces) {
      clip.start = cursor;
      if (clip === pieces[0] && idx > 0 && o.transition !== 'none') clip.transitionIn = { kind: o.transition, duration: o.transition === 'flash' ? 0.25 : 0.35 };
      if (clip.speed < 1) clip.shake = 0.2;
      // zoom punches on kills inside this piece
      if (o.zoomOnKills) {
        const pieceSrcEnd = clip.in + clip.duration * clip.speed;
        for (const k of kills) {
          if (k < clip.in || k >= pieceSrcEnd) continue;
          const at = (k - clip.in) / clip.speed;
          clip.zooms.push({ id: uid('zm_'), at: Math.max(0, at - 0.05), duration: 0.7 / clip.speed, scale: 1.18, focusX: 0.5, focusY: 0.5 });
        }
      }
      video.clips.push(clip);
      cursor += clip.duration;
    }

    // text callouts at the moment of the multi-kill
    const clipStartTimeline = pieces[0].start;
    const toTimeline = (src: number) => {
      for (const c of pieces) {
        const e = c.in + c.duration * c.speed;
        if (src >= c.in && src < e) return c.start + (src - c.in) / c.speed;
      }
      return clipStartTimeline;
    };
    if (o.callouts && kills.length >= 2) {
      const text = calloutText(kills.length);
      if (text) callouts.clips.push(createTextClip('callout', text, toTimeline(lastKill), 1.6));
    }
    if (o.killCounter) {
      for (const k of kills) {
        killCount++;
        const t = toTimeline(k);
        callouts.clips.push(createTextClip('counter', `${killCount} ☠`, t, 0.9, { x: 0.9, y: 0.12 }));
      }
    }
  });

  if (o.introTitle.trim()) captions.clips.push(createTextClip('title', o.introTitle.trim(), 0, Math.min(2.5, cursor)));
  if (o.endCard.trim() && cursor > 4) captions.clips.push(createTextClip('title', o.endCard.trim(), cursor - 2.5, 2.5, { animation: 'pop', style: { ...createTextClip('title', '', 0).style, size: 110, glowColor: '#ff4655' } }));

  if (o.music) {
    const len = Math.min(cursor, o.music.duration);
    music.clips.push(createMediaClip(o.music, 0, { duration: len, volume: o.musicVolume, fadeIn: 1, fadeOut: 2 }));
  }
  if (o.facecam) addFacecam(p, o.facecam, vertical ? 'short-top' : 'br', overlay.id);
  for (const t of p.tracks) t.clips.sort((a, b) => a.start - b.start);
  p.markers = [];
  return p;
}

/** Adds a facecam clip spanning the whole timeline using a preset layout. */
export function addFacecam(p: Project, cam: Asset, layoutId: string, trackId?: string) {
  const layout = FACECAM_LAYOUTS.find((l) => l.id === layoutId) ?? FACECAM_LAYOUTS[0];
  let track = p.tracks.find((t) => t.id === trackId) ?? p.tracks.find((t) => t.kind === 'overlay');
  if (!track) {
    track = newTrack('overlay');
    p.tracks.splice(2, 0, track);
  }
  const total = Math.max(...p.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration)), cam.duration);
  const clip = createMediaClip(cam, 0, { duration: Math.min(total, cam.duration), muted: false });
  clip.transform = { ...clip.transform, ...layout.transform, crop: { ...clip.transform.crop, ...(layout.transform.crop ?? {}) } };
  clip.mask = layout.mask;
  clip.border = { ...layout.border };
  track.clips = [clip];
}

/** Long-form edit: keep the action, cut the dead time (buy phase, waiting, spectating). */
export function removeDeadTime(base: Project, asset: Asset, threshold: number, pad: number, transition: TransitionKind): Project {
  const a = asset.analysis;
  if (!a) throw new Error('Analyze this recording first.');
  const segs = keepSegments(a.action, a.rate, asset.duration, threshold, pad);
  const p = structuredClone(base);
  const video = p.tracks.find((t) => t.kind === 'video') ?? p.tracks[0];
  video.clips = [];
  let cursor = 0;
  segs.forEach((s, i) => {
    const c = createMediaClip(asset, cursor, { in: s.start, duration: s.end - s.start });
    if (i > 0 && transition !== 'none') c.transitionIn = { kind: transition, duration: 0.2 };
    video.clips.push(c);
    cursor += c.duration;
  });
  // keep markers for detected highlights so chapters can be generated
  p.markers = [];
  for (const h of a.highlights) {
    let acc = 0;
    for (const s of segs) {
      if (h.peak >= s.start && h.peak <= s.end) {
        p.markers.push({ id: uid('mk_'), time: acc + (h.peak - s.start), label: h.label, color: h.kills >= 3 ? '#ff4655' : '#ffe14d' });
        break;
      }
      acc += s.end - s.start;
    }
  }
  return p;
}

export type ShortLayout = 'blur-fit' | 'center-crop' | 'facecam-split';

/** One highlight -> vertical Short (1080x1920) with a hook title and callouts. */
export function makeShort(base: Project, ref: HighlightRef, layout: ShortLayout, hook: string, facecam?: Asset): Project {
  const { asset, highlight: h } = ref;
  const p = newProject(`Short — ${h.label} — ${asset.name.replace(/\.[^.]+$/, '')}`, 1080, 1920, 60);
  p.assets = structuredClone(base.assets);
  const [captions, callouts, overlay, video] = p.tracks;
  const len = Math.min(59, h.end - h.start);
  const clip = createMediaClip(asset, 0, { in: h.start, duration: len, filters: { ...COLOR_PRESETS.vibrant.filters } });
  if (layout === 'blur-fit') clip.transform = { ...clip.transform, fit: 'blur-fill', scale: 1.35 };
  else if (layout === 'center-crop') clip.transform = { ...clip.transform, fit: 'cover', scale: 1 };
  else clip.transform = { ...clip.transform, fit: 'cover', scale: 1, y: 0.2, crop: { l: 0.18, r: 0.18, t: 0, b: 0 } };
  const kills = killsIn(asset, h);
  for (const k of kills) clip.zooms.push({ id: uid('zm_'), at: Math.max(0, k - h.start - 0.05), duration: 0.7, scale: 1.18, focusX: 0.5, focusY: 0.5 });
  video.clips.push(clip);
  if (layout === 'facecam-split' && facecam) {
    const cam = createMediaClip(facecam, 0, { duration: len, in: Math.min(h.start, Math.max(0, facecam.duration - len)) });
    cam.transform = { ...cam.transform, fit: 'cover', scale: 1, y: -0.3, crop: { l: 0, r: 0, t: 0.1, b: 0.1 } };
    overlay.clips.push(cam);
  } else if (facecam) {
    const cam = createMediaClip(facecam, 0, { duration: len, in: Math.min(h.start, Math.max(0, facecam.duration - len)) });
    const l = FACECAM_LAYOUTS.find((x) => x.id === 'circle')!;
    cam.transform = { ...cam.transform, ...l.transform, y: -0.3, x: 0.28, scale: 0.45 };
    cam.mask = l.mask;
    cam.border = { ...l.border };
    overlay.clips.push(cam);
  }
  if (hook.trim()) {
    const t: TextClip = createTextClip('title', hook.trim().toUpperCase(), 0, Math.min(3, len), { y: 0.14, animation: 'pop' });
    t.style = { ...t.style, size: 120 };
    captions.clips.push(t);
  }
  if (kills.length >= 2) {
    const text = calloutText(kills.length);
    if (text) callouts.clips.push(createTextClip('callout', text, kills[kills.length - 1] - h.start, 1.6, { y: 0.62 }));
  }
  return p;
}
