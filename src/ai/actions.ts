// High-level AI operations, shared by the AI panel buttons and the chat assistant.
import type { Asset, GamePreset, MediaClip, Project, TransitionKind } from '../types';
import { useEditor } from '../store/editor';
import { useSettings } from '../store/settings';
import { saveProject } from '../store/persist';
import { analyzeGameplay, analyzeMusic, deriveHighlights } from './highlights';
import { DEFAULT_MONTAGE, addFacecam, buildMontage, makeShort, removeDeadTime, type HighlightRef, type MontageOptions, type ShortLayout } from './montage';
import { transcribe, wordsToCaptionClips } from './captions';
import { newTrack } from '../store/timelineOps';

const S = () => useEditor.getState();

function fileFor(assetId: string): File {
  const f = S().files[assetId];
  if (!f) throw new Error('The media file for this asset is missing — re-import it from the Media tab.');
  return f;
}

export async function analyzeAsset(assetId: string, opts: { game?: GamePreset; sensitivity?: number } = {}): Promise<Asset> {
  const asset = S().project.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error('Unknown asset');
  const key = `analyze:${assetId}`;
  try {
    if (asset.kind === 'audio') {
      S().setBusy(key, `Finding the beat in ${asset.name}`, 0);
      const { bpm, beats } = await analyzeMusic(fileFor(assetId), (stage, p) => S().setBusy(key, `${stage} — ${asset.name}`, p));
      const analysis = { version: 1, rate: 10, loudness: [], onset: [], motion: [], killSignal: [], kills: [], action: [], highlights: [], thumbnailTimes: [], game: 'generic' as GamePreset, analyzedAt: Date.now(), beats, bpm };
      S().updateAsset(assetId, { analysis });
      S().toast(`${asset.name}: ${bpm} BPM, ${beats.length} beats`, 'success');
    } else {
      const settings = useSettings.getState();
      S().setBusy(key, `Analyzing ${asset.name}`, 0);
      const analysis = await analyzeGameplay(asset, fileFor(assetId), {
        game: opts.game ?? settings.defaultGame,
        fps: settings.analysisFps,
        sensitivity: opts.sensitivity ?? 0.5,
        onProgress: (stage, p) => S().setBusy(key, `${stage} — ${asset.name}`, p),
      });
      S().updateAsset(assetId, { analysis });
      S().toast(`${asset.name}: found ${analysis.kills.length} likely kills and ${analysis.highlights.length} highlights`, 'success');
    }
  } finally {
    S().setBusy(key, null);
  }
  return S().project.assets.find((a) => a.id === assetId)!;
}

export function retuneHighlights(assetId: string, sensitivity: number) {
  const asset = S().project.assets.find((a) => a.id === assetId);
  if (!asset?.analysis) return;
  const d = deriveHighlights(asset.analysis, asset.duration, sensitivity);
  S().updateAsset(assetId, { analysis: { ...asset.analysis, ...d } });
}

export function allHighlightRefs(project: Project = S().project): HighlightRef[] {
  return project.assets.flatMap((asset) => (asset.analysis?.highlights ?? []).map((highlight) => ({ asset, highlight })));
}

async function openAsNewProject(p: Project) {
  const s = S();
  await saveProject(s.project);
  s.loadProject(p);
  await saveProject(p);
}

export async function createMontage(partial: Partial<MontageOptions> & { highlightIds?: string[] } = {}) {
  const s = S();
  let refs = allHighlightRefs();
  if (partial.highlightIds?.length) refs = refs.filter((r) => partial.highlightIds!.includes(r.highlight.id));
  if (!refs.length) throw new Error('No highlights yet. Analyze a gameplay recording first.');
  const music = partial.music ?? s.project.assets.find((a) => a.role === 'music' && a.kind === 'audio');
  const facecam = partial.facecam;
  const opts: MontageOptions = {
    ...DEFAULT_MONTAGE,
    name: `${s.project.name} — Montage`,
    width: s.project.settings.width,
    height: s.project.settings.height,
    fps: s.project.settings.fps,
    ...partial,
    music,
    facecam,
  };
  if (music && opts.beatSync && !music.analysis?.beats) {
    const analyzed = await analyzeAsset(music.id);
    opts.music = analyzed;
  }
  const p = buildMontage(S().project, refs, opts);
  await openAsNewProject(p);
  S().toast(`Montage built: ${p.tracks.find((t) => t.kind === 'video')?.clips.length ?? 0} clips. Tweak anything, then export!`, 'success');
  return p;
}

export async function cutDeadTime(assetId: string, threshold = 0.25, pad = 1.5, transition: TransitionKind = 'none') {
  const asset = S().project.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error('Unknown asset');
  const a = asset.analysis ? asset : await analyzeAsset(assetId);
  const p = removeDeadTime(S().project, a, threshold, pad, transition);
  p.id = crypto.randomUUID();
  p.name = `${asset.name.replace(/\.[^.]+$/, '')} — Tight cut`;
  await openAsNewProject(p);
  const total = p.tracks.find((t) => t.kind === 'video')!.clips.reduce((s2, c) => s2 + c.duration, 0);
  S().toast(`Cut ${Math.round(asset.duration - total)}s of dead time (${Math.round((1 - total / asset.duration) * 100)}%).`, 'success');
  return p;
}

export async function createShort(highlightId: string, layout: ShortLayout = 'blur-fit', hook = '') {
  const ref = allHighlightRefs().find((r) => r.highlight.id === highlightId);
  if (!ref) throw new Error('Highlight not found');
  const facecam = S().project.assets.find((a) => a.role === 'facecam' && a.kind === 'video');
  const p = makeShort(S().project, ref, layout, hook || ref.highlight.label, facecam);
  await openAsNewProject(p);
  S().toast('Short created in a new 9:16 project.', 'success');
  return p;
}

export function applyFacecam(assetId: string, layoutId: string) {
  const cam = S().project.assets.find((a) => a.id === assetId);
  if (!cam) throw new Error('Unknown asset');
  S().edit((p) => {
    let t = p.tracks.find((x) => x.kind === 'overlay');
    if (!t) {
      t = newTrack('overlay');
      p.tracks.splice(2, 0, t);
    }
    addFacecam(p as Project, cam, layoutId, t.id);
  });
  S().updateAsset(assetId, { role: 'facecam' });
}

/** Transcribe the given media clips (default: all video-track clips with audio) into caption clips. */
export async function generateCaptions(clipIds?: string[]) {
  const s = S();
  const settings = useSettings.getState();
  const p = s.project;
  let clips = p.tracks.flatMap((t) => (t.kind === 'video' || t.kind === 'overlay' ? t.clips : [])).filter((c): c is MediaClip => c.type === 'media');
  if (clipIds?.length) clips = clips.filter((c) => clipIds.includes(c.id));
  clips = clips.filter((c) => p.assets.find((a) => a.id === c.assetId)?.hasAudio);
  if (!clips.length) throw new Error('No clips with audio to caption. Select a clip with your voice/commentary.');
  const key = 'captions';
  let made = 0;
  try {
    for (const [i, clip] of clips.entries()) {
      const asset = p.assets.find((a) => a.id === clip.assetId)!;
      const srcEnd = clip.in + clip.duration * clip.speed;
      const { words } = await transcribe(
        { file: fileFor(asset.id), start: clip.in, end: srcEnd, model: settings.whisperModel, language: settings.captionLanguage },
        (stage, prog) => s.setBusy(key, `${stage} (${i + 1}/${clips.length})`, prog),
      );
      const captionClips = wordsToCaptionClips(words, clip);
      if (!captionClips.length) continue;
      S().edit((d) => {
        let track = d.tracks.find((t) => t.kind === 'text' && t.name === 'Captions');
        if (!track) {
          track = newTrack('text', 'Captions');
          d.tracks.unshift(track);
        }
        // replace old captions in this time range
        track.clips = track.clips.filter((c) => c.start + c.duration <= clip.start || c.start >= clip.start + clip.duration);
        track.clips.push(...captionClips);
        track.clips.sort((a, b) => a.start - b.start);
      });
      made += captionClips.length;
    }
  } finally {
    s.setBusy(key, null);
  }
  S().toast(made ? `Added ${made} caption lines.` : 'No speech detected.', made ? 'success' : 'info');
  return made;
}
