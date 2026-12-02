import type { MediaClip, Project, TextClip } from '../types';
import { clipEnd } from '../types';
import { createTextClip } from '../store/timelineOps';
import type { CaptionMsg, CaptionRequest, Word } from './captions.worker';

export type { Word };

export const WHISPER_MODELS = [
  { id: 'Xenova/whisper-tiny.en', label: 'Tiny (English, fastest, ~40 MB)' },
  { id: 'Xenova/whisper-base.en', label: 'Base (English, balanced, ~80 MB)' },
  { id: 'Xenova/whisper-base', label: 'Base (multilingual: Hindi, Spanish…)' },
  { id: 'Xenova/whisper-small', label: 'Small (multilingual, best, ~250 MB)' },
];

let worker: Worker | null = null;

export function transcribe(req: Omit<CaptionRequest, 'type'>, onProgress: (stage: string, p: number) => void): Promise<{ words: Word[]; text: string }> {
  if (!worker) worker = new Worker(new URL('./captions.worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  return new Promise((resolve, reject) => {
    w.onmessage = (ev: MessageEvent<CaptionMsg>) => {
      const m = ev.data;
      if (m.type === 'progress') onProgress(m.stage, m.progress);
      else if (m.type === 'done') resolve({ words: m.words, text: m.text });
      else reject(new Error(m.message));
    };
    w.onerror = (e) => {
      worker = null;
      reject(new Error(e.message || 'Caption worker crashed'));
    };
    w.postMessage({ type: 'transcribe', ...req } satisfies CaptionRequest);
  });
}

/** Groups words into short caption phrases and maps source time -> timeline time for a clip. */
export function wordsToCaptionClips(words: Word[], clip: MediaClip, maxWords = 8, styleFrom?: Partial<TextClip>): TextClip[] {
  const toTl = (s: number) => clip.start + (s - clip.in) / clip.speed;
  const out: TextClip[] = [];
  let group: Word[] = [];
  const flush = () => {
    if (!group.length) return;
    const start = Math.max(clip.start, toTl(group[0].start));
    const end = Math.min(clipEnd(clip), toTl(group[group.length - 1].end) + 0.15);
    if (end - start > 0.1) {
      const tc = createTextClip('caption', group.map((w) => w.text).join(' '), start, end - start, styleFrom);
      tc.words = group.map((w) => ({ text: w.text, start: Math.max(0, toTl(w.start) - start), end: Math.max(0.05, toTl(w.end) - start) }));
      out.push(tc);
    }
    group = [];
  };
  for (const w of words) {
    const prev = group[group.length - 1];
    if (prev && (w.start - prev.end > 0.7 || group.length >= maxWords || /[.!?]$/.test(prev.text))) flush();
    group.push(w);
  }
  flush();
  return out;
}

function srtTime(t: number): string {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}

/** All caption-preset text clips as an .srt file (upload to YouTube as subtitles). */
export function captionsToSrt(p: Project): string {
  const clips = p.tracks.flatMap((t) => t.clips).filter((c): c is TextClip => c.type === 'text' && c.preset === 'caption').sort((a, b) => a.start - b.start);
  return clips.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(clipEnd(c))}\n${c.text}\n`).join('\n');
}
