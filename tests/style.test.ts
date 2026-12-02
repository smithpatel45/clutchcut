import { describe, expect, it } from 'vitest';
import { BUILTIN_STYLES, beatSyncScore, detectCuts, extractStyle, styleFilters, transitionPicker, type MontageStyle, type StyleFeatures } from '../src/ai/style';
import { buildMontage, planShots, DEFAULT_MONTAGE } from '../src/ai/montage';
import { newProject } from '../src/store/timelineOps';
import type { Asset, MediaClip } from '../src/types';

const VR = 15; // video samples / s
const AR = 100; // audio samples / s

/** Synthetic per-frame features for a montage with known edits. */
function fakeMontage(duration: number, edits: { t: number; kind: 'cut' | 'flash' | 'fade' }[], beatPeriod = 0.5): StyleFeatures {
  const n = Math.round(duration * VR);
  const histDiff = Array.from({ length: n }, (_, i) => 0.03 + 0.02 * Math.sin(i * 1.7));
  const histDiff3 = histDiff.map((v) => v * 2);
  const luma = new Array(n).fill(0.4);
  const motion = new Array(n).fill(6);
  for (const e of edits) {
    const i = Math.round(e.t * VR);
    histDiff[i] = 0.6;
    motion[i] = 60;
    if (e.kind === 'flash') for (let j = 0; j < 3; j++) luma[i + j] = 0.95 - j * 0.15;
    if (e.kind === 'fade') for (let j = 0; j < 4; j++) luma[i + j] = 0.02 + j * 0.02;
  }
  const onset = Array.from({ length: Math.round(duration * AR) }, (_, i) => ((i / AR) % beatPeriod < 0.02 ? 1 : 0.05));
  return {
    duration,
    rate: VR,
    audioRate: AR,
    histDiff,
    histDiff3,
    luma,
    motion,
    onset,
    lumaStd: new Array(n).fill(0.25),
    sat: new Array(n).fill(0.5),
    vignette: new Array(n).fill(0.1),
  };
}

describe('style matching', () => {
  it('finds hard cuts, flashes and fades', () => {
    const edits = [
      { t: 2, kind: 'cut' as const },
      { t: 4.5, kind: 'cut' as const },
      { t: 7, kind: 'flash' as const },
      { t: 10, kind: 'fade' as const },
      { t: 13, kind: 'cut' as const },
    ];
    const cuts = detectCuts(fakeMontage(16, edits));
    expect(cuts.map((c) => c.kind)).toEqual(['cut', 'cut', 'flash', 'fade', 'cut']);
    cuts.forEach((c, i) => expect(Math.abs(c.t - edits[i].t)).toBeLessThan(0.15));
  });

  it('finds jump cuts between similar-looking shots (same map, same colours)', () => {
    const f = fakeMontage(10, []);
    f.motion = f.motion.map(() => 9);
    f.motion[3 * VR] = 40;
    f.motion[6 * VR] = 35;
    expect(detectCuts(f).map((c) => c.t)).toEqual([3, 6]);
  });

  it('ignores fast but steady camera movement', () => {
    const f = fakeMontage(10, []);
    f.motion = f.motion.map((_, i) => 30 + (i % 3) * 4);
    expect(detectCuts(f)).toHaveLength(0);
  });

  it('ignores ordinary in-game motion', () => {
    const f = fakeMontage(10, []);
    f.motion = f.motion.map((_, i) => 6 + (i % 7)); // camera movement, no histogram jump
    expect(detectCuts(f)).toHaveLength(0);
  });

  it('scores cuts that land on music hits above chance', () => {
    const onBeat = Array.from({ length: 20 }, (_, i) => 1 + i * 1.0);
    const offBeat = onBeat.map((t) => t + 0.25);
    const onset = Array.from({ length: 30 * AR }, (_, i) => ((i / AR) % 0.5 < 0.02 ? 1 : 0.05));
    expect(beatSyncScore(onBeat, onset, AR, VR, 30)).toBeGreaterThan(0.7);
    expect(beatSyncScore(offBeat, onset, AR, VR, 30)).toBeLessThan(0.2);
  });

  it('extracts pacing that speeds up towards the end', () => {
    const edits: { t: number; kind: 'cut' }[] = [];
    for (let t = 3; t < 30; t += 3) edits.push({ t, kind: 'cut' }); // slow first half
    for (let t = 31; t < 59; t += 1) edits.push({ t, kind: 'cut' }); // fast second half
    const s = extractStyle(fakeMontage(60, edits), 'ref');
    expect(s.pacing[0]).toBeGreaterThan(s.pacing[4] * 2);
    expect(s.cutsPerMinute).toBeGreaterThan(30);
    expect(s.transitions.cut).toBe(1);
    expect(s.color?.saturation).toBeCloseTo(0.5);
  });

  it('colour-matches footage towards the reference look', () => {
    const style = { ...BUILTIN_STYLES[0], filters: undefined, color: { luma: 0.5, contrast: 0.26, saturation: 0.6, vignette: 0.15 } } as MontageStyle;
    const f = styleFilters(style, { luma: 0.4, contrast: 0.2, saturation: 0.4, vignette: 0.02 });
    expect(f.saturation).toBeCloseTo(1.5 ** 0.8, 1);
    expect(f.contrast).toBeGreaterThan(1);
    expect(f.brightness).toBeGreaterThan(1);
    expect(f.vignette).toBeGreaterThan(0.3);
    expect(styleFilters(BUILTIN_STYLES[1])).toEqual(BUILTIN_STYLES[1].filters);
  });

  it('mixes transitions in the measured proportions', () => {
    const next = transitionPicker({ cut: 0.5, flash: 0.25, fade: 0.25 });
    const picks = Array.from({ length: 20 }, next);
    expect(picks.filter((k) => k === 'none')).toHaveLength(10);
    expect(picks.filter((k) => k === 'flash')).toHaveLength(5);
    expect(picks.filter((k) => k === 'fade')).toHaveLength(5);
  });
});

describe('style montage builder', () => {
  const asset: Asset = {
    id: 'g1', name: 'match.mp4', kind: 'video', mime: 'video/mp4', size: 1, duration: 120, width: 1920, height: 1080, fps: 60, hasAudio: true, role: 'gameplay',
    analysis: {
      version: 1, rate: 10, loudness: [], onset: [], motion: [], killSignal: [], action: [], thumbnailTimes: [], game: 'valorant', analyzedAt: 0,
      kills: [12, 14.5, 17, 40, 70, 71.2],
      color: { luma: 0.4, contrast: 0.2, saturation: 0.35, vignette: 0.02 },
      highlights: [
        { id: 'h1', start: 8, end: 19.5, kills: 3, label: '3K', score: 0.9, peak: 17 },
        { id: 'h2', start: 36, end: 42.5, kills: 1, label: 'Kill', score: 0.6, peak: 40 },
        { id: 'h3', start: 66, end: 73.7, kills: 2, label: '2K', score: 0.75, peak: 71.2 },
      ],
    },
  };
  const music: Asset = { id: 'm1', name: 'beat.mp3', kind: 'audio', mime: 'audio/mpeg', size: 1, duration: 200, width: 0, height: 0, fps: 0, hasAudio: true, role: 'music', analysis: { ...asset.analysis!, highlights: [], kills: [], bpm: 120, beats: Array.from({ length: 400 }, (_, i) => i * 0.5) } };
  const refs = asset.analysis!.highlights.map((highlight) => ({ asset, highlight }));
  const base = newProject('x');
  base.assets = [asset, music];
  const opts = { ...DEFAULT_MONTAGE, name: 'm', width: 1920, height: 1080, fps: 60, targetLength: 0, order: 'chronological' as const, slowmoFinale: false };

  it('cuts a play into one short shot per kill for fast styles', () => {
    const shots = planShots(refs[0], 1.6);
    expect(shots).toHaveLength(3);
    shots.forEach((s) => {
      expect(s.out - s.in).toBeCloseTo(1.6, 1);
      expect((s.kills[0] - s.in) / (s.out - s.in)).toBeCloseTo(0.7, 1);
    });
    expect(planShots(refs[0], 20)).toHaveLength(1);
  });

  it('builds a hype montage: short shots, cuts on the beat, mixed transitions, matched colour', () => {
    const style = { ...BUILTIN_STYLES[0], filters: undefined, color: { luma: 0.45, contrast: 0.24, saturation: 0.55, vignette: 0.1 } } as MontageStyle;
    const p = buildMontage(base, refs, { ...opts, style, transition: 'match', colorPreset: 'match', music, beatSync: true });
    const clips = p.tracks.find((t) => t.kind === 'video')!.clips as MediaClip[];
    expect(clips.length).toBe(5); // one shot per kill; kills 1.2 s apart (70, 71.2) share a shot
    for (const c of clips) {
      expect(c.duration).toBeLessThan(3.2);
      const end = c.start + c.duration;
      expect(Math.abs(end / 0.5 - Math.round(end / 0.5))).toBeLessThan(0.02); // every cut on a beat
    }
    const kinds = clips.slice(1).map((c) => c.transitionIn.kind);
    expect(kinds).toContain('flash');
    expect(kinds).toContain('none');
    expect(clips[0].filters.saturation).toBeGreaterThan(1.25);
    // kills still land inside their shots
    for (const k of asset.analysis!.kills) expect(clips.some((c) => k >= c.in && k < c.in + c.duration * c.speed)).toBe(true);
  });

  it('keeps the slow-mo finale when cuts are snapped to the beat', () => {
    const style = { ...BUILTIN_STYLES[0], shotMedian: 1, pacing: [1, 1, 1, 1, 1] } as MontageStyle;
    const p = buildMontage(base, refs, { ...opts, style, transition: 'match', music, beatSync: true, slowmoFinale: true, order: 'best-last' });
    const clips = p.tracks.find((t) => t.kind === 'video')!.clips as MediaClip[];
    expect(clips.some((c) => c.speed < 1)).toBe(true);
  });

  it('keeps whole plays without a style (unchanged behaviour)', () => {
    const p = buildMontage(base, refs, { ...opts, beatSync: false });
    const clips = p.tracks.find((t) => t.kind === 'video')!.clips as MediaClip[];
    expect(clips).toHaveLength(3);
    expect(clips[0].duration).toBeCloseTo(11.5);
  });
});
