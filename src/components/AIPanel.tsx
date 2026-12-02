import { useEffect, useRef, useState } from 'react';
import { Captions, Clapperboard, Plus, Scissors, Smartphone, Sparkles, Wand2 } from 'lucide-react';
import { useEditor } from '../store/editor';
import { useSettings } from '../store/settings';
import type { Asset, GamePreset, Highlight, TransitionKind } from '../types';
import { COLOR_PRESETS, FORMAT_PRESETS, GAME_PRESETS } from '../lib/presets';
import { downloadBlob, formatTime, safeFilename } from '../lib/util';
import { allHighlightRefs, analyzeAsset, createMontage, createShort, cutDeadTime, generateCaptions, retuneHighlights } from '../ai/actions';
import { DEFAULT_MONTAGE } from '../ai/montage';
import { styleToOptions, type MontageStyle } from '../ai/style';
import { StylePicker } from './StylePicker';
import { WHISPER_MODELS, captionsToSrt } from '../ai/captions';
import { createMediaClip, trackEnd } from '../store/timelineOps';
import { Empty, Progress, Section, Select, Slider, TextInput, Toggle, guard } from './ui';

const TRANSITION_OPTS: { value: TransitionKind; label: string }[] = [
  { value: 'flash', label: 'Flash' },
  { value: 'zoom', label: 'Zoom punch' },
  { value: 'whip', label: 'Whip pan' },
  { value: 'glitch', label: 'Glitch' },
  { value: 'shake', label: 'Impact shake' },
  { value: 'fade', label: 'Fade' },
  { value: 'none', label: 'Hard cut' },
];

export function AIPanel() {
  const assets = useEditor((s) => s.project.assets);
  const busy = useEditor((s) => s.busy);
  const gameplay = assets.filter((a) => a.kind === 'video' && a.role !== 'facecam');
  const busyEntries = Object.entries(busy).filter(([k]) => k.startsWith('analyze:') || k === 'captions');
  const [picked, setPicked] = useState<string[]>([]);

  return (
    <div className="panel">
      <h3><Sparkles size={16} /> AI Studio</h3>
      <p className="hint">Everything runs on your computer. The AI listens for gunshots &amp; hype, watches the kill banner and killfeed, and scores every second of your gameplay.</p>
      {busyEntries.map(([k, b]) => (
        <div key={k} style={{ marginBottom: 10 }}>
          <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{b.label}</div>
          <Progress value={b.progress} />
        </div>
      ))}
      {gameplay.length === 0 ? (
        <Empty icon={<Sparkles size={22} />} title="Import gameplay to begin">Add a recording in the Media tab, then come back here to find your best moments automatically.</Empty>
      ) : (
        <>
          <AnalyzeSection gameplay={gameplay} />
          <HighlightsSection picked={picked} setPicked={setPicked} />
          <MontageSection picked={picked} />
          <DeadTimeSection gameplay={gameplay} />
        </>
      )}
      <CaptionsSection />
    </div>
  );
}

function AnalyzeSection({ gameplay }: { gameplay: Asset[] }) {
  const defaultGame = useSettings((s) => s.defaultGame);
  const [game, setGame] = useState<GamePreset>(defaultGame);
  const busy = useEditor((s) => s.busy);
  const [sens, setSens] = useState<Record<string, number>>({});
  return (
    <Section title="1 · Analyze gameplay">
      <Select label="Game" value={game} options={Object.entries(GAME_PRESETS).map(([k, v]) => ({ value: k as GamePreset, label: v.label }))} onChange={setGame} />
      {gameplay.map((a) => (
        <div key={a.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 170 }} title={a.name}>{a.name}</span>
            <button className="small teal" disabled={!!busy[`analyze:${a.id}`]} onClick={() => guard(() => analyzeAsset(a.id, { game, sensitivity: sens[a.id] ?? 0.5 }))}>
              <Sparkles size={12} /> {a.analysis ? 'Re-run' : 'Analyze'}
            </button>
          </div>
          {a.analysis && (
            <>
              <ActionGraph asset={a} />
              <Slider
                label={`Kill detection sensitivity · ${a.analysis.kills.length} kills, ${a.analysis.highlights.length} highlights`}
                value={sens[a.id] ?? 0.5}
                min={0}
                max={1}
                onChange={(v) => {
                  setSens({ ...sens, [a.id]: v });
                  retuneHighlights(a.id, v);
                }}
                format={(v) => (v < 0.33 ? 'strict' : v > 0.66 ? 'loose' : 'balanced')}
              />
            </>
          )}
        </div>
      ))}
    </Section>
  );
}

/** Action curve with kill markers and highlight spans. Click to jump to a moment (adds it to the timeline if needed). */
function ActionGraph({ asset }: { asset: Asset }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const a = asset.analysis!;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const W = (c.width = c.clientWidth * devicePixelRatio);
    const H = (c.height = c.clientHeight * devicePixelRatio);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    const n = a.action.length;
    const x = (t: number) => (t / asset.duration) * W;
    ctx.fillStyle = 'rgba(46,230,197,0.12)';
    for (const h of a.highlights) ctx.fillRect(x(h.start), 0, Math.max(2, x(h.end) - x(h.start)), H);
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let px = 0; px < W; px++) {
      const i0 = Math.floor((px / W) * n);
      const i1 = Math.max(i0 + 1, Math.floor(((px + 1) / W) * n));
      let m = 0;
      for (let i = i0; i < i1; i++) m = Math.max(m, a.action[i] ?? 0);
      ctx.lineTo(px, H - m * (H - 6));
    }
    ctx.lineTo(W, H);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(255,70,85,0.9)');
    g.addColorStop(1, 'rgba(255,70,85,0.1)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.fillStyle = '#ffe14d';
    for (const k of a.kills) ctx.fillRect(x(k) - 1, 0, 2 * devicePixelRatio, 8 * devicePixelRatio);
  }, [a, asset.duration]);
  return (
    <canvas
      ref={ref}
      className="graph"
      title="Action score over time — red = intensity, yellow ticks = detected kills, teal = highlights. Click to preview."
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const t = ((e.clientX - r.left) / r.width) * asset.duration;
        previewSource(asset, t);
      }}
    />
  );
}

/** Seek to a source moment if any clip shows it, otherwise tell the user. */
function previewSource(asset: Asset, src: number) {
  const s = useEditor.getState();
  for (const tr of s.project.tracks)
    for (const c of tr.clips)
      if (c.type === 'media' && c.assetId === asset.id) {
        const end = c.in + c.duration * c.speed;
        if (src >= c.in && src < end) {
          s.setTime(c.start + (src - c.in) / c.speed);
          return;
        }
      }
  s.toast(`That moment (${formatTime(src, false)}) isn't on the timeline. Use “+” on a highlight to add it.`);
}

function addHighlightClip(asset: Asset, h: Highlight) {
  const s = useEditor.getState();
  const video = s.project.tracks.find((t) => t.kind === 'video');
  if (!video) return;
  const clip = createMediaClip(asset, trackEnd(video), { in: h.start, duration: h.end - h.start, label: h.label });
  for (const k of asset.analysis?.kills ?? []) if (k >= h.start && k <= h.end) clip.zooms.push({ id: crypto.randomUUID(), at: k - h.start, duration: 0.7, scale: 1.15, focusX: 0.5, focusY: 0.5 });
  s.addClip(video.id, clip);
  s.select([clip.id]);
  s.setTime(clip.start);
}

function HighlightsSection({ picked, setPicked }: { picked: string[]; setPicked: (ids: string[]) => void }) {
  const project = useEditor((s) => s.project);
  const refs = allHighlightRefs(project);
  if (!refs.length) return null;
  return (
    <Section title={`2 · Highlights (${refs.length})`} right={picked.length ? <button className="small ghost" onClick={() => setPicked([])}>Clear ({picked.length})</button> : null}>
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>Tick highlights to build a montage from only those, or use them all.</p>
      <div className="hl-list">
        {refs.map(({ asset, highlight: h }) => (
          <div key={h.id} className={`hl ${picked.includes(h.id) ? 'selected' : ''}`}>
            <div className={`badge k${Math.min(5, h.kills)}`} onClick={() => setPicked(picked.includes(h.id) ? picked.filter((x) => x !== h.id) : [...picked, h.id])} style={{ cursor: 'pointer' }} title="Select for montage">
              {h.label === 'Big play' ? '★' : h.label}
            </div>
            <div className="info">
              <b>{formatTime(h.start, false)}–{formatTime(h.end, false)}</b> · {(h.end - h.start).toFixed(0)}s
              <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{asset.name}</div>
              <div className="scorebar"><div style={{ width: `${h.score * 100}%` }} /></div>
            </div>
            <div className="row" style={{ gap: 2 }}>
              <button className="icon" title="Add to timeline" onClick={() => addHighlightClip(asset, h)}><Plus size={14} /></button>
              <button className="icon" title="Make a vertical Short" onClick={() => guard(() => createShort(h.id))}><Smartphone size={14} /></button>
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function MontageSection({ picked }: { picked: string[] }) {
  const project = useEditor((s) => s.project);
  const music = project.assets.filter((a) => a.kind === 'audio');
  const cams = project.assets.filter((a) => a.kind === 'video' && a.role === 'facecam');
  const [o, setO] = useState({ ...DEFAULT_MONTAGE, format: 'current', musicId: music.find((m) => m.role === 'music')?.id ?? '', camId: '' });
  const [style, setStyle] = useState<MontageStyle | undefined>();
  const set = (p: Partial<typeof o>) => setO((prev) => ({ ...prev, ...p }));
  const sourceColor = project.assets.find((a) => a.kind === 'video' && a.role !== 'facecam' && a.analysis?.color)?.analysis?.color;
  const pickStyle = (s: MontageStyle | undefined) => {
    setStyle(s);
    if (s) set(styleToOptions(s));
    else
      setO((prev) => ({
        ...prev,
        transition: prev.transition === 'match' ? DEFAULT_MONTAGE.transition : prev.transition,
        colorPreset: prev.colorPreset === 'match' ? DEFAULT_MONTAGE.colorPreset : prev.colorPreset,
      }));
  };
  const cutOpts = style ? [{ value: 'match' as const, label: 'Match style (mix)' }, ...TRANSITION_OPTS] : TRANSITION_OPTS;
  const lookOpts = [...(style && (style.color || style.filters) ? [{ value: 'match', label: 'Match style' }] : []), ...Object.entries(COLOR_PRESETS).map(([k, v]) => ({ value: k, label: v.label }))];
  const build = () =>
    guard(async () => {
      const fmt = FORMAT_PRESETS.find((f) => f.id === o.format);
      await createMontage({
        ...o,
        style,
        highlightIds: picked.length ? picked : undefined,
        music: music.find((m) => m.id === o.musicId),
        facecam: cams.find((c) => c.id === o.camId),
        ...(fmt ? { width: fmt.width, height: fmt.height, fps: fmt.fps } : {}),
      });
    });
  return (
    <Section title="3 · Auto montage">
      <StylePicker style={style} onChange={pickStyle} sourceColor={sourceColor} />
      <Slider label="Target length" value={o.targetLength} min={0} max={600} step={5} onChange={(v) => set({ targetLength: v })} format={(v) => (v === 0 ? 'all highlights' : formatTime(v, false))} />
      <div className="grid2">
        <Select label="Order" value={o.order} options={[{ value: 'best-last', label: 'Save the best for last' }, { value: 'chronological', label: 'Chronological' }, { value: 'best-first', label: 'Best first (hook)' }]} onChange={(v) => set({ order: v })} />
        <Select<TransitionKind | 'match'> label="Cuts" value={o.transition} options={cutOpts} onChange={(v) => set({ transition: v })} />
      </div>
      <div className="grid2">
        <Select label="Music" value={o.musicId} options={[{ value: '', label: 'No music' }, ...music.map((m) => ({ value: m.id, label: m.name }))]} onChange={(v) => set({ musicId: v })} />
        <Select label="Look" value={o.colorPreset} options={lookOpts} onChange={(v) => set({ colorPreset: v })} />
      </div>
      <div className="grid2">
        <Select label="Format" value={o.format} options={[{ value: 'current', label: 'Same as project' }, ...FORMAT_PRESETS.map((f) => ({ value: f.id, label: f.label }))]} onChange={(v) => set({ format: v })} />
        <Select label="Facecam" value={o.camId} options={[{ value: '', label: 'None' }, ...cams.map((c) => ({ value: c.id, label: c.name }))]} onChange={(v) => set({ camId: v })} />
      </div>
      <div className="grid2">
        <Toggle label="Zoom on kills" checked={o.zoomOnKills} onChange={(v) => set({ zoomOnKills: v })} />
        <Toggle label="Multi-kill callouts" checked={o.callouts} onChange={(v) => set({ callouts: v })} />
        <Toggle label="Slow-mo finale" checked={o.slowmoFinale} onChange={(v) => set({ slowmoFinale: v })} />
        <Toggle label="Kill counter" checked={o.killCounter} onChange={(v) => set({ killCounter: v })} />
        <Toggle label="Cut on the beat" checked={o.beatSync} onChange={(v) => set({ beatSync: v })} hint="Needs a music track" />
      </div>
      {style && style.beatSync >= 0.3 && !o.musicId && <p className="muted" style={{ margin: 0, fontSize: 11 }}>This style cuts on the beat. Add a music track (Media tab, role "Music") to get the full effect.</p>}
      <TextInput label="Intro title (optional)" value={o.introTitle} placeholder="e.g. RADIANT GRIND EP. 4" onChange={(v) => set({ introTitle: v })} />
      <TextInput label="End card" value={o.endCard} onChange={(v) => set({ endCard: v })} />
      <button className="primary block" onClick={build}><Clapperboard size={15} /> Build montage{picked.length ? ` (${picked.length} picked)` : ''}</button>
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>Opens as a new project — your current edit is saved and stays in Projects.</p>
    </Section>
  );
}

function DeadTimeSection({ gameplay }: { gameplay: Asset[] }) {
  const [assetId, setAssetId] = useState(gameplay[0]?.id ?? '');
  const [agg, setAgg] = useState(0.4);
  const [transition, setTransition] = useState<TransitionKind>('none');
  const asset = gameplay.find((a) => a.id === assetId) ?? gameplay[0];
  return (
    <Section title="4 · Full match → tight video">
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>For long-form uploads: removes buy phase, walking and spectating, keeps fights. Chapters are created from highlights.</p>
      <Select label="Recording" value={asset?.id ?? ''} options={gameplay.map((a) => ({ value: a.id, label: a.name }))} onChange={setAssetId} />
      <Slider label="Aggressiveness" value={agg} min={0} max={1} onChange={setAgg} format={(v) => (v < 0.3 ? 'keep most' : v > 0.7 ? 'fights only' : 'balanced')} />
      <Select label="Jump-cut style" value={transition} options={TRANSITION_OPTS} onChange={setTransition} />
      <button className="block" onClick={() => asset && guard(() => cutDeadTime(asset.id, 0.1 + agg * 0.5, 1.5 - agg, transition))}><Scissors size={14} /> Cut dead time</button>
    </Section>
  );
}

function CaptionsSection() {
  const settings = useSettings();
  const selection = useEditor((s) => s.selection);
  const busy = useEditor((s) => !!s.busy.captions);
  return (
    <Section title="Auto captions (speech-to-text)">
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>Whisper runs locally in your browser. Best on voice commentary or comms. The model downloads once.</p>
      <Select label="Model" value={settings.whisperModel} options={WHISPER_MODELS.map((m) => ({ value: m.id, label: m.label }))} onChange={(v) => settings.update({ whisperModel: v })} />
      {!settings.whisperModel.endsWith('.en') && (
        <TextInput label="Language code (blank = auto)" placeholder="en, hi, es…" value={settings.captionLanguage} onChange={(v) => settings.update({ captionLanguage: v })} />
      )}
      <div className="grid2">
        <button className="teal" disabled={busy || !selection.length} onClick={() => guard(() => generateCaptions(selection))} title="Caption only the selected clip(s)"><Captions size={14} /> Selected</button>
        <button disabled={busy} onClick={() => guard(() => generateCaptions())}><Wand2 size={14} /> Whole video</button>
      </div>
      <button
        className="small ghost"
        onClick={() => {
          const p = useEditor.getState().project;
          const srt = captionsToSrt(p);
          if (!srt) return useEditor.getState().toast('No captions yet.');
          downloadBlob(new Blob([srt], { type: 'text/plain' }), `${safeFilename(p.name)}.srt`);
        }}
      >
        Download .srt subtitles for YouTube
      </button>
    </Section>
  );
}
