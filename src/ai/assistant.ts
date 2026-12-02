// "Tell it what you want" edit assistant. Claude plans the edit and calls tools that drive the editor.
// The tool loop runs in your browser (the editor state lives here); Claude only sees summaries.
import type Anthropic from '@anthropic-ai/sdk';
import type { MediaClip, TextPreset, TransitionKind } from '../types';
import { clipEnd } from '../types';
import { useEditor } from '../store/editor';
import { useSettings } from '../store/settings';
import { COLOR_PRESETS, TEXT_PRESETS } from '../lib/presets';
import { formatTime, uid } from '../lib/util';
import { createTextClip, findClip, projectDuration, setClipSpeed } from '../store/timelineOps';
import { allHighlightRefs, analyzeAsset, applyFacecam, createMontage, createShort, cutDeadTime, findStyle, generateCaptions } from './actions';
import { BUILTIN_STYLES, styleToOptions, type MontageStyle } from './style';
import { listStyles } from '../store/persist';
import { anthropicClient, describeError, fallbackParams } from './llm';
import type { ShortLayout } from './montage';

type Msg = Anthropic.Beta.BetaMessageParam;
type Tool = Anthropic.Beta.BetaTool;

const S = () => useEditor.getState();

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });

const TOOLS: Tool[] = [
  { name: 'get_project', description: 'Summary of the current project: settings, tracks, clips (ids, times, labels), markers, and media assets with analysis status.', input_schema: obj({}) },
  { name: 'list_highlights', description: 'Detected highlights across all analyzed assets (id, asset, start/end in source seconds, kills, label, score).', input_schema: obj({}) },
  { name: 'analyze_asset', description: 'Run AI highlight/kill detection on a gameplay recording (or beat detection on music). Slow on long files.', input_schema: obj({ asset_id: { type: 'string' } }, ['asset_id']) },
  {
    name: 'build_montage',
    description: 'Build a highlight montage as a NEW project from detected highlights. Opens it in the editor.',
    input_schema: obj({
      target_length: { type: 'number', description: 'Seconds; 0 = use all highlights' },
      order: { type: 'string', enum: ['chronological', 'best-last', 'best-first'] },
      transition: { type: 'string', enum: ['none', 'fade', 'flash', 'zoom', 'whip', 'glitch', 'shake'] },
      zoom_on_kills: { type: 'boolean' },
      callouts: { type: 'boolean' },
      slowmo_finale: { type: 'boolean' },
      intro_title: { type: 'string' },
      color_preset: { type: 'string', enum: Object.keys(COLOR_PRESETS) },
      highlight_ids: { type: 'array', items: { type: 'string' }, description: 'Optional subset of highlight ids' },
      style: { type: 'string', description: 'Optional editing style to copy: "Hype: fast cuts", "Cinematic: slow and moody", "Clean: whole plays", or the name of a style the user learned from a reference montage. Sets pacing, beat sync, transition mix and colour.' },
    }),
  },
  { name: 'remove_dead_time', description: 'Long-form edit of a full match: keep action, cut dead time. Creates a NEW project.', input_schema: obj({ asset_id: { type: 'string' }, aggressiveness: { type: 'number', description: '0 (keep most) .. 1 (only peak action). Default 0.4' } }, ['asset_id']) },
  { name: 'make_short', description: 'Turn one highlight into a vertical 9:16 YouTube Short (NEW project).', input_schema: obj({ highlight_id: { type: 'string' }, layout: { type: 'string', enum: ['blur-fit', 'center-crop', 'facecam-split'] }, hook: { type: 'string', description: 'Short hook text shown at the top for 3 s' } }, ['highlight_id']) },
  { name: 'add_text', description: 'Add a text overlay/callout to the current timeline.', input_schema: obj({ text: { type: 'string' }, preset: { type: 'string', enum: Object.keys(TEXT_PRESETS) }, start: { type: 'number' }, duration: { type: 'number' } }, ['text', 'start']) },
  {
    name: 'update_clip',
    description: 'Change properties of a media clip on the timeline.',
    input_schema: obj(
      {
        clip_id: { type: 'string' },
        speed: { type: 'number', description: '0.25..4 (0.5 = slow motion)' },
        volume: { type: 'number', description: '0..2' },
        color_preset: { type: 'string', enum: Object.keys(COLOR_PRESETS) },
        transition_in: { type: 'string', enum: ['none', 'fade', 'flash', 'zoom', 'whip', 'glitch', 'shake'] },
        fade_in: { type: 'number' },
        fade_out: { type: 'number' },
      },
      ['clip_id'],
    ),
  },
  { name: 'add_zoom', description: 'Add a zoom punch-in on a media clip at a timeline time.', input_schema: obj({ clip_id: { type: 'string' }, time: { type: 'number', description: 'Timeline seconds' }, scale: { type: 'number', description: 'Default 1.2' } }, ['clip_id', 'time']) },
  { name: 'split', description: 'Split clips at a timeline time (all tracks, or just the given clip).', input_schema: obj({ time: { type: 'number' }, clip_id: { type: 'string' } }, ['time']) },
  { name: 'delete_clips', description: 'Delete clips. ripple=true closes the gap.', input_schema: obj({ clip_ids: { type: 'array', items: { type: 'string' } }, ripple: { type: 'boolean' } }, ['clip_ids']) },
  { name: 'generate_captions', description: 'Transcribe speech locally (Whisper) into animated captions. Optionally only for given clip ids.', input_schema: obj({ clip_ids: { type: 'array', items: { type: 'string' } } }) },
  { name: 'add_facecam', description: 'Place a facecam/webcam asset over the gameplay with a layout.', input_schema: obj({ asset_id: { type: 'string' }, layout: { type: 'string', enum: ['br', 'bl', 'tl', 'circle', 'short-top'] } }, ['asset_id']) },
  { name: 'add_marker', description: 'Add a timeline marker (used for YouTube chapters).', input_schema: obj({ time: { type: 'number' }, label: { type: 'string' } }, ['time', 'label']) },
  { name: 'seek', description: 'Move the playhead so the user sees a moment.', input_schema: obj({ time: { type: 'number' } }, ['time']) },
];

function projectSummary() {
  const p = S().project;
  return {
    name: p.name,
    settings: p.settings,
    duration: Math.round(projectDuration(p) * 100) / 100,
    tracks: p.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      clips: t.clips.slice(0, 80).map((c) =>
        c.type === 'media'
          ? { id: c.id, asset: c.assetId, start: +c.start.toFixed(2), end: +clipEnd(c).toFixed(2), in: +c.in.toFixed(2), speed: c.speed, label: c.label }
          : { id: c.id, text: c.text.slice(0, 60), preset: c.preset, start: +c.start.toFixed(2), end: +clipEnd(c).toFixed(2) },
      ),
    })),
    markers: p.markers.map((m) => ({ time: m.time, label: m.label })),
    assets: p.assets.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      role: a.role,
      duration: Math.round(a.duration),
      analyzed: !!a.analysis,
      kills: a.analysis?.kills.length,
      highlights: a.analysis?.highlights.length,
      bpm: a.analysis?.bpm,
    })),
  };
}

async function runTool(name: string, input: Record<string, unknown>): Promise<unknown> {
  const s = S();
  switch (name) {
    case 'get_project':
      return projectSummary();
    case 'list_highlights':
      return allHighlightRefs().map(({ asset, highlight: h }) => ({ id: h.id, asset: asset.name, asset_id: asset.id, start: +h.start.toFixed(1), end: +h.end.toFixed(1), kills: h.kills, label: h.label, score: +h.score.toFixed(2) }));
    case 'analyze_asset': {
      const a = await analyzeAsset(String(input.asset_id));
      return { kills: a.analysis?.kills.length, highlights: a.analysis?.highlights.map((h) => ({ id: h.id, label: h.label, start: h.start, end: h.end })), bpm: a.analysis?.bpm };
    }
    case 'build_montage': {
      let style: MontageStyle | undefined;
      if (typeof input.style === 'string' && input.style.trim()) {
        style = await findStyle(input.style);
        if (!style) {
          const names = [...BUILTIN_STYLES, ...(await listStyles())].map((x) => x.name);
          return { error: `No style named "${input.style}". Available: ${names.join(', ')}` };
        }
      }
      const styleDefaults: Partial<ReturnType<typeof styleToOptions>> = style ? styleToOptions(style) : {};
      const p = await createMontage({
        style,
        targetLength: (input.target_length as number | undefined) ?? styleDefaults.targetLength,
        order: input.order as 'chronological' | undefined,
        transition: (input.transition as TransitionKind | undefined) ?? (style ? 'match' : undefined),
        zoomOnKills: input.zoom_on_kills as boolean | undefined,
        callouts: input.callouts as boolean | undefined,
        slowmoFinale: input.slowmo_finale as boolean | undefined,
        introTitle: (input.intro_title as string) ?? '',
        colorPreset: (input.color_preset as string | undefined) ?? styleDefaults.colorPreset,
        beatSync: styleDefaults.beatSync,
        highlightIds: input.highlight_ids as string[] | undefined,
      } as never);
      return { created: p.name, duration: projectDuration(p) };
    }
    case 'remove_dead_time': {
      const agg = typeof input.aggressiveness === 'number' ? input.aggressiveness : 0.4;
      const p = await cutDeadTime(String(input.asset_id), 0.1 + agg * 0.5, 1.5 - agg);
      return { created: p.name, duration: projectDuration(p) };
    }
    case 'make_short': {
      const p = await createShort(String(input.highlight_id), (input.layout as ShortLayout) ?? 'blur-fit', (input.hook as string) ?? '');
      return { created: p.name };
    }
    case 'add_text': {
      const preset = (input.preset as TextPreset) ?? 'callout';
      const track = s.project.tracks.find((t) => t.kind === 'text' && t.name !== 'Captions') ?? s.project.tracks.find((t) => t.kind === 'text');
      if (!track) throw new Error('No text track');
      const c = createTextClip(preset, String(input.text), Number(input.start), Number(input.duration ?? 2));
      s.addClip(track.id, c);
      return { clip_id: c.id };
    }
    case 'update_clip': {
      const id = String(input.clip_id);
      const f = findClip(s.project, id);
      if (!f || f.clip.type !== 'media') throw new Error('Media clip not found');
      s.updateClip(id, (c) => {
        const m = c as MediaClip;
        if (typeof input.speed === 'number') setClipSpeed(m, Math.min(4, Math.max(0.25, input.speed)));
        if (typeof input.volume === 'number') m.volume = input.volume;
        if (typeof input.color_preset === 'string' && COLOR_PRESETS[input.color_preset]) m.filters = { ...COLOR_PRESETS[input.color_preset].filters };
        if (typeof input.transition_in === 'string') m.transitionIn = { kind: input.transition_in as TransitionKind, duration: 0.3 };
        if (typeof input.fade_in === 'number') m.fadeIn = input.fade_in;
        if (typeof input.fade_out === 'number') m.fadeOut = input.fade_out;
      });
      return { ok: true };
    }
    case 'add_zoom': {
      const id = String(input.clip_id);
      s.updateClip(id, (c) => {
        const m = c as MediaClip;
        m.zooms.push({ id: uid('zm_'), at: Math.max(0, Number(input.time) - m.start), duration: 0.7, scale: Number(input.scale ?? 1.2), focusX: 0.5, focusY: 0.5 });
      });
      return { ok: true };
    }
    case 'split': {
      s.setTime(Number(input.time));
      s.select(input.clip_id ? [String(input.clip_id)] : []);
      s.splitAtPlayhead();
      return { ok: true, selection: S().selection };
    }
    case 'delete_clips':
      s.removeClips(input.clip_ids as string[], !!input.ripple);
      return { ok: true };
    case 'generate_captions':
      return { lines: await generateCaptions(input.clip_ids as string[] | undefined) };
    case 'add_facecam':
      applyFacecam(String(input.asset_id), String(input.layout ?? 'br'));
      return { ok: true };
    case 'add_marker':
      s.addMarker(Number(input.time), String(input.label));
      return { ok: true };
    case 'seek':
      s.setTime(Number(input.time));
      return { time: formatTime(S().currentTime) };
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

const SYSTEM = `You are ClutchCut's editing assistant for a gaming YouTube creator (mostly Valorant). You edit by calling tools.
- Call get_project first to see what exists. Times are seconds.
- Highlights only exist after analyze_asset; analyze gameplay recordings before building montages or shorts.
- Prefer building on detected highlights instead of guessing timestamps.
- Tools that create a NEW project switch the editor to it; later tool calls act on that new project.
- Kill detection is heuristic; if results look off, tell the user they can tune sensitivity in the AI tab.
- Keep replies short and friendly: say what you changed and suggest one next step.`;

export interface ChatEvent {
  kind: 'assistant' | 'tool' | 'error';
  text: string;
}

export async function runAssistant(history: Msg[], userText: string, onEvent: (e: ChatEvent) => void, signal?: AbortSignal): Promise<Msg[]> {
  const settings = useSettings.getState();
  if (settings.llmProvider !== 'anthropic') throw new Error('The edit assistant needs Claude. Add your Anthropic API key in Settings → AI.');
  const client = anthropicClient();
  const messages: Msg[] = [...history, { role: 'user', content: userText }];
  for (let turn = 0; turn < 16; turn++) {
    if (signal?.aborted) break;
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await client.beta.messages.create(
        {
          model: settings.anthropicModel,
          max_tokens: 16000,
          system: SYSTEM,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'medium' },
          tools: TOOLS.map((t) => ({ ...t, strict: true })),
          messages,
          ...fallbackParams(settings.anthropicModel),
        },
        { signal },
      );
    } catch (e) {
      throw new Error(describeError(e));
    }
    // keep the full content (incl. thinking blocks) so the conversation stays valid
    messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    for (const b of res.content) if (b.type === 'text' && b.text.trim()) onEvent({ kind: 'assistant', text: b.text });
    if (res.stop_reason === 'refusal') {
      onEvent({ kind: 'error', text: 'The model declined that request.' });
      break;
    }
    if (res.stop_reason === 'pause_turn') continue;
    if (res.stop_reason !== 'tool_use') break;
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const b of res.content) {
      if (b.type !== 'tool_use') continue;
      onEvent({ kind: 'tool', text: `⚙ ${b.name.replace(/_/g, ' ')}` });
      try {
        const out = await runTool(b.name, (b.input ?? {}) as Record<string, unknown>);
        results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out ?? { ok: true }).slice(0, 20000) });
      } catch (e) {
        results.push({ type: 'tool_result', tool_use_id: b.id, content: e instanceof Error ? e.message : String(e), is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return messages;
}
