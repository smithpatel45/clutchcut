// Local persistence: projects + media files live in this browser's IndexedDB. Nothing is uploaded anywhere.
import { createStore, del, get, set } from 'idb-keyval';
import type { Project } from '../types';
import type { MontageStyle } from '../ai/style';
import { useEditor } from './editor';

const db = createStore('clutchcut', 'kv');

export interface ProjectMeta {
  id: string;
  name: string;
  updatedAt: number;
  width: number;
  height: number;
  thumbnail?: string;
}

export async function listProjects(): Promise<ProjectMeta[]> {
  return ((await get<ProjectMeta[]>('projects', db)) ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProject(p: Project): Promise<void> {
  await set(`project:${p.id}`, p, db);
  const list = await listProjects();
  const meta: ProjectMeta = {
    id: p.id,
    name: p.name,
    updatedAt: p.updatedAt,
    width: p.settings.width,
    height: p.settings.height,
    thumbnail: p.assets.find((a) => a.thumbnail)?.thumbnail,
  };
  const i = list.findIndex((m) => m.id === p.id);
  if (i >= 0) list[i] = meta;
  else list.push(meta);
  await set('projects', list, db);
  await set('lastProject', p.id, db);
}

export async function loadProjectById(id: string): Promise<{ project: Project; files: Record<string, File>; missing: string[] } | null> {
  const project = await get<Project>(`project:${id}`, db);
  if (!project) return null;
  const files: Record<string, File> = {};
  const missing: string[] = [];
  for (const a of project.assets) {
    const f = await get<File>(`media:${a.id}`, db);
    if (f) files[a.id] = f;
    else missing.push(a.id);
  }
  return { project, files, missing };
}

export async function deleteProject(id: string): Promise<void> {
  const p = await get<Project>(`project:${id}`, db);
  await del(`project:${id}`, db);
  const list = (await listProjects()).filter((m) => m.id !== id);
  await set('projects', list, db);
  // remove media not referenced by any other project
  if (p) {
    const others = await Promise.all(list.map((m) => get<Project>(`project:${m.id}`, db)));
    const used = new Set(others.flatMap((o) => o?.assets.map((a) => a.id) ?? []));
    for (const a of p.assets) if (!used.has(a.id)) await del(`media:${a.id}`, db);
  }
}

export async function saveMedia(assetId: string, file: File): Promise<void> {
  try {
    await set(`media:${assetId}`, file, db);
  } catch (e) {
    console.warn('Could not store media in IndexedDB (quota?)', e);
  }
}

// ---------- Montage styles learned from reference videos (numbers only) ----------

export async function listStyles(): Promise<MontageStyle[]> {
  return ((await get<MontageStyle[]>('styles', db)) ?? []).sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveStyle(style: MontageStyle): Promise<void> {
  const list = (await listStyles()).filter((s) => s.id !== style.id);
  await set('styles', [style, ...list], db);
}

export async function deleteStyle(id: string): Promise<void> {
  await set('styles', (await listStyles()).filter((s) => s.id !== id), db);
}

export async function lastProjectId(): Promise<string | undefined> {
  return get<string>('lastProject', db);
}

/** Debounced autosave of the current project. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSaved: Project | undefined;
  const unsub = useEditor.subscribe((s) => {
    if (s.project === lastSaved) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      lastSaved = s.project;
      saveProject(s.project).catch((e) => console.error('autosave failed', e));
    }, 1200);
  });
  return () => {
    clearTimeout(timer);
    unsub();
  };
}

// ---------- Project file export/import (.clutchcut.json) ----------

export function exportProjectFile(p: Project): Blob {
  return new Blob([JSON.stringify({ format: 'clutchcut-project', version: 1, project: p }, null, 2)], {
    type: 'application/json',
  });
}

export async function importProjectFile(file: File): Promise<Project> {
  const json = JSON.parse(await file.text());
  if (json?.format !== 'clutchcut-project' || !json.project) throw new Error('Not a ClutchCut project file');
  return json.project as Project;
}
