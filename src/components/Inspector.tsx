import { MousePointerClick, Plus, RotateCcw, Trash2, Wand2 } from 'lucide-react';
import { useEditor } from '../store/editor';
import type { MediaClip, TextAnimation, TextClip, TextPreset, Transform, TransitionKind } from '../types';
import { DEFAULT_FILTERS, DEFAULT_TRANSFORM } from '../types';
import { COLOR_PRESETS, FONTS, FORMAT_PRESETS, TEXT_PRESETS } from '../lib/presets';
import { findClip, setClipSpeed } from '../store/timelineOps';
import { ColorInput, Section, Select, Slider, TextInput, Toggle } from './ui';
import { formatTime, uid } from '../lib/util';

const TRANSITIONS: { value: TransitionKind; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'flash', label: 'Flash (white)' },
  { value: 'fade', label: 'Fade from black' },
  { value: 'zoom', label: 'Zoom punch' },
  { value: 'whip', label: 'Whip pan' },
  { value: 'glitch', label: 'Glitch' },
  { value: 'shake', label: 'Impact shake' },
];

export function Inspector() {
  const selection = useEditor((s) => s.selection);
  const project = useEditor((s) => s.project);
  const f = selection.length === 1 ? findClip(project, selection[0]) : null;
  if (!f) return <ProjectInspector multi={selection.length} />;
  return f.clip.type === 'media' ? <MediaInspector clip={f.clip} /> : <TextInspector clip={f.clip} />;
}

const upd = (id: string, fn: (c: MediaClip) => void) => useEditor.getState().updateClip(id, (c) => fn(c as MediaClip), { skipHistory: true });
const updT = (id: string, fn: (c: TextClip) => void) => useEditor.getState().updateClip(id, (c) => fn(c as TextClip), { skipHistory: true });
const updH = (id: string, fn: (c: MediaClip) => void) => useEditor.getState().updateClip(id, (c) => fn(c as MediaClip));

function MediaInspector({ clip }: { clip: MediaClip }) {
  const asset = useEditor((s) => s.project.assets.find((a) => a.id === clip.assetId));
  const t = useEditor((s) => s.currentTime);
  const isVisual = asset?.kind !== 'audio';
  const tr = clip.transform;
  const setTr = (patch: Partial<Transform>) => upd(clip.id, (c) => Object.assign(c.transform, patch));
  return (
    <div className="inspector">
      <h3>{asset?.name ?? 'Media clip'}</h3>
      <p className="muted" style={{ marginTop: -6, fontSize: 11 }}>
        {formatTime(clip.start)} → {formatTime(clip.start + clip.duration)} · source {formatTime(clip.in)}
      </p>

      <Section title="Speed">
        <div className="chips">
          {[0.25, 0.4, 0.5, 0.75, 1, 1.5, 2, 4].map((s) => (
            <span key={s} className={`chip ${clip.speed === s ? 'active' : ''}`} onClick={() => updH(clip.id, (c) => setClipSpeed(c, s))}>{s}×</span>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 11, margin: 0 }}>Tip: split around a kill (S) and set the middle part to 0.4× for a slow-mo moment.</p>
      </Section>

      {asset?.hasAudio !== false && (
        <Section title="Audio">
          <Slider label="Volume" value={clip.volume} min={0} max={2} onChange={(v) => upd(clip.id, (c) => (c.volume = v))} format={(v) => `${Math.round(v * 100)}%`} />
          <div className="grid2">
            <Slider label="Fade in" value={clip.fadeIn} min={0} max={3} step={0.05} onChange={(v) => upd(clip.id, (c) => (c.fadeIn = v))} format={(v) => `${v.toFixed(2)}s`} />
            <Slider label="Fade out" value={clip.fadeOut} min={0} max={3} step={0.05} onChange={(v) => upd(clip.id, (c) => (c.fadeOut = v))} format={(v) => `${v.toFixed(2)}s`} />
          </div>
          <Toggle label="Mute this clip" checked={clip.muted} onChange={(v) => updH(clip.id, (c) => (c.muted = v))} />
        </Section>
      )}

      {isVisual && (
        <>
          <Section title="Transitions & effects">
            <div className="grid2">
              <Select label="In" value={clip.transitionIn.kind} options={TRANSITIONS} onChange={(v) => updH(clip.id, (c) => (c.transitionIn.kind = v))} />
              <Select label="Out" value={clip.transitionOut.kind} options={TRANSITIONS} onChange={(v) => updH(clip.id, (c) => (c.transitionOut.kind = v))} />
            </div>
            <div className="grid2">
              <Slider label="In length" value={clip.transitionIn.duration} min={0.1} max={1.5} onChange={(v) => upd(clip.id, (c) => (c.transitionIn.duration = v))} format={(v) => `${v.toFixed(2)}s`} />
              <Slider label="Out length" value={clip.transitionOut.duration} min={0.1} max={1.5} onChange={(v) => upd(clip.id, (c) => (c.transitionOut.duration = v))} format={(v) => `${v.toFixed(2)}s`} />
            </div>
            <Slider label="Camera shake" value={clip.shake} min={0} max={1} onChange={(v) => upd(clip.id, (c) => (c.shake = v))} />
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="field-label">Zoom punches ({clip.zooms.length})</span>
              <button
                className="small"
                title="Add a zoom punch at the playhead"
                disabled={t < clip.start || t >= clip.start + clip.duration}
                onClick={() => updH(clip.id, (c) => c.zooms.push({ id: uid('zm_'), at: t - c.start, duration: 0.7, scale: 1.2, focusX: 0.5, focusY: 0.5 }))}
              >
                <Plus size={12} /> At playhead
              </button>
            </div>
            {clip.zooms.map((z, i) => (
              <div key={z.id} className="row" style={{ background: 'var(--bg)', padding: 6, borderRadius: 6 }}>
                <span className="muted" style={{ fontSize: 11, width: 52 }}>@{(z.at).toFixed(2)}s</span>
                <div style={{ flex: 1 }}>
                  <Slider label="Scale" value={z.scale} min={1.05} max={2} onChange={(v) => upd(clip.id, (c) => (c.zooms[i].scale = v))} format={(v) => `${v.toFixed(2)}×`} />
                </div>
                <button className="icon" onClick={() => updH(clip.id, (c) => c.zooms.splice(i, 1))}><Trash2 size={13} /></button>
              </div>
            ))}
          </Section>

          <Section title="Color" right={<button className="icon" title="Reset color" onClick={() => updH(clip.id, (c) => (c.filters = { ...DEFAULT_FILTERS }))}><RotateCcw size={13} /></button>}>
            <div className="chips">
              {Object.entries(COLOR_PRESETS).map(([k, p]) => (
                <span key={k} className="chip" onClick={() => updH(clip.id, (c) => (c.filters = { ...p.filters }))}>{p.label}</span>
              ))}
            </div>
            <div className="grid2">
              <Slider label="Brightness" value={clip.filters.brightness} min={0.3} max={1.8} onChange={(v) => upd(clip.id, (c) => (c.filters.brightness = v))} />
              <Slider label="Contrast" value={clip.filters.contrast} min={0.5} max={2} onChange={(v) => upd(clip.id, (c) => (c.filters.contrast = v))} />
              <Slider label="Saturation" value={clip.filters.saturation} min={0} max={2.5} onChange={(v) => upd(clip.id, (c) => (c.filters.saturation = v))} />
              <Slider label="Hue" value={clip.filters.hue} min={-180} max={180} step={1} onChange={(v) => upd(clip.id, (c) => (c.filters.hue = v))} />
              <Slider label="Sharpen" value={clip.filters.sharpen} min={0} max={1} onChange={(v) => upd(clip.id, (c) => (c.filters.sharpen = v))} />
              <Slider label="Vignette" value={clip.filters.vignette} min={0} max={1} onChange={(v) => upd(clip.id, (c) => (c.filters.vignette = v))} />
            </div>
            <Slider label="Blur" value={clip.filters.blur} min={0} max={30} step={0.5} onChange={(v) => upd(clip.id, (c) => (c.filters.blur = v))} />
          </Section>

          <Section title="Position & size" right={<button className="icon" title="Reset transform" onClick={() => updH(clip.id, (c) => (c.transform = structuredClone(DEFAULT_TRANSFORM)))}><RotateCcw size={13} /></button>}>
            <Select label="Fit" value={tr.fit} options={[{ value: 'contain', label: 'Fit (letterbox)' }, { value: 'cover', label: 'Fill (crop)' }, { value: 'blur-fill', label: 'Fit + blurred background' }]} onChange={(v) => updH(clip.id, (c) => (c.transform.fit = v))} />
            <Slider label="Scale" value={tr.scale} min={0.05} max={3} onChange={(v) => setTr({ scale: v })} format={(v) => `${Math.round(v * 100)}%`} />
            <div className="grid2">
              <Slider label="X" value={tr.x} min={-1} max={1} onChange={(v) => setTr({ x: v })} />
              <Slider label="Y" value={tr.y} min={-1} max={1} onChange={(v) => setTr({ y: v })} />
            </div>
            <Slider label="Rotation" value={tr.rotation} min={-180} max={180} step={1} onChange={(v) => setTr({ rotation: v })} format={(v) => `${v}°`} />
            <div className="grid2">
              {(['l', 't', 'r', 'b'] as const).map((k) => (
                <Slider key={k} label={`Crop ${{ l: 'left', t: 'top', r: 'right', b: 'bottom' }[k]}`} value={tr.crop[k]} min={0} max={0.45} onChange={(v) => upd(clip.id, (c) => (c.transform.crop[k] = v))} format={(v) => `${Math.round(v * 100)}%`} />
              ))}
            </div>
            <p className="muted" style={{ fontSize: 11, margin: 0 }}>Drag the clip on the preview to move it; drag the corner to resize.</p>
          </Section>

          <Section title="Shape & border (facecam)">
            <Select label="Mask" value={clip.mask} options={[{ value: 'none', label: 'None' }, { value: 'rounded', label: 'Rounded corners' }, { value: 'circle', label: 'Circle' }]} onChange={(v) => updH(clip.id, (c) => (c.mask = v))} />
            <div className="grid2">
              <Slider label="Border" value={clip.border.width} min={0} max={20} step={1} onChange={(v) => upd(clip.id, (c) => (c.border.width = v))} />
              <ColorInput label="Color" value={clip.border.color} onChange={(v) => upd(clip.id, (c) => (c.border.color = v))} />
            </div>
            <Toggle label="Neon glow" checked={clip.border.glow} onChange={(v) => updH(clip.id, (c) => (c.border.glow = v))} />
            <Slider label="Opacity" value={clip.opacity} min={0} max={1} onChange={(v) => upd(clip.id, (c) => (c.opacity = v))} format={(v) => `${Math.round(v * 100)}%`} />
          </Section>
        </>
      )}
    </div>
  );
}

function TextInspector({ clip }: { clip: TextClip }) {
  const s = clip.style;
  const setS = (patch: Partial<TextClip['style']>) => updT(clip.id, (c) => Object.assign(c.style, patch));
  return (
    <div className="inspector">
      <h3>{clip.preset === 'caption' ? 'Caption' : 'Text'}</h3>
      <Section title="Content">
        <TextInput multiline value={clip.text} onChange={(v) => updT(clip.id, (c) => { c.text = v; if (c.words) c.words = undefined; })} />
        <div className="chips">
          {(Object.keys(TEXT_PRESETS) as TextPreset[]).map((k) => (
            <span key={k} className={`chip ${clip.preset === k ? 'active' : ''}`} onClick={() => useEditor.getState().updateClip(clip.id, (c) => {
              const tc = c as TextClip;
              tc.preset = k;
              tc.style = { ...TEXT_PRESETS[k].style };
              tc.animation = TEXT_PRESETS[k].animation;
              tc.y = TEXT_PRESETS[k].y;
            })}>{TEXT_PRESETS[k].label}</span>
          ))}
        </div>
        <Select<TextAnimation>
          label="Animation"
          value={clip.animation}
          options={(['none', 'pop', 'bounce', 'slide', 'fade', 'glitch', 'typewriter'] as TextAnimation[]).map((a) => ({ value: a, label: a[0].toUpperCase() + a.slice(1) }))}
          onChange={(v) => useEditor.getState().updateClip(clip.id, { animation: v } as Partial<TextClip>)}
        />
        {clip.words && <p className="muted" style={{ fontSize: 11, margin: 0 }}>Word-by-word timing from speech recognition ({clip.words.length} words). Editing the text switches to a static caption.</p>}
      </Section>
      <Section title="Style">
        <Select label="Font" value={s.font} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => setS({ font: v })} />
        <Slider label="Size" value={s.size} min={16} max={300} step={1} onChange={(v) => setS({ size: v })} />
        <div className="grid2">
          <ColorInput label="Text" value={s.color} onChange={(v) => setS({ color: v })} />
          <ColorInput label="Highlight" value={s.highlightColor} onChange={(v) => setS({ highlightColor: v })} />
          <ColorInput label="Outline" value={s.strokeColor} onChange={(v) => setS({ strokeColor: v })} />
          <ColorInput label="Glow" value={s.glowColor} onChange={(v) => setS({ glowColor: v })} />
        </div>
        <div className="grid2">
          <Slider label="Outline" value={s.stroke} min={0} max={20} step={0.5} onChange={(v) => setS({ stroke: v })} />
          <Slider label="Glow" value={s.glow} min={0} max={80} step={1} onChange={(v) => setS({ glow: v })} />
        </div>
        <div className="row">
          <Toggle label="Italic" checked={s.italic} onChange={(v) => setS({ italic: v })} />
          <Toggle label="UPPERCASE" checked={s.uppercase} onChange={(v) => setS({ uppercase: v })} />
          <Toggle label="Box" checked={!!s.background} onChange={(v) => setS({ background: v ? 'rgba(15,17,23,0.82)' : '' })} />
        </div>
      </Section>
      <Section title="Position">
        <div className="grid2">
          <Slider label="X" value={clip.x} min={0} max={1} onChange={(v) => updT(clip.id, (c) => (c.x = v))} />
          <Slider label="Y" value={clip.y} min={0} max={1} onChange={(v) => updT(clip.id, (c) => (c.y = v))} />
        </div>
        <Slider label="Duration" value={clip.duration} min={0.3} max={20} step={0.1} onChange={(v) => updT(clip.id, (c) => (c.duration = v))} format={(v) => `${v.toFixed(1)}s`} />
      </Section>
    </div>
  );
}

function ProjectInspector({ multi }: { multi: number }) {
  const project = useEditor((s) => s.project);
  const st = useEditor.getState;
  const fmt = FORMAT_PRESETS.find((f) => f.width === project.settings.width && f.height === project.settings.height && f.fps === project.settings.fps);
  return (
    <div className="inspector">
      <h3><Wand2 size={16} /> Project</h3>
      {multi > 1 && <p className="muted">{multi} clips selected. Use Delete, Ctrl+D or drag to edit them together.</p>}
      <Section title="Format">
        <Select
          label="Canvas"
          value={fmt?.id ?? 'custom'}
          options={[...FORMAT_PRESETS.map((f) => ({ value: f.id, label: f.label })), ...(fmt ? [] : [{ value: 'custom', label: `Custom ${project.settings.width}×${project.settings.height}` }])]}
          onChange={(id) => {
            const f = FORMAT_PRESETS.find((x) => x.id === id);
            if (f) st().edit((p) => Object.assign(p.settings, { width: f.width, height: f.height, fps: f.fps }));
          }}
        />
        <ColorInput label="Background" value={project.settings.background} onChange={(v) => st().edit((p) => { p.settings.background = v; })} />
      </Section>
      <Section title="Quick start">
        <ol className="muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7, fontSize: 12 }}>
          <li>Import gameplay in the <b>Media</b> tab (drag &amp; drop works anywhere).</li>
          <li>Open <b>AI</b> → <b>Analyze</b> to find kills &amp; highlights.</li>
          <li>Click <b>Build montage</b>, <b>Cut dead time</b> or <b>Make Short</b>.</li>
          <li>Polish with text, captions, music &amp; facecam.</li>
          <li>Hit <b>Export</b> and grab a thumbnail + title from <b>Publish</b>.</li>
        </ol>
      </Section>
      <div className="empty" style={{ padding: 12 }}>
        <MousePointerClick size={20} />
        <p>Select a clip on the timeline to edit its speed, color, transitions, zooms and more.</p>
      </div>
    </div>
  );
}
