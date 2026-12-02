import { describe, expect, it } from 'vitest';
import { buildHighlights, detectPeaks, estimateBeats, findKillEvents, fuseAction, keepSegments, onsetFromLevel, resampleMax, snapToBeat } from '../src/ai/dsp';
import { captionsToSrt, wordsToCaptionClips } from '../src/ai/captions';
import { createMediaClip, newProject } from '../src/store/timelineOps';
import type { Asset } from '../src/types';

const R = 10;
function series(seconds: number, fn: (t: number) => number) {
  return Array.from({ length: seconds * R }, (_, i) => fn(i / R));
}

describe('dsp', () => {
  it('detects separated peaks', () => {
    const p = detectPeaks([0, 1, 0, 0.9, 0, 0, 0, 0.8, 0], 0.5, 3);
    expect(p.map((x) => x.index)).toEqual([1, 7]);
  });

  it('resampleMax keeps spikes when downsampling', () => {
    const src = new Array(100).fill(0);
    src[57] = 1;
    const out = resampleMax(src, 100, 10, 10);
    expect(out[5]).toBe(1);
  });

  it('onsetFromLevel responds to sudden HUD pop-ups, not steady levels', () => {
    const level = series(20, (t) => (t > 10 && t < 11 ? 0.6 : 0.1));
    const on = onsetFromLevel(level, R);
    expect(Math.max(...on.slice(100, 110))).toBeGreaterThan(0.4);
    expect(Math.max(...on.slice(0, 90))).toBeLessThan(0.05);
  });

  it('finds kills at banner spikes and groups them into a multi-kill highlight', () => {
    const killTimes = [30, 32.5, 35, 90];
    const kill = series(120, (t) => (killTimes.some((k) => Math.abs(t - k) < 0.15) ? 1 : 0.02));
    const onset = series(120, (t) => (killTimes.some((k) => Math.abs(t - k) < 0.5) ? 0.9 : 0.1));
    const kills = findKillEvents(kill, onset, R, 0.5);
    expect(kills).toHaveLength(4);
    kills.forEach((k, i) => expect(Math.abs(k - killTimes[i])).toBeLessThan(0.3));
    const action = fuseAction({ rate: R, loudness: onset, onset, motion: onset, killSignal: kill });
    const hls = buildHighlights(kills, action, R, 120);
    const triple = hls.find((h) => h.kills === 3)!;
    expect(triple.label).toBe('3K');
    expect(triple.start).toBeLessThan(30);
    expect(triple.end).toBeGreaterThan(35);
    expect(hls.find((h) => h.kills === 1)?.label).toBe('Kill');
  });

  it('fires on the start of a held kill banner and counts a re-popping banner as a new kill', () => {
    // banner held for 0.9 s at 10 s; at 20 s it fades then pops again at 21.4 s (two kills)
    const kill = series(40, (t) => {
      if (t >= 10 && t < 10.9) return 0.8;
      if (t >= 20 && t < 21.4) return 0.8 * (1 - (t - 20) / 1.4);
      if (t >= 21.4 && t < 22.3) return 0.8;
      return 0.02;
    });
    const onset = series(40, (t) => ([10, 20, 21.4].some((k) => Math.abs(t - k) < 0.5) ? 0.9 : 0.1));
    const kills = findKillEvents(kill, onset, R, 0.5);
    expect(kills).toHaveLength(3);
    expect(Math.abs(kills[0] - 10)).toBeLessThan(0.15);
    expect(Math.abs(kills[2] - 21.4)).toBeLessThan(0.25);
  });

  it('labels five kills as ACE', () => {
    const hls = buildHighlights([10, 11, 12, 13, 14], new Array(300).fill(0.5), R, 30, { preRoll: 2, postRoll: 2, mergeGap: 6, maxHighlights: 10, includeNonKill: false });
    expect(hls[0].label).toBe('ACE');
  });

  it('keeps action segments and drops dead time', () => {
    const action = series(100, (t) => ((t > 20 && t < 30) || (t > 60 && t < 65) ? 0.9 : 0.05));
    const segs = keepSegments(action, R, 100, 0.25, 1, 4);
    expect(segs).toHaveLength(2);
    expect(segs[0].start).toBeLessThan(20);
    expect(segs[0].end).toBeGreaterThan(29);
  });

  it('estimates tempo from a click track', () => {
    const rate = 100;
    const bpm = 128;
    const period = 60 / bpm;
    const onset = Array.from({ length: rate * 30 }, (_, i) => {
      const t = i / rate;
      return (t % period) < 0.02 ? 1 : 0;
    });
    const r = estimateBeats(onset, rate, 30);
    expect(Math.abs(r.bpm - bpm)).toBeLessThan(3);
    expect(snapToBeat(period * 10 + 0.1, r.beats, 0.25)).toBeCloseTo(r.beats[10], 1);
  });
});

describe('captions', () => {
  const asset: Asset = { id: 'a', name: 'v.mp4', kind: 'video', mime: '', size: 1, duration: 60, width: 1920, height: 1080, fps: 60, hasAudio: true };
  it('groups words into phrases and maps to timeline time', () => {
    const clip = createMediaClip(asset, 5, { in: 10, duration: 20 });
    const words = [
      { text: 'nice', start: 11, end: 11.3 },
      { text: 'shot!', start: 11.3, end: 11.7 },
      { text: 'one', start: 14, end: 14.2 },
      { text: 'more', start: 14.2, end: 14.5 },
    ];
    const clips = wordsToCaptionClips(words, clip);
    expect(clips).toHaveLength(2);
    expect(clips[0].start).toBeCloseTo(6);
    expect(clips[0].words?.[1].text).toBe('shot!');
    const p = newProject('x');
    p.tracks[0].clips.push(...clips);
    expect(captionsToSrt(p)).toContain('00:00:06,000 --> ');
  });
});
