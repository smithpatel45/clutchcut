import { useEffect, useRef, useState } from 'react';
import { Bot, Download, FolderOpen, Image as ImageIcon, Keyboard, Redo2, Settings, Sparkles, Type, Undo2, Upload, Video, Rocket } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor, type PanelTab } from './store/editor';
import { lastProjectId, loadProjectById, startAutosave } from './store/persist';
import { projectDuration, findClip } from './store/timelineOps';
import { uid } from './lib/util';
import type { MediaClip } from './types';
import { Preview } from './components/Preview';
import { Timeline } from './components/Timeline';
import { Inspector } from './components/Inspector';
import { MediaBin, importFiles } from './components/MediaBin';
import { AIPanel } from './components/AIPanel';
import { AssistantPanel, FacecamPanel, PublishPanel, TextPanel } from './components/SidePanels';
import { ExportDialog, ProjectsDialog, SettingsDialog, ShortcutsDialog } from './components/Dialogs';
import { ThumbnailStudio } from './components/ThumbnailStudio';
import { Progress } from './components/ui';

const TABS: { id: PanelTab; label: string; icon: typeof Upload }[] = [
  { id: 'media', label: 'Media', icon: Upload },
  { id: 'ai', label: 'AI', icon: Sparkles },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'facecam', label: 'Facecam', icon: Video },
  { id: 'assistant', label: 'Assistant', icon: Bot },
  { id: 'publish', label: 'Publish', icon: Rocket },
];

function Logo() {
  return (
    <svg width="24" height="24" viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="14" fill="#1b1f2a" />
      <path d="M14 44 L30 14 L36 26 L26 44 Z" fill="#ff4655" />
      <path d="M34 44 L42 30 L50 44 Z" fill="#2ee6c5" />
    </svg>
  );
}

function TopBar() {
  const name = useEditor((s) => s.project.name);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const busy = useEditor((s) => s.busy);
  const st = useEditor.getState;
  const entries = Object.values(busy);
  return (
    <header className="topbar">
      <div className="brand"><Logo /> Clutch<b>Cut</b></div>
      <input className="project-name" value={name} onChange={(e) => st().edit((p) => { p.name = e.target.value; }, { skipHistory: true })} aria-label="Project name" />
      <button className="icon" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => st().undo()}><Undo2 size={17} /></button>
      <button className="icon" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={() => st().redo()}><Redo2 size={17} /></button>
      <div className="spacer" />
      {entries.length > 0 && (
        <div className="busy-pill" title={entries.map((e) => e.label).join('\n')}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entries[0].label}{entries.length > 1 ? ` (+${entries.length - 1})` : ''}</span>
          <Progress value={entries[0].progress} />
        </div>
      )}
      <button className="ghost" onClick={() => st().setUi({ showProjects: true })}><FolderOpen size={15} /> Projects</button>
      <button className="ghost" onClick={() => st().setUi({ showThumbnail: true })}><ImageIcon size={15} /> Thumbnail</button>
      <button className="icon" title="Keyboard shortcuts (?)" onClick={() => st().setUi({ showShortcuts: true })}><Keyboard size={17} /></button>
      <button className="icon" title="Settings" onClick={() => st().setUi({ showSettings: true })}><Settings size={17} /></button>
      <button className="primary" onClick={() => st().setUi({ showExport: true })}><Download size={15} /> Export</button>
    </header>
  );
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const s = useEditor.getState();
      if (s.showExport || s.showThumbnail || s.showSettings || s.showProjects) return;
      const mod = e.ctrlKey || e.metaKey;
      const fps = s.project.settings.fps;
      const k = e.key.toLowerCase();
      if (k === ' ') {
        e.preventDefault();
        if (!s.playing && s.currentTime >= projectDuration(s.project) - 0.01) s.setTime(0);
        s.setPlaying(!s.playing);
      } else if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        s.redo();
      } else if (mod && k === 'd') {
        e.preventDefault();
        s.duplicateClips(s.selection);
      } else if (mod && k === 'a') {
        e.preventDefault();
        s.select(s.project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      } else if (mod && k === 'e') {
        e.preventDefault();
        s.setUi({ showExport: true });
      } else if (k === 'delete' || k === 'backspace') {
        e.preventDefault();
        s.removeClips(s.selection, e.shiftKey);
      } else if (k === 's' && !mod) s.splitAtPlayhead();
      else if (k === 'm' && !mod) s.addMarker(s.currentTime);
      else if (k === 'arrowleft') {
        e.preventDefault();
        s.setPlaying(false);
        s.setTime(s.currentTime - (e.shiftKey ? 1 : 1 / fps));
      } else if (k === 'arrowright') {
        e.preventDefault();
        s.setPlaying(false);
        s.setTime(s.currentTime + (e.shiftKey ? 1 : 1 / fps));
      } else if (k === 'home') s.setTime(0);
      else if (k === 'end') s.setTime(projectDuration(s.project));
      else if (k === '=' || k === '+') s.setZoom(s.pxPerSec * 1.25);
      else if (k === '-') s.setZoom(s.pxPerSec / 1.25);
      else if (k === '?') s.setUi({ showShortcuts: true });
      else if (k === 'z' && !mod && s.selection.length === 1) {
        const f = findClip(s.project, s.selection[0]);
        if (f?.clip.type === 'media' && s.currentTime >= f.clip.start && s.currentTime < f.clip.start + f.clip.duration)
          s.updateClip(f.clip.id, (c) => { (c as MediaClip).zooms.push({ id: uid('zm_'), at: s.currentTime - c.start, duration: 0.7, scale: 1.2, focusX: 0.5, focusY: 0.5 }); });
      } else if (k === 'escape') s.select([]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function Splitter() {
  return (
    <div
      className="splitter"
      onPointerDown={(e) => {
        const startY = e.clientY;
        const root = document.querySelector('.app') as HTMLElement;
        const start = parseInt(getComputedStyle(root).getPropertyValue('--timeline-h')) || 300;
        const move = (ev: PointerEvent) => root.style.setProperty('--timeline-h', `${Math.max(140, Math.min(window.innerHeight - 260, start - (ev.clientY - startY)))}px`);
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
    />
  );
}

export default function App() {
  const tab = useEditor((s) => s.leftTab);
  const ui = useEditor(useShallow((s) => ({ e: s.showExport, t: s.showThumbnail, s: s.showSettings, p: s.showProjects, k: s.showShortcuts })));
  const toasts = useEditor((s) => s.toasts);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  useShortcuts();

  // restore the last project + start autosave
  useEffect(() => {
    let stop: (() => void) | undefined;
    (async () => {
      try {
        const id = await lastProjectId();
        if (id) {
          const r = await loadProjectById(id);
          if (r) {
            useEditor.getState().loadProject(r.project, r.files);
            if (r.missing.length) useEditor.getState().toast(`${r.missing.length} media file(s) couldn't be restored — re-import them to relink.`, 'error');
          }
        }
      } catch (e) {
        console.warn('restore failed', e);
      }
      stop = startAutosave();
    })();
    return () => stop?.();
  }, []);

  return (
    <div
      className="app"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        dragDepth.current = 0;
        setDragging(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void importFiles(e.dataTransfer.files);
      }}
    >
      <TopBar />
      <aside className="left">
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => useEditor.getState().setLeftTab(t.id)} title={t.label}>
              <t.icon size={18} />
              {t.label}
            </button>
          ))}
        </nav>
        {tab === 'media' && <MediaBin />}
        {tab === 'ai' && <AIPanel />}
        {tab === 'text' && <TextPanel />}
        {tab === 'facecam' && <FacecamPanel />}
        {tab === 'assistant' && <AssistantPanel />}
        {tab === 'publish' && <PublishPanel />}
      </aside>
      <Preview />
      <aside className="right"><Inspector /></aside>
      <Splitter />
      <div className="timeline-area"><Timeline /></div>

      {ui.e && <ExportDialog />}
      {ui.t && <ThumbnailStudio />}
      {ui.s && <SettingsDialog />}
      {ui.p && <ProjectsDialog />}
      {ui.k && <ShortcutsDialog />}
      {dragging && <div className="global-drop">Drop to import into ClutchCut</div>}
      <div className="toasts">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
    </div>
  );
}
