import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Camera, ChevronFirst, ChevronLast, Pause, Play, StepBack, StepForward } from 'lucide-react';
import { useEditor } from '../store/editor';
import { playback } from '../engine/playback';
import { clipRect, renderFrame } from '../engine/compositor';
import { projectDuration, findClip } from '../store/timelineOps';
import { clipEnd, type MediaClip, type TextClip } from '../types';
import { downloadBlob, formatTime, safeFilename } from '../lib/util';

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 640, h: 360 });
  const settings = useEditor((s) => s.project.settings);
  const playing = useEditor((s) => s.playing);
  const currentTime = useEditor((s) => s.currentTime);
  const project = useEditor((s) => s.project);
  const files = useEditor((s) => s.files);
  const missing = project.assets.filter((a) => !files[a.id]);
  const duration = projectDuration(project);

  // fit stage into the available area
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const aw = r.width - 24;
      const ah = r.height - 24;
      const ar = settings.width / settings.height;
      const w = Math.max(100, Math.min(aw, ah * ar));
      setBox({ w, h: w / ar });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [settings.width, settings.height]);

  // render + playback loop
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const s = useEditor.getState();
      let t = s.currentTime;
      if (s.playing) {
        const end = projectDuration(s.project);
        t += dt;
        if (t >= end) {
          t = end;
          useEditor.setState({ playing: false, currentTime: end });
        } else useEditor.setState({ currentTime: t });
      }
      playback.setFiles(s.files);
      playback.sync(s.project, t, s.playing);
      const c = canvasRef.current;
      if (!c) return;
      const { width: W, height: H } = s.project.settings;
      const scale = Math.min(1, (c.clientWidth * devicePixelRatio) / W) || 0.5;
      const cw = Math.round(W * scale);
      const ch = Math.round(H * scale);
      if (c.width !== cw || c.height !== ch) {
        c.width = cw;
        c.height = ch;
      }
      const ctx = c.getContext('2d')!;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      renderFrame(ctx, s.project, t, playback.provider);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      playback.pauseAll();
    };
  }, []);

  const s = useEditor.getState;
  const togglePlay = () => {
    const st = s();
    if (!st.playing && st.currentTime >= duration - 0.01) st.setTime(0);
    st.setPlaying(!st.playing);
  };
  const step = (d: number) => {
    s().setPlaying(false);
    s().setTime(s().currentTime + d);
  };
  const snapshot = () => {
    canvasRef.current?.toBlob((b) => b && downloadBlob(b, `${safeFilename(project.name)}_${formatTime(currentTime).replace(/[:.]/g, '-')}.png`));
  };

  return (
    <div className="center">
      <div className="preview-wrap" ref={wrapRef}>
        {missing.length > 0 && (
          <div className="missing-banner">
            {missing.length} media file{missing.length > 1 ? 's are' : ' is'} missing — re-import in the Media tab to relink.
          </div>
        )}
        <div className="preview-stage" style={{ width: box.w, height: box.h }}>
          <canvas ref={canvasRef} />
          <SelectionOverlay w={box.w} h={box.h} />
        </div>
      </div>
      <div className="transport">
        <div className="left-tools">
          <span className="tag">{settings.width}×{settings.height} · {settings.fps}fps</span>
        </div>
        <button className="icon" onClick={() => s().setTime(0)} title="Go to start (Home)"><ChevronFirst size={18} /></button>
        <button className="icon" onClick={() => step(-1 / settings.fps)} title="Previous frame (←)"><StepBack size={18} /></button>
        <button className="play-btn" onClick={togglePlay} title="Play / pause (Space)">{playing ? <Pause size={18} /> : <Play size={18} />}</button>
        <button className="icon" onClick={() => step(1 / settings.fps)} title="Next frame (→)"><StepForward size={18} /></button>
        <button className="icon" onClick={() => s().setTime(duration)} title="Go to end (End)"><ChevronLast size={18} /></button>
        <div className="tc"><b>{formatTime(currentTime)}</b> / {formatTime(duration)}</div>
        <div className="right-tools">
          <button className="icon" onClick={snapshot} title="Save this frame as PNG"><Camera size={17} /></button>
        </div>
      </div>
    </div>
  );
}

/** Drag/scale handles for the selected clip directly on the preview. */
function SelectionOverlay({ w, h }: { w: number; h: number }) {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const t = useEditor((s) => s.currentTime);
  if (selection.length !== 1) return <div className="preview-overlay" style={{ pointerEvents: 'none' }} />;
  const f = findClip(project, selection[0]);
  if (!f || t < f.clip.start || t >= clipEnd(f.clip) || f.track.kind === 'audio') return <div className="preview-overlay" style={{ pointerEvents: 'none' }} />;
  const { width: W, height: H } = project.settings;
  const k = w / W;

  if (f.clip.type === 'media') {
    const clip = f.clip as MediaClip;
    const asset = project.assets.find((a) => a.id === clip.assetId);
    if (!asset || asset.kind === 'audio') return null;
    const r = clipRect(clip, asset, W, H);
    const startDrag = (e: React.PointerEvent, mode: 'move' | 'scale') => {
      e.preventDefault();
      e.stopPropagation();
      const st = useEditor.getState();
      st.checkpoint();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const tr0 = { ...clip.transform };
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - x0) / w;
        const dy = (ev.clientY - y0) / h;
        st.updateClip(
          clip.id,
          (c) => {
            const m = c as MediaClip;
            if (mode === 'move') {
              m.transform.x = Math.round((tr0.x + dx) * 1000) / 1000;
              m.transform.y = Math.round((tr0.y + dy) * 1000) / 1000;
            } else {
              const grow = 1 + (dx + dy) * 1.2;
              m.transform.scale = Math.max(0.05, Math.round(tr0.scale * grow * 1000) / 1000);
            }
          },
          { skipHistory: true },
        );
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    return (
      <div className="preview-overlay" style={{ pointerEvents: 'none', overflow: 'hidden' }}>
        <div className="sel" style={{ left: r.x * k, top: r.y * k, width: r.w * k, height: r.h * k, pointerEvents: 'auto', borderRadius: clip.mask === 'circle' ? '50%' : 0 }} onPointerDown={(e) => startDrag(e, 'move')}>
          <div className="h" onPointerDown={(e) => startDrag(e, 'scale')} />
        </div>
      </div>
    );
  }

  const tc = f.clip as TextClip;
  const size = (tc.style.size * Math.min(W, H)) / 1080;
  const bw = Math.min(W * 0.9, size * Math.max(3, Math.min(tc.text.length, 24)) * 0.55);
  const bh = size * 1.3;
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const st = useEditor.getState();
    st.checkpoint();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const p0 = { x: tc.x, y: tc.y };
    const move = (ev: PointerEvent) => {
      st.updateClip(tc.id, { x: Math.round((p0.x + (ev.clientX - x0) / w) * 1000) / 1000, y: Math.round((p0.y + (ev.clientY - y0) / h) * 1000) / 1000 } as Partial<TextClip>, { skipHistory: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="preview-overlay" style={{ pointerEvents: 'none' }}>
      <div className="sel" style={{ left: (tc.x * W - bw / 2) * k, top: (tc.y * H - bh / 2) * k, width: bw * k, height: bh * k, pointerEvents: 'auto', borderStyle: 'dashed' }} onPointerDown={startDrag} />
    </div>
  );
}
