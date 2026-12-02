import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import type { Asset, MediaClip, Track } from '../src/types';
import { createMediaClip, createTextClip, findFreeStart, newProject, newTrack, projectDuration, rippleDeleteRange, setClipSpeed, snapTime, sourceTime, splitClip, trimClip } from '../src/store/timelineOps';

const asset: Asset = { id: 'a1', name: 'game.mp4', kind: 'video', mime: 'video/mp4', size: 1, duration: 100, width: 1920, height: 1080, fps: 60, hasAudio: true };

function trackWith(...clips: MediaClip[]): Track {
  const t = newTrack('video');
  t.clips.push(...clips);
  return t;
}

describe('timeline ops', () => {
  it('splits inside an immer draft (store edits)', () => {
    const c = createMediaClip(asset, 0, { in: 0, duration: 10 });
    const next = produce(trackWith(c), (d) => {
      splitClip(d as Track, c.id, 4);
    });
    expect(next.clips.map((x) => x.duration)).toEqual([4, 6]);
  });

  it('splits a clip and keeps source continuity', () => {
    const c = createMediaClip(asset, 10, { in: 20, duration: 10 });
    const t = trackWith(c);
    const right = splitClip(t, c.id, 14) as MediaClip;
    expect(t.clips).toHaveLength(2);
    expect(c.duration).toBeCloseTo(4);
    expect(right.start).toBeCloseTo(14);
    expect(right.in).toBeCloseTo(24);
    expect(right.duration).toBeCloseTo(6);
  });

  it('split respects speed', () => {
    const c = createMediaClip(asset, 0, { in: 10, duration: 10, speed: 0.5 });
    const t = trackWith(c);
    const right = splitClip(t, c.id, 4) as MediaClip;
    expect(right.in).toBeCloseTo(12); // 4s of timeline at 0.5x = 2s of source
  });

  it('moves zoom punches to the right half when splitting', () => {
    const c = createMediaClip(asset, 0, { duration: 10, zooms: [{ id: 'z', at: 7, duration: 0.5, scale: 1.2, focusX: 0.5, focusY: 0.5 }] });
    const t = trackWith(c);
    const right = splitClip(t, c.id, 5) as MediaClip;
    expect(c.zooms).toHaveLength(0);
    expect(right.zooms[0].at).toBeCloseTo(2);
  });

  it('does not split at the edges', () => {
    const c = createMediaClip(asset, 0, { duration: 5 });
    expect(splitClip(trackWith(c), c.id, 0)).toBeNull();
    expect(splitClip(trackWith(c), c.id, 5)).toBeNull();
  });

  it('finds a free slot without overlapping', () => {
    const t = trackWith(createMediaClip(asset, 0, { duration: 5 }), createMediaClip(asset, 5, { duration: 5 }));
    expect(findFreeStart(t, 2, 3)).toBeCloseTo(10);
    expect(findFreeStart(t, 20, 3)).toBeCloseTo(20);
  });

  it('ripple deletes a range across tracks', () => {
    const p = newProject('t');
    const video = p.tracks.find((t) => t.kind === 'video')!;
    video.clips.push(createMediaClip(asset, 0, { duration: 30 }));
    const text = p.tracks.find((t) => t.kind === 'text')!;
    text.clips.push(createTextClip('callout', 'ACE', 20, 2));
    rippleDeleteRange(p, 5, 15);
    expect(projectDuration(p)).toBeCloseTo(20);
    expect(video.clips).toHaveLength(2);
    expect((video.clips[1] as MediaClip).in).toBeCloseTo(15);
    expect(text.clips[0].start).toBeCloseTo(10);
  });

  it('trims within the source bounds', () => {
    const c = createMediaClip(asset, 10, { in: 5, duration: 10 });
    trimClip(c, 'start', 0, asset);
    expect(c.start).toBeCloseTo(5); // cannot go before source 0
    expect(c.in).toBeCloseTo(0);
    trimClip(c, 'end', 500, asset);
    expect(c.start + c.duration).toBeCloseTo(105);
  });

  it('changing speed keeps the same source range', () => {
    const c = createMediaClip(asset, 0, { duration: 4 });
    setClipSpeed(c, 0.5);
    expect(c.duration).toBeCloseTo(8);
    expect(sourceTime(c, 8)).toBeCloseTo(4);
  });

  it('snaps to clip edges', () => {
    const p = newProject('t');
    p.tracks[3].clips.push(createMediaClip(asset, 0, { duration: 10 }));
    expect(snapTime(p, 10.1, 0.25)).toBeCloseTo(10);
    expect(snapTime(p, 11, 0.25)).toBeCloseTo(11);
  });
});
