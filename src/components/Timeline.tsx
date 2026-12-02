import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AudioLines, Copy, Eye, EyeOff, Film, Lock, Magnet, MapPin, Maximize2, Plus, Scissors, Trash2, Type, Unlock, Volume2, VolumeX, Layers, ChevronUp, ChevronDown, X,
} from 'lucide-react';
import { useEditor } from '../store/editor';
import type { Asset, Clip, MediaClip, Project, Track, TrackKind } from '../types';
import { WAVEFORM_RATE, clipEnd } from '../types';
import { canHost, createMediaClip, findClip, projectDuration, snapTime, trimClip } from '../store/timelineOps';
import { formatTime } from '../lib/util';

const RULER_H = 26;
const TRACK_H = 52;
const HEADER_W = 150;
export const ASSET_MIME = 'application/x-clutchcut-asset';

const trackIcon: Record<TrackKind, typeof Film> = { video: Film, overlay: Layers, audio: AudioLines, text: Type };

export function Timeline() {
  const project = useEditor((s) => s.project);
  const pxPerSec = useEditor((s) => s.pxPerSec);
  const selection = useEditor((s) => s.selection);
  const [snap, setSnap] = useState(true);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [dropTrack, setDropTrack] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 800 });
  const duration = projectDuration(project);
  const contentW = Math.max(viewport.width, (duration + 30) * pxPerSec);
  const st = useEditor.getState;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewport({ left: el.scrollLeft, width: el.clientWidth - HEADER_W });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, []);

  // ctrl/cmd + wheel zooms around the cursor
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const s = st();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left - HEADER_W + el.scrollLeft;
      const tAtCursor = x / s.pxPerSec;
      const next = Math.max(2, Math.min(400, s.pxPerSec * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      s.setZoom(next);
      requestAnimationFrame(() => (el.scrollLeft = tAtCursor * next - (e.clientX - rect.left - HEADER_W)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [st]);

  // follow the playhead while playing
  useEffect(
    () =>
      useEditor.subscribe((s) => {
        const el = scrollRef.current;
        if (!el || !s.playing) return;
        const x = s.currentTime * s.pxPerSec;
        const vw = el.clientWidth - HEADER_W;
        if (x > el.scrollLeft + vw - 40 || x < el.scrollLeft) el.scrollLeft = x - 60;
      }),
    [],
  );

  const timeFromClientX = useCallback(
    (clientX: number) => {
      const el = scrollRef.current!;
      const rect = el.getBoundingClientRect();
      return Math.max(0, (clientX - rect.left - HEADER_W + el.scrollLeft) / st().pxPerSec);
    },
    [st],
  );

  const scrub = (e: React.PointerEvent) => {
    const s = st();
    s.setPlaying(false);
    s.setTime(timeFromClientX(e.clientX));
    const move = (ev: PointerEvent) => st().setTime(timeFromClientX(ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const fit = () => {
    const el = scrollRef.current;
    if (!el || duration <= 0) return;
    st().setZoom(((el.clientWidth - HEADER_W - 40) / duration) | 0 || 2);
    el.scrollLeft = 0;
  };

  const trackIndexAtY = (clientY: number) => {
    const el = scrollRef.current!;
    const rect = el.getBoundingClientRect();
    const y = clientY - rect.top + el.scrollTop - RULER_H;
    return Math.floor(y / TRACK_H);
  };

  // --------------- clip dragging ---------------
  const onClipPointerDown = (e: React.PointerEvent, clip: Clip, track: Track, mode: 'move' | 'trim-l' | 'trim-r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const s = st();
    if (track.locked) return;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!s.selection.includes(clip.id) || additive) s.select([clip.id], additive);
    const ids = mode === 'move' ? (st().selection.includes(clip.id) ? st().selection : [clip.id]) : [clip.id];
    const startX = e.clientX;
    const origin = new Map(ids.map((id) => [id, structuredClone(findClip(s.project, id)!.clip)]));
    const assets = new Map(s.project.assets.map((a) => [a.id, a]));
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / st().pxPerSec;
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      if (!moved) {
        st().checkpoint();
        moved = true;
      }
      const thr = 8 / st().pxPerSec;
      const p = st().project;
      if (mode === 'move') {
        const o = origin.get(clip.id)!;
        let ns = Math.max(0, o.start + dx);
        if (snap) {
          const a = snapTime(p, ns, thr, ids, [st().currentTime]);
          const b = snapTime(p, ns + o.duration, thr, ids, [st().currentTime]) - o.duration;
          if (a !== ns) ns = a;
          else if (Math.abs(b - ns) < thr) ns = b;
          setSnapLine(ns !== o.start + dx ? (a === ns ? ns : ns + o.duration) : null);
        }
        const delta = ns - o.start;
        st().edit(
          (d) => {
            for (const id of ids) {
              const f = findClip(d as Project, id);
              const oc = origin.get(id)!;
              if (f) f.clip.start = Math.max(0, oc.start + delta);
            }
          },
          { skipHistory: true },
        );
        const ti = trackIndexAtY(ev.clientY);
        setDropTrack(p.tracks[ti]?.id ?? null);
      } else {
        const o = origin.get(clip.id)!;
        const edgeT = mode === 'trim-l' ? o.start + dx : clipEnd(o) + dx;
        const snapped = snap ? snapTime(p, edgeT, thr, [clip.id], [st().currentTime]) : edgeT;
        setSnapLine(snapped !== edgeT ? snapped : null);
        st().updateClip(
          clip.id,
          (c) => {
            Object.assign(c, structuredClone(o));
            trimClip(c as Clip, mode === 'trim-l' ? 'start' : 'end', snapped, o.type === 'media' ? assets.get(o.assetId) : undefined);
          },
          { skipHistory: true },
        );
      }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSnapLine(null);
      setDropTrack(null);
      if (!moved) {
        if (!additive && mode === 'move') st().select([clip.id]);
        return;
      }
      if (mode === 'move') {
        const p = st().project;
        const target = p.tracks[trackIndexAtY(ev.clientY)];
        // resolve overlaps (and track changes) on drop
        st().edit(
          (d) => {
            for (const id of ids) {
              const f = findClip(d as Project, id);
              if (!f) continue;
              const tgt = ids.length === 1 && target && target.id !== f.track.id ? d.tracks.find((t) => t.id === target.id) : f.track;
              const asset = f.clip.type === 'media' ? (d.assets.find((a) => a.id === (f.clip as MediaClip).assetId) as Asset) : undefined;
              const dest = tgt && !tgt.locked && canHost(tgt as Track, f.clip as Clip, asset) ? tgt : f.track;
              f.track.clips.splice(f.index, 1);
              const others = dest.clips;
              let start = f.clip.start;
              for (let guard = 0; guard < 200; guard++) {
                const hit = others.find((c) => start < clipEnd(c) - 1e-6 && start + f.clip.duration > c.start + 1e-6);
                if (!hit) break;
                start = clipEnd(hit);
              }
              f.clip.start = start;
              dest.clips.push(f.clip);
              dest.clips.sort((a, b) => a.start - b.start);
            }
          },
          { skipHistory: true },
        );
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // --------------- drop from media bin ---------------
  const onLaneDrop = (e: React.DragEvent, track: Track) => {
    const assetId = e.dataTransfer.getData(ASSET_MIME);
    setDropTrack(null);
    if (!assetId) return;
    e.preventDefault();
    const s = st();
    const asset = s.project.assets.find((a) => a.id === assetId);
    if (!asset) return;
    const t = timeFromClientX(e.clientX);
    const clip = createMediaClip(asset, t);
    let target: Track | undefined = track;
    if (!canHost(track, clip, asset)) target = s.project.tracks.find((tr) => canHost(tr, clip, asset));
    if (!target) target = s.project.tracks.find((tr) => tr.id === s.addTrack(asset.kind === 'audio' ? 'audio' : 'video'));
    if (target) {
      s.addClip(target.id, clip);
      s.select([clip.id]);
    }
  };

  const playheadX = useEditor((s) => s.currentTime) * pxPerSec;

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <button className="icon" title="Split at playhead (S)" onClick={() => st().splitAtPlayhead()}><Scissors size={16} /></button>
        <button className="icon" title="Delete (Del)" disabled={!selection.length} onClick={() => st().removeClips(selection)}><Trash2 size={16} /></button>
        <button className="small ghost" title="Ripple delete: remove and close the gap (Shift+Del)" disabled={!selection.length} onClick={() => st().removeClips(selection, true)}>Ripple delete</button>
        <button className="icon" title="Duplicate (Ctrl+D)" disabled={!selection.length} onClick={() => st().duplicateClips(selection)}><Copy size={16} /></button>
        <span className="sep" />
        <button className="icon" title="Add marker (M)" onClick={() => st().addMarker(st().currentTime)}><MapPin size={16} /></button>
        <button className={`icon ${snap ? 'active' : ''}`} title="Snapping" onClick={() => setSnap(!snap)}><Magnet size={16} /></button>
        <span className="sep" />
        <AddTrackMenu />
        <span className="spacer" style={{ flex: 1 }} />
        <span className="muted" style={{ fontSize: 11 }}>{formatTime(duration, false)} total</span>
        <span className="sep" />
        <input type="range" min={2} max={400} step={1} value={pxPerSec} onChange={(e) => st().setZoom(+e.target.value)} title="Zoom (Ctrl + scroll)" />
        <button className="icon" title="Zoom to fit" onClick={fit}><Maximize2 size={15} /></button>
      </div>
      <div className="tl-scroll" ref={scrollRef} onDragOver={(e) => e.dataTransfer.types.includes(ASSET_MIME) && e.preventDefault()}>
        <div className="tl-content" style={{ width: HEADER_W + contentW }}>
          <div className="tl-row ruler-row">
            <div className="tl-header corner">
              <span className="muted" style={{ fontSize: 11 }}>{project.tracks.length} tracks</span>
            </div>
            <div className="ruler" style={{ width: contentW }} onPointerDown={scrub}>
              <Ruler pxPerSec={pxPerSec} left={viewport.left} width={viewport.width} />
              {project.markers.map((m) => (
                <div key={m.id} className="marker" style={{ left: m.time * pxPerSec, ['--c' as string]: m.color }} title={`${m.label} — double-click to remove`} onPointerDown={(e) => { e.stopPropagation(); st().setTime(m.time); }} onDoubleClick={() => st().removeMarker(m.id)} />
              ))}
            </div>
          </div>
          {project.tracks.map((track, i) => (
            <div key={track.id} className="tl-row">
              <TrackHeader track={track} index={i} count={project.tracks.length} />
              <div
                className={`tl-track k-${track.kind} ${dropTrack === track.id ? 'drop' : ''}`}
                style={{ width: contentW }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  st().select([]);
                  scrub(e);
                }}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes(ASSET_MIME)) return;
                  e.preventDefault();
                  if (dropTrack !== track.id) setDropTrack(track.id);
                }}
                onDragLeave={() => setDropTrack(null)}
                onDrop={(e) => onLaneDrop(e, track)}
              >
                {track.clips.map((c) => {
                  const x = c.start * pxPerSec;
                  const w = c.duration * pxPerSec;
                  if (x + w < viewport.left - 200 || x > viewport.left + viewport.width + 200) return null;
                  return <ClipView key={c.id} clip={c} track={track} pxPerSec={pxPerSec} selected={selection.includes(c.id)} onPointerDown={onClipPointerDown} />;
                })}
              </div>
            </div>
          ))}
          {project.markers.map((m) => (
            m.time * pxPerSec >= viewport.left && <div key={m.id} className="marker-line" style={{ left: HEADER_W + m.time * pxPerSec, background: m.color }} />
          ))}
          {snapLine !== null && <div className="snap-line" style={{ left: HEADER_W + snapLine * pxPerSec }} />}
          {playheadX >= viewport.left - 1 && <div className="playhead" style={{ left: HEADER_W + playheadX }} />}
        </div>
      </div>
    </div>
  );
}

function AddTrackMenu() {
  const [open, setOpen] = useState(false);
  const add = (k: TrackKind) => {
    useEditor.getState().addTrack(k);
    setOpen(false);
  };
  return (
    <div style={{ position: 'relative' }}>
      <button className="small ghost" onClick={() => setOpen(!open)}><Plus size={14} /> Track</button>
      {open && (
        <div style={{ position: 'absolute', top: 30, left: 0, zIndex: 20, background: 'var(--panel-2)', border: '1px solid var(--border)', borderRadius: 8, padding: 4, display: 'flex', flexDirection: 'column', minWidth: 160 }} onMouseLeave={() => setOpen(false)}>
          <button className="ghost" onClick={() => add('video')}><Film size={14} /> Video track</button>
          <button className="ghost" onClick={() => add('overlay')}><Layers size={14} /> Overlay / facecam</button>
          <button className="ghost" onClick={() => add('text')}><Type size={14} /> Text track</button>
          <button className="ghost" onClick={() => add('audio')}><AudioLines size={14} /> Audio track</button>
        </div>
      )}
    </div>
  );
}

function TrackHeader({ track, index, count }: { track: Track; index: number; count: number }) {
  const s = useEditor.getState;
  const Icon = trackIcon[track.kind];
  return (
    <div className="tl-header">
      <span className="tname" title={track.name}>
        <Icon size={13} /> {track.name}
      </span>
      {track.kind !== 'text' && (
        <button className={`icon ${track.muted ? 'on' : ''}`} title={track.muted ? 'Unmute' : 'Mute'} onClick={() => s().updateTrack(track.id, { muted: !track.muted })}>
          {track.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </button>
      )}
      {track.kind !== 'audio' && (
        <button className={`icon ${track.hidden ? 'on' : ''}`} title={track.hidden ? 'Show' : 'Hide'} onClick={() => s().updateTrack(track.id, { hidden: !track.hidden })}>
          {track.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      )}
      <button className={`icon ${track.locked ? 'on' : ''}`} title={track.locked ? 'Unlock' : 'Lock'} onClick={() => s().updateTrack(track.id, { locked: !track.locked })}>
        {track.locked ? <Lock size={13} /> : <Unlock size={13} />}
      </button>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <button className="icon" style={{ padding: 0 }} disabled={index === 0} title="Move layer up" onClick={() => s().moveTrack(track.id, -1)}><ChevronUp size={11} /></button>
        <button className="icon" style={{ padding: 0 }} disabled={index === count - 1} title="Move layer down" onClick={() => s().moveTrack(track.id, 1)}><ChevronDown size={11} /></button>
      </div>
      {track.clips.length === 0 && (
        <button className="icon" title="Remove empty track" onClick={() => s().removeTrack(track.id)}><X size={12} /></button>
      )}
    </div>
  );
}

const ClipView = memo(function ClipView({
  clip, track, pxPerSec, selected, onPointerDown,
}: {
  clip: Clip;
  track: Track;
  pxPerSec: number;
  selected: boolean;
  onPointerDown: (e: React.PointerEvent, clip: Clip, track: Track, mode: 'move' | 'trim-l' | 'trim-r') => void;
}) {
  const asset = useEditor((s) => (clip.type === 'media' ? s.project.assets.find((a) => a.id === clip.assetId) : undefined));
  const w = Math.max(2, clip.duration * pxPerSec);
  const cls = clip.type === 'media' ? `media ${track.kind === 'overlay' ? 'overlay' : ''} ${asset?.kind === 'audio' ? 'audio' : ''}` : `text ${clip.preset === 'caption' ? 'caption' : ''}`;
  const label = clip.type === 'media' ? (clip.label ? `${clip.label} · ` : '') + (asset?.name ?? 'Missing media') : clip.text;
  return (
    <div className={`clip ${cls} ${selected ? 'selected' : ''}`} style={{ left: clip.start * pxPerSec, width: w }} onPointerDown={(e) => onPointerDown(e, clip, track, 'move')} title={label}>
      {clip.type === 'media' && asset?.thumbnail && asset.kind !== 'audio' && <div className="film" style={{ backgroundImage: `url(${asset.thumbnail})` }} />}
      {clip.type === 'media' && asset?.waveform && <Waveform clip={clip} asset={asset} width={w} />}
      {clip.type === 'media' && clip.transitionIn.kind !== 'none' && <div className="tr-in" style={{ width: Math.min(w, clip.transitionIn.duration * pxPerSec) }} />}
      <div className="clip-label">
        {clip.type === 'media' && clip.speed !== 1 && <span className="tag yellow">{clip.speed}×</span>}
        {label}
      </div>
      {clip.type === 'media' && clip.zooms.map((z) => <div key={z.id} className="zoom-dot" style={{ left: z.at * pxPerSec }} title={`Zoom ${z.scale}×`} />)}
      <div className="trim l" onPointerDown={(e) => onPointerDown(e, clip, track, 'trim-l')} />
      <div className="trim r" onPointerDown={(e) => onPointerDown(e, clip, track, 'trim-r')} />
    </div>
  );
});

function Waveform({ clip, asset, width }: { clip: MediaClip; asset: Asset; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !asset.waveform) return;
    const W = Math.min(4000, Math.ceil(width));
    const H = 28;
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = asset.kind === 'audio' ? 'rgba(46,230,197,.85)' : 'rgba(180,200,255,.55)';
    const wf = asset.waveform;
    const srcLen = clip.duration * clip.speed;
    for (let x = 0; x < W; x++) {
      const s0 = clip.in + (x / W) * srcLen;
      const s1 = clip.in + ((x + 1) / W) * srcLen;
      let peak = 0;
      for (let i = Math.floor(s0 * WAVEFORM_RATE); i <= Math.floor(s1 * WAVEFORM_RATE); i++) peak = Math.max(peak, wf[i] ?? 0);
      const h = Math.max(1, peak * H * clip.volume);
      ctx.fillRect(x, H - h, 1, h);
    }
  }, [asset.waveform, asset.kind, clip.in, clip.duration, clip.speed, clip.volume, width]);
  return <canvas ref={ref} className="wave" />;
}

function Ruler({ pxPerSec, left, width }: { pxPerSec: number; left: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.max(1, width * dpr);
    c.height = RULER_H * dpr;
    c.style.width = `${width}px`;
    c.style.height = `${RULER_H}px`;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, RULER_H);
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const major = steps.find((s) => s * pxPerSec >= 80) ?? 600;
    const minor = major / (major >= 1 ? 5 : 2);
    ctx.fillStyle = '#8b93a7';
    ctx.strokeStyle = '#3a4258';
    ctx.font = '10px Inter, sans-serif';
    const perMajor = Math.round(major / minor);
    for (let i = Math.floor(left / pxPerSec / minor); i * minor * pxPerSec < left + width; i++) {
      const t = Math.round(i * minor * 1000) / 1000;
      const x = Math.round(t * pxPerSec - left) + 0.5;
      const isMajor = i % perMajor === 0;
      ctx.beginPath();
      ctx.moveTo(x, isMajor ? 12 : 19);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      if (isMajor) ctx.fillText(formatTime(t, major < 1), x + 3, 10);
    }
  }, [pxPerSec, left, width]);
  return <canvas ref={ref} style={{ position: 'absolute', left, top: 0, pointerEvents: 'none' }} />;
}
