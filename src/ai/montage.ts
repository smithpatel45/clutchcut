// AI auto-editors: turn analyzed gameplay into a finished timeline.
import type { Asset, ColorFilters, Highlight, MediaClip, Project, TextClip, TransitionKind } from '../types';
import { COLOR_PRESETS, FACECAM_LAYOUTS, calloutText } from '../lib/presets';
import { clamp, uid } from '../lib/util';
import { styleFilters, transitionPicker, type MontageStyle } from './style';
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
  /** 'match' = mix transitions like the selected style. */
  transition: TransitionKind | 'match';
  zoomOnKills: boolean;
  callouts: boolean;
  killCounter: boolean;
  slowmoFinale: boolean;
  introTitle: string;
  endCard: string;
  /** Key of COLOR_PRESETS, or 'match' = colour-match each recording to the style. */
  colorPreset: string;
  music?: Asset;
  musicVolume: number;
  beatSync: boolean;
  width: number;
  height: number;
  fps: number;
  facecam?: Asset;
  /** Edit like a reference montage (pacing, beat sync, transitions, colour). */
  style?: MontageStyle;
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

/** A continuous piece of source footage that becomes one shot in the montage. */
export interface Shot {
  in: number;
  out: number;
  kills: number[];
}

/**
 * Splits a highlight into shots. Without a target shot length the whole play is one shot.
 * With one (fast styles), each kill gets its own short shot that lands the kill ~70% in,
 * so the edit keeps the payoff and drops the walking in between.
 */
export function planShots(ref: HighlightRef, shotLen?: number): Shot[] {
  const { asset, highlight: h } = ref;
  const start = h.start;
  const end = Math.min(asset.duration, h.end);
  const kills = killsIn(asset, h);
  if (!shotLen || shotLen >= (end - start) * 0.75) return [{ in: start, out: end, kills }];
  const lead = shotLen * 0.7;
  const tail = shotLen * 0.3;
  const anchors = kills.length ? kills : [h.peak];
  const merged: Shot[] = [];
  for (const k of anchors) {
    const s: Shot = { in: Math.max(start, k - lead), out: Math.min(end, k + tail), kills: kills.includes(k) ? [k] : [] };
    const last = merged[merged.length - 1];
    if (last && s.in <= last.out + 0.15) {
      last.out = Math.max(last.out, s.out);
      last.kills.push(...s.kills);
    } else merged.push(s);
  }
  return merged.filter((s) => s.out - s.in >= 0.4);
}

const shotsLength = (shots: Shot[]) => shots.reduce((a, s) => a + s.out - s.in, 0);

export function selectHighlights(
  refs: HighlightRef[],
  target: number,
  order: MontageOptions['order'],
  lengthOf: (r: HighlightRef) => number = (r) => r.highlight.end - r.highlight.start,
): HighlightRef[] {
  let chosen = refs;
  if (target > 0) {
    const byScore = [...refs].sort((a, b) => b.highlight.score - a.highlight.score);
    chosen = [];
    let total = 0;
    for (const r of byScore) {
      const d = lengthOf(r);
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

const SLOWMO = { before: 0.5, after: 0.9, speed: 0.4 };

/** Builds a complete highlight montage project. `base` provides the asset list. */
export function buildMontage(base: Project, refs: HighlightRef[], o: MontageOptions): Project {
  const p = newProject(o.name, o.width, o.height, o.fps);
  p.assets = structuredClone(base.assets);
  const [captions, callouts, overlay, video, music] = p.tracks;
  const style = o.style;
  const beats = o.music?.analysis?.beats;
  const snapBeats = o.beatSync && beats && beats.length > 1 ? beats : undefined;
  const period = snapBeats ? snapBeats[1] - snapBeats[0] : 0.5;
  const vertical = o.height > o.width;

  // look: a fixed preset, or colour-matched per recording
  const filterCache = new Map<string, ColorFilters>();
  const filtersFor = (asset: Asset): ColorFilters => {
    if (o.colorPreset === 'match' && style) {
      if (!filterCache.has(asset.id)) filterCache.set(asset.id, styleFilters(style, asset.analysis?.color));
      return { ...filterCache.get(asset.id)! };
    }
    return { ...(COLOR_PRESETS[o.colorPreset] ?? COLOR_PRESETS.none).filters };
  };
  const nextTransition: () => TransitionKind =
    o.transition === 'match' ? (style ? transitionPicker(style.transitions) : () => 'flash') : () => o.transition as TransitionKind;

  const baseShot = style ? clamp(style.shotMedian, 0.6, 12) : undefined;
  const pacing = style?.pacing?.length ? style.pacing : [1];
  const naturalLength = (r: HighlightRef) => (baseShot ? shotsLength(planShots(r, baseShot)) : r.highlight.end - r.highlight.start);
  const list = selectHighlights(refs, o.targetLength, o.order, naturalLength);
  const estTotal = Math.max(1, o.targetLength > 0 ? o.targetLength : list.reduce((a, r) => a + naturalLength(r), 0));

  let cursor = 0;
  let killCount = 0;
  let cutIndex = 0;
  list.forEach((ref, idx) => {
    const { asset, highlight: h } = ref;
    const isFinaleHighlight = idx === list.length - 1 && o.order !== 'best-first';
    const pace = pacing[Math.min(pacing.length - 1, Math.floor((cursor / estTotal) * pacing.length))] ?? 1;
    const shots = planShots(ref, baseShot ? baseShot * pace : undefined);
    const transform = vertical ? { fit: 'blur-fill' as const, scale: 1.25 } : {};
    const filters = filtersFor(asset);
    const highlightPieces: MediaClip[] = [];
    const usedKills: number[] = [];

    shots.forEach((shot, si) => {
      let srcStart = shot.in;
      let srcEnd = shot.out;
      const lastKill = shot.kills[shot.kills.length - 1];
      const slowmo = o.slowmoFinale && isFinaleHighlight && si === shots.length - 1 && lastKill !== undefined;
      if (slowmo) srcEnd = Math.min(asset.duration, Math.max(srcEnd, lastKill + SLOWMO.after + 0.5));
      const canSlow = slowmo && lastKill - SLOWMO.before > srcStart && lastKill + SLOWMO.after < srcEnd;
      const extra = canSlow ? (SLOWMO.before + SLOWMO.after) * (1 / SLOWMO.speed - 1) : 0;

      // beat sync: make the cut OUT of this shot land on a beat
      if (snapBeats) {
        const desiredEnd = cursor + (srcEnd - srcStart) + extra;
        const tolerance = style ? (style.beatSync >= 0.3 ? period / 2 + 0.01 : 0.12) : 0.6;
        const delta = snapToBeat(desiredEnd, snapBeats, tolerance) - desiredEnd;
        if (baseShot) {
          // keep the kill's position relative to the cut: move the start, not the end
          const firstKill = shot.kills[0] ?? srcEnd;
          const latestStart = Math.min(firstKill - 0.25, canSlow ? lastKill - SLOWMO.before - 0.05 : Infinity);
          const newStart = srcStart - delta;
          if (newStart >= 0 && newStart <= latestStart && srcEnd - newStart >= 0.4) srcStart = newStart;
          else srcEnd = Math.min(asset.duration, Math.max(srcStart + 0.4, srcEnd + delta));
        } else srcEnd = Math.min(asset.duration, Math.max(srcStart + 1, srcEnd + delta));
      }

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
      if (canSlow && lastKill - SLOWMO.before > srcStart && lastKill + SLOWMO.after < srcEnd) {
        const a = lastKill - SLOWMO.before;
        const b = lastKill + SLOWMO.after;
        pieces.push(mk(srcStart, a, 1), mk(a, b, SLOWMO.speed), mk(b, srcEnd, 1));
      } else pieces.push(mk(srcStart, srcEnd, 1));

      pieces.forEach((clip, pi) => {
        clip.start = cursor;
        if (pi === 0 && cutIndex > 0) {
          const kind = nextTransition();
          if (kind !== 'none') clip.transitionIn = { kind, duration: kind === 'flash' ? 0.22 : kind === 'fade' ? 0.3 : 0.35 };
        }
        if (clip.speed < 1) clip.shake = 0.2;
        if (o.zoomOnKills) {
          const pieceSrcEnd = clip.in + clip.duration * clip.speed;
          for (const k of shot.kills) {
            if (k < clip.in || k >= pieceSrcEnd) continue;
            const at = (k - clip.in) / clip.speed;
            clip.zooms.push({ id: uid('zm_'), at: Math.max(0, at - 0.05), duration: 0.7 / clip.speed, scale: 1.18, focusX: 0.5, focusY: 0.5 });
          }
        }
        video.clips.push(clip);
        highlightPieces.push(clip);
        cursor += clip.duration;
      });
      cutIndex++;
      for (const k of shot.kills) if (k >= srcStart && k < srcEnd) usedKills.push(k);
    });
    if (!highlightPieces.length) return;

    // text callouts at the moment of the multi-kill
    const toTimeline = (src: number) => {
      for (const c of highlightPieces) {
        const e = c.in + c.duration * c.speed;
        if (src >= c.in && src < e) return c.start + (src - c.in) / c.speed;
      }
      return highlightPieces[0].start;
    };
    if (o.callouts && usedKills.length >= 2) {
      const text = calloutText(usedKills.length);
      if (text) callouts.clips.push(createTextClip('callout', text, toTimeline(usedKills[usedKills.length - 1]), 1.6));
    }
    if (o.killCounter) {
      for (const k of usedKills) {
        killCount++;
        callouts.clips.push(createTextClip('counter', `${killCount} ☠`, toTimeline(k), 0.9, { x: 0.9, y: 0.12 }));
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
