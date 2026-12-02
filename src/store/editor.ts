import { create } from 'zustand';
import { produce, type Draft } from 'immer';
import type { Asset, Clip, Marker, Project, ProjectSettings, Track, TrackKind } from '../types';
import { clipEnd } from '../types';
import {
  canHost,
  closeGapAfter,
  findClip,
  findFreeStart,
  newProject,
  newTrack,
  projectDuration,
  rippleDeleteRange,
  sortClips,
  splitClip,
} from './timelineOps';
import { deepClone, uid } from '../lib/util';

const HISTORY_LIMIT = 150;

export type PanelTab = 'media' | 'ai' | 'text' | 'facecam' | 'assistant' | 'publish';

export interface Toast {
  id: string;
  text: string;
  kind: 'info' | 'success' | 'error';
}

interface EditorState {
  project: Project;
  past: Project[];
  future: Project[];
  // UI / playback state (not part of undo history)
  currentTime: number;
  playing: boolean;
  pxPerSec: number;
  selection: string[];
  leftTab: PanelTab;
  showExport: boolean;
  showThumbnail: boolean;
  showSettings: boolean;
  showProjects: boolean;
  showShortcuts: boolean;
  toasts: Toast[];
  /** Media files for each asset id (kept outside the project JSON). */
  files: Record<string, File>;
  busy: Record<string, { label: string; progress: number }>;

  // core mutation helper — every edit goes through here so undo works
  edit: (fn: (p: Draft<Project>) => void, opts?: { skipHistory?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  /** Push the current state onto the undo stack (call before a drag/slider gesture that edits with skipHistory). */
  checkpoint: () => void;
  loadProject: (p: Project, files?: Record<string, File>) => void;
  newProject: (name: string, settings?: Partial<ProjectSettings>) => void;

  setFile: (assetId: string, f: File) => void;
  addAsset: (a: Asset, f: File) => void;
  updateAsset: (id: string, patch: Partial<Asset>) => void;
  removeAsset: (id: string) => void;

  addTrack: (kind: TrackKind, index?: number) => string;
  updateTrack: (id: string, patch: Partial<Track>) => void;
  removeTrack: (id: string) => void;
  moveTrack: (id: string, dir: -1 | 1) => void;

  addClip: (trackId: string, clip: Clip, opts?: { exact?: boolean }) => void;
  updateClip: (id: string, patch: Partial<Clip> | ((c: Draft<Clip>) => void), opts?: { skipHistory?: boolean }) => void;
  moveClip: (id: string, trackId: string, start: number) => void;
  removeClips: (ids: string[], ripple?: boolean) => void;
  splitAtPlayhead: () => void;
  duplicateClips: (ids: string[]) => void;
  rippleDeleteRange: (a: number, b: number) => void;

  addMarker: (time: number, label?: string, color?: string) => void;
  removeMarker: (id: string) => void;

  setTime: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setZoom: (pxPerSec: number) => void;
  select: (ids: string[], additive?: boolean) => void;
  setLeftTab: (t: PanelTab) => void;
  setUi: (patch: Partial<Pick<EditorState, 'showExport' | 'showThumbnail' | 'showSettings' | 'showProjects' | 'showShortcuts'>>) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  setBusy: (key: string, label: string | null, progress?: number) => void;
}

export const useEditor = create<EditorState>((set, get) => ({
  project: newProject('My first montage'),
  past: [],
  future: [],
  currentTime: 0,
  playing: false,
  pxPerSec: 40,
  selection: [],
  leftTab: 'media',
  showExport: false,
  showThumbnail: false,
  showSettings: false,
  showProjects: false,
  showShortcuts: false,
  toasts: [],
  files: {},
  busy: {},

  edit: (fn, opts) => {
    const prev = get().project;
    const next = produce(prev, (d) => {
      fn(d);
      d.updatedAt = Date.now();
    });
    if (next === prev) return;
    if (opts?.skipHistory) {
      set({ project: next });
    } else {
      set({ project: next, past: [...get().past.slice(-HISTORY_LIMIT + 1), prev], future: [] });
    }
  },

  checkpoint: () => set({ past: [...get().past.slice(-HISTORY_LIMIT + 1), get().project], future: [] }),

  undo: () => {
    const { past, project, future } = get();
    if (!past.length) return;
    const prev = past[past.length - 1];
    set({ project: prev, past: past.slice(0, -1), future: [project, ...future] });
  },
  redo: () => {
    const { past, project, future } = get();
    if (!future.length) return;
    const [next, ...rest] = future;
    set({ project: next, past: [...past, project], future: rest });
  },

  loadProject: (p, files) =>
    set({ project: p, past: [], future: [], selection: [], currentTime: 0, playing: false, files: files ?? get().files }),
  newProject: (name, settings) => {
    const p = newProject(name, settings?.width, settings?.height, settings?.fps);
    set({ project: p, past: [], future: [], selection: [], currentTime: 0, playing: false });
  },

  setFile: (assetId, f) => set({ files: { ...get().files, [assetId]: f } }),
  addAsset: (a, f) => {
    set({ files: { ...get().files, [a.id]: f } });
    get().edit((p) => {
      p.assets.push(a);
    });
  },
  updateAsset: (id, patch) =>
    get().edit(
      (p) => {
        const a = p.assets.find((x) => x.id === id);
        if (a) Object.assign(a, patch);
      },
      { skipHistory: true },
    ),
  removeAsset: (id) =>
    get().edit((p) => {
      p.assets = p.assets.filter((a) => a.id !== id);
      for (const t of p.tracks) t.clips = t.clips.filter((c) => !(c.type === 'media' && c.assetId === id));
    }),

  addTrack: (kind, index) => {
    const t = newTrack(kind);
    get().edit((p) => {
      if (index === undefined) {
        // put new visual tracks above existing ones of the same kind, audio at the bottom
        if (kind === 'audio') p.tracks.push(t);
        else {
          const i = p.tracks.findIndex((x) => x.kind === kind);
          p.tracks.splice(i < 0 ? 0 : i, 0, t);
        }
      } else p.tracks.splice(index, 0, t);
    });
    return t.id;
  },
  updateTrack: (id, patch) =>
    get().edit((p) => {
      const t = p.tracks.find((x) => x.id === id);
      if (t) Object.assign(t, patch);
    }),
  removeTrack: (id) =>
    get().edit((p) => {
      p.tracks = p.tracks.filter((t) => t.id !== id);
    }),
  moveTrack: (id, dir) =>
    get().edit((p) => {
      const i = p.tracks.findIndex((t) => t.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= p.tracks.length) return;
      [p.tracks[i], p.tracks[j]] = [p.tracks[j], p.tracks[i]];
    }),

  addClip: (trackId, clip, opts) =>
    get().edit((p) => {
      const t = p.tracks.find((x) => x.id === trackId);
      if (!t) return;
      const c = deepClone(clip) as Clip;
      if (!opts?.exact) c.start = findFreeStart(t as Track, c.start, c.duration);
      t.clips.push(c);
      sortClips(t as Track);
    }),

  updateClip: (id, patch, opts) =>
    get().edit((p) => {
      const f = findClip(p as Project, id);
      if (!f) return;
      if (typeof patch === 'function') patch(f.clip as Draft<Clip>);
      else Object.assign(f.clip, patch);
      sortClips(f.track);
    }, opts),

  moveClip: (id, trackId, start) =>
    get().edit((p) => {
      const f = findClip(p as Project, id);
      const target = p.tracks.find((t) => t.id === trackId);
      if (!f || !target || target.locked) return;
      const asset = f.clip.type === 'media' ? p.assets.find((a) => a.id === (f.clip as { assetId: string }).assetId) : undefined;
      if (!canHost(target as Track, f.clip as Clip, asset as Asset)) return;
      f.track.clips.splice(f.index, 1);
      f.clip.start = findFreeStart(target as Track, start, f.clip.duration, id);
      target.clips.push(f.clip);
      sortClips(target as Track);
    }),

  removeClips: (ids, ripple) => {
    get().edit((p) => {
      for (const id of ids) {
        const f = findClip(p as Project, id);
        if (!f || f.track.locked) continue;
        f.track.clips.splice(f.index, 1);
        if (ripple) closeGapAfter(f.track, f.clip.start, f.clip.duration);
      }
    });
    set({ selection: get().selection.filter((s) => !ids.includes(s)) });
  },

  splitAtPlayhead: () => {
    const t = get().currentTime;
    const sel = get().selection;
    const newIds: string[] = [];
    get().edit((p) => {
      for (const track of p.tracks) {
        if (track.locked) continue;
        for (const c of [...track.clips]) {
          if (sel.length && !sel.includes(c.id)) continue;
          if (t > c.start && t < clipEnd(c)) {
            const r = splitClip(track as Track, c.id, t);
            if (r) newIds.push(r.id);
          }
        }
      }
    });
    if (newIds.length) set({ selection: newIds });
  },

  duplicateClips: (ids) =>
    get().edit((p) => {
      for (const id of ids) {
        const f = findClip(p as Project, id);
        if (!f) continue;
        const copy = deepClone(f.clip) as Clip;
        copy.id = uid(copy.type === 'text' ? 'txt_' : 'clp_');
        copy.start = findFreeStart(f.track, clipEnd(f.clip), copy.duration);
        f.track.clips.push(copy);
        sortClips(f.track);
      }
    }),

  rippleDeleteRange: (a, b) =>
    get().edit((p) => {
      rippleDeleteRange(p as Project, a, b);
    }),

  addMarker: (time, label = 'Marker', color = '#ffe14d') =>
    get().edit((p) => {
      const m: Marker = { id: uid('mk_'), time, label, color };
      p.markers.push(m);
      p.markers.sort((a, b) => a.time - b.time);
    }),
  removeMarker: (id) =>
    get().edit((p) => {
      p.markers = p.markers.filter((m) => m.id !== id);
    }),

  setTime: (t) => set({ currentTime: Math.max(0, Math.min(t, Math.max(projectDuration(get().project), 0))) }),
  setPlaying: (playing) => set({ playing }),
  setZoom: (pxPerSec) => set({ pxPerSec: Math.max(2, Math.min(400, pxPerSec)) }),
  select: (ids, additive) =>
    set({ selection: additive ? Array.from(new Set([...get().selection, ...ids])) : ids }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setUi: (patch) => set(patch),
  toast: (text, kind = 'info') => {
    const t: Toast = { id: uid(), text, kind };
    set({ toasts: [...get().toasts, t] });
    setTimeout(() => set({ toasts: get().toasts.filter((x) => x.id !== t.id) }), kind === 'error' ? 7000 : 3500);
  },
  setBusy: (key, label, progress = 0) => {
    const busy = { ...get().busy };
    if (label === null) delete busy[key];
    else busy[key] = { label, progress };
    set({ busy });
  },
}));

export const getAsset = (id: string) => useEditor.getState().project.assets.find((a) => a.id === id);
export const getProjectDuration = () => projectDuration(useEditor.getState().project);
