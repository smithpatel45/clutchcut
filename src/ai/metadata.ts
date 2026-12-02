// YouTube publishing helper: titles, description, tags, chapters, thumbnail text.
import type { Project, PublishInfo, TextClip } from '../types';
import { clipEnd } from '../types';
import { GAME_PRESETS } from '../lib/presets';
import { chapterTime, formatTime } from '../lib/util';
import { projectDuration } from '../store/timelineOps';
import { useSettings } from '../store/settings';
import { generateJson } from './llm';

export interface ChapterCandidate {
  time: number;
  hint: string;
}

/** YouTube chapters need: first at 0:00, at least 3, each at least 10 s long. */
export function chapterCandidates(p: Project): ChapterCandidate[] {
  const dur = projectDuration(p);
  const raw: ChapterCandidate[] = [{ time: 0, hint: 'Intro' }];
  for (const m of p.markers) raw.push({ time: m.time, hint: m.label });
  const video = p.tracks.find((t) => t.kind === 'video');
  for (const c of video?.clips ?? []) if (c.type === 'media' && c.label) raw.push({ time: c.start, hint: c.label });
  raw.sort((a, b) => a.time - b.time);
  const out: ChapterCandidate[] = [];
  for (const c of raw) {
    const last = out[out.length - 1];
    if (last && c.time - last.time < 10) continue;
    if (dur - c.time < 10 && out.length) continue;
    out.push(c);
  }
  return out.length >= 3 ? out : [];
}

export function projectFacts(p: Project) {
  const s = useSettings.getState();
  const dur = projectDuration(p);
  const games = new Set(p.assets.map((a) => a.analysis?.game).filter(Boolean));
  const game = games.size ? [...games].map((g) => GAME_PRESETS[g!].label).join(', ') : GAME_PRESETS[s.defaultGame].label;
  const labels = p.tracks.flatMap((t) => t.clips).filter((c) => c.type === 'media' && c.label).map((c) => c.label!);
  const callouts = p.tracks.flatMap((t) => t.clips).filter((c): c is TextClip => c.type === 'text' && c.preset !== 'caption').map((c) => c.text);
  const transcript = p.tracks
    .flatMap((t) => t.clips)
    .filter((c): c is TextClip => c.type === 'text' && c.preset === 'caption')
    .sort((a, b) => a.start - b.start)
    .map((c) => c.text)
    .join(' ')
    .slice(0, 6000);
  return {
    title: p.name,
    game,
    duration: formatTime(dur, false),
    isShort: p.settings.height > p.settings.width,
    highlightLabels: labels,
    onScreenText: callouts,
    transcript,
    channel: s.channelName,
    style: s.channelStyle,
  };
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['titles', 'description', 'tags', 'thumbnailTexts', 'chapterTitles'],
  properties: {
    titles: { type: 'array', items: { type: 'string' }, description: '5 title options, under 70 characters each' },
    description: { type: 'string', description: 'YouTube description WITHOUT the chapter list (it is appended automatically)' },
    tags: { type: 'array', items: { type: 'string' }, description: '15-25 search tags' },
    thumbnailTexts: { type: 'array', items: { type: 'string' }, description: '5 punchy thumbnail texts, 1-4 words each' },
    chapterTitles: { type: 'array', items: { type: 'string' }, description: 'One short title per chapter candidate, same order' },
  },
};

export interface GeneratedMeta extends PublishInfo {
  thumbnailTexts: string[];
}

export async function generatePublishInfo(p: Project): Promise<GeneratedMeta> {
  const facts = projectFacts(p);
  const chapters = chapterCandidates(p);
  const system =
    'You write YouTube metadata for a gaming channel. Write titles that are specific and exciting without being misleading clickbait: never claim things the facts do not support (e.g. do not say "ACE" unless an ACE/5K is listed). Match the creator\'s style. Do not mention that AI was used.';
  const prompt = `Video facts (JSON):\n${JSON.stringify(facts, null, 2)}\n\nChapter candidates (time in seconds + hint):\n${JSON.stringify(chapters)}\n\n${
    facts.isShort ? 'This is a YouTube Short: titles under 50 characters, add #shorts to the description, 2-3 hashtags.' : 'This is a regular long-form video. Description: 2 short paragraphs + 3 relevant hashtags at the end.'
  }`;
  const out = await generateJson<{ titles: string[]; description: string; tags: string[]; thumbnailTexts: string[]; chapterTitles: string[] }>(system, prompt, SCHEMA);
  return {
    titles: out.titles.slice(0, 6),
    description: out.description,
    tags: out.tags.slice(0, 30),
    thumbnailTexts: out.thumbnailTexts.slice(0, 6),
    chapters: chapters.map((c, i) => ({ time: c.time, title: out.chapterTitles[i] || c.hint })),
  };
}

/** Description with chapters appended in YouTube's format. */
export function fullDescription(info: PublishInfo): string {
  let d = info.description.trim();
  if (info.chapters.length >= 3) d += '\n\n' + info.chapters.map((c) => `${chapterTime(c.time)} ${c.title}`).join('\n');
  return d;
}

/** Works without any LLM: deterministic metadata from the analysis. */
export function offlinePublishInfo(p: Project): PublishInfo {
  const facts = projectFacts(p);
  const best = facts.highlightLabels.find((l) => l === 'ACE') ?? facts.highlightLabels.find((l) => /\dK/.test(l)) ?? 'Highlights';
  const titles = facts.isShort
    ? [`${best} in ${facts.game} 🔥`, `Wait for the end… ${best}`, `This ${best} was clean`]
    : [`${facts.game} Highlights — ${best}${facts.highlightLabels.length > 1 ? ` + ${facts.highlightLabels.length - 1} more plays` : ''}`, `My Best ${facts.game} Plays (${best})`, `${facts.game} Montage | ${best}`];
  const chapters = chapterCandidates(p).map((c) => ({ time: c.time, title: c.hint }));
  return {
    titles,
    description: `${facts.game} gameplay highlights${facts.channel ? ` from ${facts.channel}` : ''}.\n\nLike & subscribe for more!\n\n#${facts.game.replace(/\s+/g, '')} #gaming${facts.isShort ? ' #shorts' : ''}`,
    tags: [facts.game, `${facts.game} highlights`, `${facts.game} montage`, 'gaming', 'fps', best, 'clutch', 'gameplay'],
    chapters,
  };
}

export function totalDuration(p: Project) {
  return p.tracks.reduce((m, t) => Math.max(m, ...t.clips.map(clipEnd)), 0);
}
