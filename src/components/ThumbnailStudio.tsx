import { useEffect, useRef, useState } from 'react';
import { Download, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useEditor } from '../store/editor';
import type { Project, TextClip, TextStyle } from '../types';
import { FONTS, TEXT_PRESETS } from '../lib/presets';
import { downloadBlob, formatTime, safeFilename, uid } from '../lib/util';
import { renderStill } from '../engine/exporter';
import { grabSourceFrame } from '../engine/media';
import { renderTextClip } from '../engine/text';
import { ColorInput, Modal, Section, Select, Slider, TextInput, Toggle, guard } from './ui';

const TW = 1280;
const TH = 720;

interface Layer {
  id: string;
  text: string;
  x: number;
  y: number;
  style: TextStyle;
}

const STICKERS = ['🔥', '💀', '😱', '🎯', '👑', '⚡', '❗', '➡️'];

/** Headline for the best play in the project, e.g. "INSANE ACE", "CLEAN 3K", "1V1 CLUTCH". */
function defaultHeadline(p: Project): string {
  const best = Math.max(0, ...p.assets.flatMap((a) => a.analysis?.highlights?.map((h) => h.kills) ?? []));
  if (best >= 5) return 'INSANE ACE';
  if (best === 4) return '4K CLUTCH';
  if (best === 3) return 'CLEAN 3K';
  if (best === 2) return 'DOUBLE KILL';
  return 'WATCH THIS';
}

export function ThumbnailStudio() {
  const project = useEditor((s) => s.project);
  const files = useEditor((s) => s.files);
  const t = useEditor((s) => s.currentTime);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [bg, setBg] = useState<HTMLCanvasElement | null>(null);
  const [cands, setCands] = useState<{ assetId: string; t: number; url: string }[]>([]);
  const [look, setLook] = useState({ brightness: 1.08, contrast: 1.15, saturation: 1.35, zoom: 1, panX: 0.5, panY: 0.5, vignette: 0.5, frame: true, frameColor: '#ff4655' });
  const [layers, setLayers] = useState<Layer[]>(() => [
    { id: uid(), text: defaultHeadline(project), x: 0.3, y: 0.78, style: { ...TEXT_PRESETS.callout.style, size: 190, glowColor: '#ff4655' } },
  ]);
  const [active, setActive] = useState<string | null>(null);
  const close = () => useEditor.getState().setUi({ showThumbnail: false });

  // background: current playhead frame
  const grabPlayhead = () => guard(async () => setBg(await renderStill(project, files, t, project.settings.width, project.settings.height, true)));
  useEffect(() => {
    void grabPlayhead();
    // AI-suggested frames from analysis
    (async () => {
      const out: typeof cands = [];
      for (const a of project.assets) {
        if (!a.analysis || !files[a.id]) continue;
        for (const time of a.analysis.thumbnailTimes.slice(0, 6)) {
          const c = await grabSourceFrame(files[a.id], time, 240).catch(() => null);
          if (c) out.push({ assetId: a.id, t: time, url: c.toDataURL('image/jpeg', 0.7) });
        }
      }
      setCands(out);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // draw
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.width = TW;
    c.height = TH;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, TW, TH);
    if (bg) {
      const s = Math.max(TW / bg.width, TH / bg.height) * look.zoom;
      const dw = bg.width * s;
      const dh = bg.height * s;
      ctx.filter = `brightness(${look.brightness}) contrast(${look.contrast}) saturate(${look.saturation})`;
      ctx.drawImage(bg, (TW - dw) * look.panX, (TH - dh) * look.panY, dw, dh);
      ctx.filter = 'none';
    }
    if (look.vignette > 0) {
      const g = ctx.createRadialGradient(TW / 2, TH / 2, TH * 0.3, TW / 2, TH / 2, TW * 0.65);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${look.vignette})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, TW, TH);
    }
    for (const l of layers) {
      const clip: TextClip = { id: l.id, type: 'text', start: 0, duration: 10, text: l.text, preset: 'plain', style: l.style, x: l.x, y: l.y, animation: 'none' };
      renderTextClip(ctx, clip, { local: 5, duration: 10, W: TW, H: TH });
    }
    if (look.frame) {
      ctx.strokeStyle = look.frameColor;
      ctx.lineWidth = 14;
      ctx.shadowColor = look.frameColor;
      ctx.shadowBlur = 20;
      ctx.strokeRect(7, 7, TW - 14, TH - 14);
      ctx.shadowBlur = 0;
    }
  }, [bg, look, layers]);

  useEffect(() => {
    void document.fonts.ready.then(() => setLayers((l) => [...l]));
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    let best: Layer | null = null;
    let bd = 0.15;
    for (const l of layers) {
      const d = Math.hypot((l.x - px) * 1.6, l.y - py);
      if (d < bd) {
        bd = d;
        best = l;
      }
    }
    if (!best) return setActive(null);
    setActive(best.id);
    const id = best.id;
    const off = { x: best.x - px, y: best.y - py };
    const move = (ev: PointerEvent) => {
      const nx = (ev.clientX - r.left) / r.width + off.x;
      const ny = (ev.clientY - r.top) / r.height + off.y;
      setLayers((ls) => ls.map((l) => (l.id === id ? { ...l, x: nx, y: ny } : l)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const sel = layers.find((l) => l.id === active);
  const updSel = (p: Partial<Layer> | Partial<TextStyle>, style = false) =>
    setLayers((ls) => ls.map((l) => (l.id === active ? (style ? { ...l, style: { ...l.style, ...(p as Partial<TextStyle>) } } : { ...l, ...(p as Partial<Layer>) }) : l)));

  const save = (type: 'png' | 'jpeg') =>
    canvasRef.current?.toBlob((b) => b && downloadBlob(b, `${safeFilename(project.name)}_thumbnail.${type === 'png' ? 'png' : 'jpg'}`), `image/${type}`, 0.92);

  return (
    <Modal title="Thumbnail studio (1280×720)" wide onClose={close} footer={<><button onClick={() => save('jpeg')}><Download size={14} /> JPG (under 2 MB)</button><button className="primary" onClick={() => save('png')}><Download size={14} /> PNG</button></>}>
      <div className="thumb-studio">
        <div>
          <canvas ref={canvasRef} onPointerDown={onPointerDown} />
          <div className="row" style={{ marginTop: 8, justifyContent: 'space-between' }}>
            <span className="muted" style={{ fontSize: 12 }}><Sparkles size={12} /> AI picks — sharp, colorful, action-packed frames:</span>
            <button className="small" onClick={grabPlayhead}>Use playhead frame ({formatTime(t, false)})</button>
          </div>
          <div className="thumb-cands">
            {cands.length === 0 && <span className="muted" style={{ fontSize: 12 }}>Analyze a recording in the AI tab to get suggested frames.</span>}
            {cands.map((c) => (
              <img key={`${c.assetId}-${c.t}`} src={c.url} title={formatTime(c.t, false)} onClick={() => guard(async () => setBg(await grabSourceFrame(files[c.assetId], c.t)))} />
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Section title="Text & stickers" right={<button className="small" onClick={() => { const l: Layer = { id: uid(), text: 'CLUTCH', x: 0.5, y: 0.5, style: { ...TEXT_PRESETS.callout.style, size: 150 } }; setLayers([...layers, l]); setActive(l.id); }}><Plus size={12} /> Text</button>}>
            <div className="chips">
              {STICKERS.map((s) => (
                <span key={s} className="chip" style={{ fontSize: 16 }} onClick={() => { const l: Layer = { id: uid(), text: s, x: 0.8, y: 0.3, style: { ...TEXT_PRESETS.plain.style, size: 200, stroke: 0 } }; setLayers([...layers, l]); setActive(l.id); }}>{s}</span>
              ))}
            </div>
            {sel ? (
              <>
                <TextInput value={sel.text} onChange={(v) => updSel({ text: v })} />
                <Select value={sel.style.font} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => updSel({ font: v }, true)} />
                <Slider label="Size" value={sel.style.size} min={40} max={400} step={1} onChange={(v) => updSel({ size: v }, true)} />
                <div className="grid2">
                  <ColorInput label="Fill" value={sel.style.color} onChange={(v) => updSel({ color: v }, true)} />
                  <ColorInput label="Glow" value={sel.style.glowColor} onChange={(v) => updSel({ glowColor: v }, true)} />
                  <ColorInput label="Outline" value={sel.style.strokeColor} onChange={(v) => updSel({ strokeColor: v }, true)} />
                  <Toggle label="Italic" checked={sel.style.italic} onChange={(v) => updSel({ italic: v }, true)} />
                </div>
                <div className="grid2">
                  <Slider label="Outline" value={sel.style.stroke} min={0} max={20} onChange={(v) => updSel({ stroke: v }, true)} />
                  <Slider label="Glow" value={sel.style.glow} min={0} max={80} onChange={(v) => updSel({ glow: v }, true)} />
                </div>
                <button className="small danger" onClick={() => { setLayers(layers.filter((l) => l.id !== sel.id)); setActive(null); }}><Trash2 size={12} /> Remove layer</button>
              </>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>Click a text on the image to edit it; drag to move. Big, short text (1–3 words) works best.</p>
            )}
          </Section>
          <Section title="Background">
            <div className="grid2">
              <Slider label="Brightness" value={look.brightness} min={0.5} max={1.8} onChange={(v) => setLook({ ...look, brightness: v })} />
              <Slider label="Contrast" value={look.contrast} min={0.5} max={2} onChange={(v) => setLook({ ...look, contrast: v })} />
              <Slider label="Saturation" value={look.saturation} min={0} max={2.5} onChange={(v) => setLook({ ...look, saturation: v })} />
              <Slider label="Vignette" value={look.vignette} min={0} max={1} onChange={(v) => setLook({ ...look, vignette: v })} />
            </div>
            <Slider label="Zoom" value={look.zoom} min={1} max={3} onChange={(v) => setLook({ ...look, zoom: v })} />
            <div className="grid2">
              <Slider label="Pan X" value={look.panX} min={0} max={1} onChange={(v) => setLook({ ...look, panX: v })} />
              <Slider label="Pan Y" value={look.panY} min={0} max={1} onChange={(v) => setLook({ ...look, panY: v })} />
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <Toggle label="Neon frame" checked={look.frame} onChange={(v) => setLook({ ...look, frame: v })} />
              <ColorInput label="" value={look.frameColor} onChange={(v) => setLook({ ...look, frameColor: v })} />
            </div>
          </Section>
        </div>
      </div>
    </Modal>
  );
}
