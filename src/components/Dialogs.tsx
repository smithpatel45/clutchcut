import { useEffect, useRef, useState } from 'react';
import { Download, FilePlus2, FolderOpen, Trash2, Upload } from 'lucide-react';
import { useEditor } from '../store/editor';
import { useSettings } from '../store/settings';
import type { GamePreset, Project } from '../types';
import { clipEnd } from '../types';
import { FORMAT_PRESETS, GAME_PRESETS } from '../lib/presets';
import { downloadBlob, formatTime, safeFilename } from '../lib/util';
import { projectDuration } from '../store/timelineOps';
import { exportVideo } from '../engine/exporter';
import { deleteProject, exportProjectFile, importProjectFile, listProjects, loadProjectById, saveProject, type ProjectMeta } from '../store/persist';
import { CLAUDE_MODELS } from '../ai/llm';
import { Modal, Progress, Section, Select, Slider, TextInput, guard } from './ui';

// ------------------------------------------------------------------ Export

function recommendedBitrate(w: number, h: number, fps: number): number {
  const px = w * h;
  const base = px >= 3840 * 2160 * 0.9 ? 45e6 : px >= 2560 * 1440 * 0.9 ? 16e6 : px >= 1920 * 1080 * 0.9 ? 8e6 : px >= 1280 * 720 * 0.9 ? 5e6 : 2.5e6;
  return fps > 30 ? base * 1.5 : base;
}

export function ExportDialog() {
  const project = useEditor((s) => s.project);
  const files = useEditor((s) => s.files);
  const selection = useEditor((s) => s.selection);
  const close = () => !running && useEditor.getState().setUi({ showExport: false });
  const { width: PW, height: PH, fps: PF } = project.settings;
  const [res, setRes] = useState('project');
  const [fps, setFps] = useState(PF);
  const [quality, setQuality] = useState(1);
  const [container, setContainer] = useState<'mp4' | 'webm'>('mp4');
  const [range, setRange] = useState<'all' | 'selection'>('all');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ p: 0, eta: 0, fps: 0 });
  const [done, setDone] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const scale = res === 'project' ? 1 : Math.min(+res / Math.min(PW, PH), 4);
  const W = Math.round((PW * scale) / 2) * 2;
  const H = Math.round((PH * scale) / 2) * 2;
  const bitrate = Math.round(recommendedBitrate(W, H, fps) * quality);
  const selClips = project.tracks.flatMap((t) => t.clips).filter((c) => selection.includes(c.id));
  const selRange = selClips.length ? { start: Math.min(...selClips.map((c) => c.start)), end: Math.max(...selClips.map(clipEnd)) } : null;
  const dur = range === 'selection' && selRange ? selRange.end - selRange.start : projectDuration(project);
  const missing = project.assets.some((a) => !files[a.id] && project.tracks.some((t) => t.clips.some((c) => c.type === 'media' && c.assetId === a.id)));

  const run = () =>
    guard(async () => {
      setDone(null);
      const name = `${safeFilename(project.name)}.${container}`;
      let fileHandle: FileSystemFileHandle | undefined;
      const picker = (window as Window & { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
      if (picker) {
        try {
          fileHandle = await picker({ suggestedName: name, types: [{ description: 'Video', accept: { [container === 'mp4' ? 'video/mp4' : 'video/webm']: [`.${container}`] } }] });
        } catch {
          return; // user cancelled the save dialog
        }
      }
      setRunning(true);
      abortRef.current = new AbortController();
      try {
        const blob = await exportVideo(project, files, {
          width: W,
          height: H,
          fps,
          bitrate,
          container,
          range: range === 'selection' && selRange ? selRange : undefined,
          fileHandle,
          signal: abortRef.current.signal,
          onProgress: (p, info) => setProgress({ p, eta: info.eta, fps: info.fps }),
        });
        if (blob) downloadBlob(blob, name);
        setDone(name);
        useEditor.getState().toast(`Exported ${name} 🎉`, 'success');
      } finally {
        setRunning(false);
      }
    });

  const heights = [720, 1080, 1440, 2160].filter((h) => h !== Math.min(PW, PH));
  return (
    <Modal
      title="Export video"
      onClose={close}
      footer={
        running ? (
          <button onClick={() => abortRef.current?.abort()}>Cancel</button>
        ) : (
          <>
            <button onClick={close}>Close</button>
            <button className="primary" onClick={run} disabled={dur <= 0 || missing}><Download size={15} /> Export {formatTime(dur, false)}</button>
          </>
        )
      }
    >
      {missing && <p style={{ color: 'var(--danger)', margin: 0 }}>Some media files are missing. Re-import them in the Media tab first.</p>}
      <div className="grid2">
        <Select label="Resolution" value={res} options={[{ value: 'project', label: `${PW}×${PH} (project)` }, ...heights.map((h) => ({ value: String(h), label: `${h}p` }))]} onChange={setRes} />
        <Select label="Frame rate" value={String(fps)} options={[...new Set([PF, 30, 60])].map((f) => ({ value: String(f), label: `${f} fps` }))} onChange={(v) => setFps(+v)} />
        <Select label="Quality" value={String(quality)} options={[{ value: '0.5', label: 'Smaller file' }, { value: '1', label: 'YouTube recommended' }, { value: '1.6', label: 'High' }, { value: '2.5', label: 'Maximum' }]} onChange={(v) => setQuality(+v)} />
        <Select label="Format" value={container} options={[{ value: 'mp4', label: 'MP4 (H.264) — best for YouTube' }, { value: 'webm', label: 'WebM (VP9)' }]} onChange={setContainer} />
      </div>
      <Select label="Range" value={range} options={[{ value: 'all', label: 'Whole timeline' }, ...(selRange ? [{ value: 'selection' as const, label: `Selected clips (${formatTime(selRange.start, false)}–${formatTime(selRange.end, false)})` }] : [])]} onChange={setRange} />
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>
        {W}×{H} · {fps} fps · {(bitrate / 1e6).toFixed(1)} Mbps · ≈{((bitrate * dur) / 8 / 1e6).toFixed(0)} MB. Encoded on your GPU when available; nothing is uploaded.
      </p>
      {(running || progress.p > 0) && (
        <div>
          <Progress value={progress.p} />
          <p className="muted" style={{ fontSize: 12 }}>
            {Math.round(progress.p * 100)}% {running && progress.fps > 0 && `· ${progress.fps.toFixed(0)} frames/s · ~${formatTime(progress.eta, false)} left`}
          </p>
        </div>
      )}
      {done && <p style={{ color: 'var(--accent-3)', margin: 0 }}>Saved {done}. Upload it to YouTube Studio, then use the Publish tab for title, description &amp; tags.</p>}
    </Modal>
  );
}

// ------------------------------------------------------------------ Settings

export function SettingsDialog() {
  const s = useSettings();
  const close = () => useEditor.getState().setUi({ showSettings: false });
  return (
    <Modal title="Settings" onClose={close} footer={<button className="primary" onClick={close}>Done</button>}>
      <Section title="Your channel">
        <TextInput label="Channel name" value={s.channelName} onChange={(v) => s.update({ channelName: v })} placeholder="e.g. YourName Gaming" />
        <TextInput label="Style / voice (used for titles & descriptions)" value={s.channelStyle} onChange={(v) => s.update({ channelStyle: v })} placeholder="Hype, funny, Hinglish, chill educational…" />
        <Select label="Main game" value={s.defaultGame} options={Object.entries(GAME_PRESETS).map(([k, v]) => ({ value: k as GamePreset, label: v.label }))} onChange={(v) => s.update({ defaultGame: v })} />
      </Section>
      <Section title="AI provider (optional)">
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>Highlights, captions, montages and Shorts work offline with no account. A language model adds smart titles/descriptions and the chat edit assistant.</p>
        <Select label="Provider" value={s.llmProvider} options={[{ value: 'none', label: 'None (offline)' }, { value: 'anthropic', label: 'Claude (Anthropic API key)' }, { value: 'ollama', label: 'Ollama (free, runs locally)' }]} onChange={(v) => s.update({ llmProvider: v })} />
        {s.llmProvider === 'anthropic' && (
          <>
            <TextInput label="Anthropic API key" type="password" value={s.anthropicKey} onChange={(v) => s.update({ anthropicKey: v.trim() })} placeholder="sk-ant-…" />
            <Select label="Model" value={s.anthropicModel} options={CLAUDE_MODELS.map((m) => ({ value: m.id, label: m.label }))} onChange={(v) => s.update({ anthropicModel: v })} />
            <p className="muted" style={{ margin: 0, fontSize: 11 }}>Get a key at console.anthropic.com. It is stored only in this browser and sent only to api.anthropic.com. Don't use this on a shared computer.</p>
          </>
        )}
        {s.llmProvider === 'ollama' && (
          <>
            <TextInput label="Ollama URL" value={s.ollamaUrl} onChange={(v) => s.update({ ollamaUrl: v })} />
            <TextInput label="Model" value={s.ollamaModel} onChange={(v) => s.update({ ollamaModel: v })} placeholder="llama3.1, qwen2.5, gemma2…" />
            <p className="muted" style={{ margin: 0, fontSize: 11 }}>Start Ollama with <code>OLLAMA_ORIGINS=*</code> so the browser can reach it. The chat assistant currently needs Claude.</p>
          </>
        )}
      </Section>
      <Section title="Analysis">
        <Slider label="Frames analyzed per second" value={s.analysisFps} min={2} max={10} step={1} onChange={(v) => s.update({ analysisFps: v })} format={(v) => `${v} fps ${v <= 3 ? '(faster)' : v >= 7 ? '(more accurate)' : ''}`} />
      </Section>
    </Modal>
  );
}

// ------------------------------------------------------------------ Projects

export function ProjectsDialog() {
  const current = useEditor((s) => s.project);
  const [list, setList] = useState<ProjectMeta[]>([]);
  const [fmt, setFmt] = useState(FORMAT_PRESETS[0].id);
  const [name, setName] = useState('New video');
  const importRef = useRef<HTMLInputElement>(null);
  const close = () => useEditor.getState().setUi({ showProjects: false });
  const refresh = () => listProjects().then(setList);
  useEffect(() => {
    void saveProject(useEditor.getState().project).then(refresh);
  }, []);

  const open = (id: string) =>
    guard(async () => {
      await saveProject(useEditor.getState().project);
      const r = await loadProjectById(id);
      if (!r) throw new Error('Project not found');
      useEditor.getState().loadProject(r.project, { ...useEditor.getState().files, ...r.files });
      if (r.missing.length) useEditor.getState().toast(`${r.missing.length} media file(s) need re-importing.`, 'error');
      close();
    });

  const create = () =>
    guard(async () => {
      await saveProject(useEditor.getState().project);
      const f = FORMAT_PRESETS.find((x) => x.id === fmt)!;
      useEditor.getState().newProject(name || 'New video', { width: f.width, height: f.height, fps: f.fps });
      close();
    });

  return (
    <Modal title="Projects" wide onClose={close}>
      <Section title="New project">
        <div className="row">
          <TextInput value={name} onChange={setName} placeholder="Project name" />
          <Select value={fmt} options={FORMAT_PRESETS.map((f) => ({ value: f.id, label: f.label }))} onChange={setFmt} />
          <button className="primary" onClick={create}><FilePlus2 size={14} /> Create</button>
        </div>
      </Section>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h4 style={{ margin: 0 }}>Your projects</h4>
        <div className="row">
          <button className="small" onClick={() => downloadBlob(exportProjectFile(current), `${safeFilename(current.name)}.clutchcut.json`)}><Download size={12} /> Export current</button>
          <button className="small" onClick={() => importRef.current?.click()}><Upload size={12} /> Import project file</button>
          <input ref={importRef} type="file" accept=".json" hidden onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            void guard(async () => {
              const p: Project = await importProjectFile(f);
              await saveProject(useEditor.getState().project);
              useEditor.getState().loadProject(p);
              useEditor.getState().toast('Project imported — re-import its media files in the Media tab to relink them.');
              close();
            });
          }} />
        </div>
      </div>
      <div className="project-grid">
        {list.map((m) => (
          <div key={m.id} className="project-card" onClick={() => open(m.id)} style={m.id === current.id ? { borderColor: 'var(--accent-2)' } : undefined}>
            <div className="pthumb" style={m.thumbnail ? { backgroundImage: `url(${m.thumbnail})` } : undefined} />
            <div className="pmeta">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.name}</div>
                <div className="muted" style={{ fontSize: 11 }}>{m.width}×{m.height} · {new Date(m.updatedAt).toLocaleDateString()}</div>
              </div>
              {m.id !== current.id ? (
                <button className="icon danger" title="Delete project" onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(`Delete "${m.name}"? This can't be undone.`)) void deleteProject(m.id).then(refresh);
                }}><Trash2 size={13} /></button>
              ) : <span className="tag teal">open</span>}
            </div>
          </div>
        ))}
        {list.length === 0 && <p className="muted"><FolderOpen size={14} /> No saved projects yet.</p>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Shortcuts

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['← / →', 'Previous / next frame (hold Shift: 1 second)'],
  ['Home / End', 'Jump to start / end'],
  ['S', 'Split at playhead'],
  ['Delete', 'Delete selection'],
  ['Shift + Delete', 'Ripple delete (close the gap)'],
  ['Ctrl + D', 'Duplicate selection'],
  ['Ctrl + Z / Ctrl + Shift + Z', 'Undo / redo'],
  ['Ctrl + A', 'Select all clips'],
  ['M', 'Add marker'],
  ['Z', 'Zoom punch on selected clip at playhead'],
  ['+ / −', 'Zoom timeline'],
  ['Ctrl + E', 'Export'],
  ['?', 'Show shortcuts'],
];

export function ShortcutsDialog() {
  return (
    <Modal title="Keyboard shortcuts" onClose={() => useEditor.getState().setUi({ showShortcuts: false })}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {SHORTCUTS.map(([k, d]) => (
            <tr key={k} style={{ borderBottom: '1px solid var(--border)' }}>
              <td style={{ padding: '6px 0', width: 200 }}>{k.split(' / ').map((x, i) => <span key={x}>{i > 0 && ' / '}<kbd>{x}</kbd></span>)}</td>
              <td className="muted">{d}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
