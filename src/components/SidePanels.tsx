import { useEffect, useRef, useState } from 'react';
import { Bot, Circle, Copy, Image as ImageIcon, Loader2, Send, Sparkles, Square, Type, Video, Rocket } from 'lucide-react';
import type Anthropic from '@anthropic-ai/sdk';
import { useEditor } from '../store/editor';
import { useSettings } from '../store/settings';
import type { TextPreset } from '../types';
import { FACECAM_LAYOUTS, TEXT_PRESETS } from '../lib/presets';
import { chapterTime, downloadBlob, safeFilename } from '../lib/util';
import { createTextClip } from '../store/timelineOps';
import { applyFacecam } from '../ai/actions';
import { runAssistant, type ChatEvent } from '../ai/assistant';
import { fullDescription, generatePublishInfo, offlinePublishInfo } from '../ai/metadata';
import { llmReady } from '../ai/llm';
import { captionsToSrt } from '../ai/captions';
import { importFiles } from './MediaBin';
import { Empty, Section, Select, TextInput, guard } from './ui';

// ------------------------------------------------------------------ Text

const QUICK_TEXTS: { preset: TextPreset; text: string }[] = [
  { preset: 'callout', text: 'ACE!' },
  { preset: 'callout', text: 'CLUTCH' },
  { preset: 'callout', text: '1v4' },
  { preset: 'callout', text: 'HEADSHOT' },
  { preset: 'title', text: 'RANKED GRIND' },
  { preset: 'lowerthird', text: 'Agent: Jett · Map: Ascent' },
  { preset: 'counter', text: '3 ☠' },
  { preset: 'plain', text: 'wait for it…' },
];

export function TextPanel() {
  const [custom, setCustom] = useState('');
  const [preset, setPreset] = useState<TextPreset>('callout');
  const add = (p: TextPreset, text: string) => {
    const s = useEditor.getState();
    const track = s.project.tracks.find((t) => t.kind === 'text' && t.name !== 'Captions') ?? s.project.tracks.find((t) => t.kind === 'text');
    const trackId = track?.id ?? s.addTrack('text');
    const clip = createTextClip(p, text, s.currentTime, p === 'title' ? 2.5 : 1.8);
    s.addClip(trackId, clip);
    s.select([clip.id]);
  };
  return (
    <div className="panel">
      <h3><Type size={16} /> Text &amp; callouts</h3>
      <p className="hint">Added at the playhead. Select the text afterwards to restyle it or drag it on the preview.</p>
      <Section title="Custom">
        <TextInput value={custom} placeholder="Type something hype…" onChange={setCustom} />
        <div className="row">
          <Select value={preset} options={Object.entries(TEXT_PRESETS).map(([k, v]) => ({ value: k as TextPreset, label: v.label }))} onChange={setPreset} />
          <button className="primary" disabled={!custom.trim()} onClick={() => { add(preset, custom.trim()); setCustom(''); }}>Add</button>
        </div>
      </Section>
      <Section title="Quick add">
        <div className="grid2">
          {QUICK_TEXTS.map((q) => (
            <button key={q.text} onClick={() => add(q.preset, q.text)} style={{ justifyContent: 'center', fontFamily: TEXT_PRESETS[q.preset].style.font, fontStyle: TEXT_PRESETS[q.preset].style.italic ? 'italic' : 'normal' }}>
              {q.text}
            </button>
          ))}
        </div>
      </Section>
      <p className="hint">Want subtitles from your voice? Use <b>AI → Auto captions</b>.</p>
    </div>
  );
}

// ------------------------------------------------------------------ Facecam

export function FacecamPanel() {
  const assets = useEditor((s) => s.project.assets);
  const vertical = useEditor((s) => s.project.settings.height > s.project.settings.width);
  const cams = assets.filter((a) => a.kind === 'video');
  const [camId, setCamId] = useState('');
  const cam = cams.find((c) => c.id === camId) ?? cams.find((c) => c.role === 'facecam');
  return (
    <div className="panel">
      <h3><Video size={16} /> Facecam</h3>
      <p className="hint">Not showing your face yet? No problem — this tab is ready for when you do. Record a webcam clip here or import one from OBS, then pick a layout.</p>
      <WebcamRecorder />
      <Section title="Layout">
        {cams.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Import or record a webcam video first.</p>
        ) : (
          <>
            <Select label="Webcam video" value={cam?.id ?? ''} options={[{ value: '', label: 'Choose…' }, ...cams.map((c) => ({ value: c.id, label: c.name }))]} onChange={setCamId} />
            <div className="grid2">
              {FACECAM_LAYOUTS.filter((l) => !l.forVertical || vertical).map((l) => (
                <button key={l.id} disabled={!cam} onClick={() => cam && guard(async () => applyFacecam(cam.id, l.id))}>{l.label}</button>
              ))}
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 11 }}>Tip: align the webcam with gameplay by sliding its clip on the overlay track. Select it to change border color, glow, or circle mask.</p>
          </>
        )}
      </Section>
    </div>
  );
}

function WebcamRecorder() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream]);
  useEffect(() => {
    if (!rec) return;
    const t0 = Date.now();
    const i = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(i);
  }, [rec]);
  const start = async () => {
    const s = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: true });
    setStream(s);
    if (videoRef.current) videoRef.current.srcObject = s;
  };
  const record = () => {
    if (!stream) return;
    const chunks: Blob[] = [];
    const mime = ['video/mp4;codecs=avc1,mp4a', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    const r = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6_000_000 } : undefined);
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      const type = r.mimeType || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const file = new File(chunks, `facecam-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`, { type });
      void importFiles([file]);
    };
    r.start(1000);
    setRec(r);
    setSecs(0);
  };
  const stop = () => {
    rec?.stop();
    setRec(null);
  };
  return (
    <Section title="Record webcam">
      <video ref={videoRef} autoPlay muted playsInline style={{ width: '100%', borderRadius: 6, background: '#000', display: stream ? 'block' : 'none', transform: 'scaleX(-1)' }} />
      {!stream ? (
        <button onClick={() => guard(start)}><Video size={14} /> Turn on camera</button>
      ) : rec ? (
        <button className="primary" onClick={stop}><Square size={13} /> Stop · {secs}s</button>
      ) : (
        <div className="row">
          <button className="primary" onClick={record}><Circle size={13} /> Record</button>
          <button onClick={() => { stream.getTracks().forEach((t) => t.stop()); setStream(null); }}>Turn off</button>
        </div>
      )}
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>Great for adding reactions or voice-over to a finished edit. Recording is saved straight into your media bin.</p>
    </Section>
  );
}

// ------------------------------------------------------------------ Assistant

const SUGGESTIONS = [
  'Analyze my gameplay and build a 60 second montage with the best play at the end',
  'Make a YouTube Short from my best multi-kill with a hype hook',
  'Cut the dead time out of my full match',
  'Add captions and a slow-motion moment on the final kill',
];

export function AssistantPanel() {
  const provider = useSettings((s) => s.llmProvider);
  const hasKey = useSettings((s) => !!s.anthropicKey);
  const [log, setLog] = useState<{ role: 'user' | ChatEvent['kind']; text: string }[]>([]);
  const [history, setHistory] = useState<Anthropic.Beta.BetaMessageParam[]>([]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), [log]);

  const send = async (text: string) => {
    if (!text.trim() || running) return;
    setInput('');
    setLog((l) => [...l, { role: 'user', text }]);
    setRunning(true);
    abortRef.current = new AbortController();
    try {
      const next = await runAssistant(history, text, (e) => setLog((l) => [...l, { role: e.kind, text: e.text }]), abortRef.current.signal);
      setHistory(next);
    } catch (e) {
      setLog((l) => [...l, { role: 'error', text: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setRunning(false);
    }
  };

  if (provider !== 'anthropic' || !hasKey)
    return (
      <div className="panel">
        <h3><Bot size={16} /> Edit assistant</h3>
        <Empty icon={<Bot size={24} />} title="Edit by chatting">
          Describe the video you want (“60s montage, best clutch last, cut on the beat”) and the assistant edits for you using Claude. Add your Anthropic API key in Settings to turn it on. Every other feature works without it.
        </Empty>
        <button className="primary block" onClick={() => useEditor.getState().setUi({ showSettings: true })}>Open settings</button>
      </div>
    );

  return (
    <div className="panel chat">
      <h3><Bot size={16} /> Edit assistant</h3>
      <div className="chat-log">
        {log.length === 0 && (
          <div className="suggestions">
            <p className="hint">Tell me what to make. I can analyze recordings, build montages and Shorts, add text, zooms, captions and more.</p>
            {SUGGESTIONS.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
        {log.map((m, i) => <div key={i} className={`msg ${m.role}`}>{m.text}</div>)}
        {running && <div className="msg tool"><Loader2 size={12} className="spin" /> working…</div>}
        <div ref={endRef} />
      </div>
      <div className="chat-input">
        <textarea value={input} placeholder="e.g. make the third clip slow motion and add a TRIPLE KILL callout" onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); } }} />
        {running ? (
          <button onClick={() => abortRef.current?.abort()} title="Stop"><Square size={14} /></button>
        ) : (
          <button className="primary" onClick={() => send(input)} disabled={!input.trim()} title="Send"><Send size={14} /></button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Publish

export function PublishPanel() {
  const project = useEditor((s) => s.project);
  const provider = useSettings((s) => s.llmProvider);
  const [thumbTexts, setThumbTexts] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const info = project.publish;
  const setInfo = (p: typeof info) => useEditor.getState().edit((d) => { d.publish = p; });
  const copy = (t: string) => {
    void navigator.clipboard.writeText(t);
    useEditor.getState().toast('Copied!', 'success');
  };
  const generate = () =>
    guard(async () => {
      setLoading(true);
      try {
        if (llmReady()) {
          const r = await generatePublishInfo(project);
          setThumbTexts(r.thumbnailTexts);
          setInfo({ titles: r.titles, description: r.description, tags: r.tags, chapters: r.chapters });
        } else {
          setInfo(offlinePublishInfo(project));
          useEditor.getState().toast('Generated basic metadata. Connect Claude or Ollama in Settings for much better titles.');
        }
      } finally {
        setLoading(false);
      }
    });
  return (
    <div className="panel">
      <h3><Rocket size={16} /> Publish to YouTube</h3>
      <p className="hint">Draft your title, description, tags and chapters from what's in the edit{provider === 'none' ? ' (connect an AI provider in Settings for smarter results)' : ''}.</p>
      <button className="primary block" onClick={generate} disabled={loading}>{loading ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {info ? 'Regenerate' : 'Generate'} title, description &amp; tags</button>
      <div style={{ height: 10 }} />
      <button className="block" onClick={() => useEditor.getState().setUi({ showThumbnail: true })}><ImageIcon size={14} /> Open thumbnail studio</button>
      <div style={{ height: 10 }} />
      {info && (
        <>
          <Section title="Title options">
            {info.titles.map((t, i) => (
              <div key={i} className="copy-row">
                <span style={{ lineHeight: 1.4 }}>{t} <span className="muted" style={{ fontSize: 10 }}>({t.length})</span></span>
                <button className="icon" onClick={() => copy(t)} title="Copy"><Copy size={13} /></button>
              </div>
            ))}
          </Section>
          <Section title="Description" right={<button className="icon" onClick={() => copy(fullDescription(info))} title="Copy with chapters"><Copy size={13} /></button>}>
            <textarea rows={8} value={info.description} onChange={(e) => setInfo({ ...info, description: e.target.value })} />
            {info.chapters.length >= 3 ? (
              <pre style={{ margin: 0, fontSize: 11, color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>{info.chapters.map((c) => `${chapterTime(c.time)} ${c.title}`).join('\n')}</pre>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 11 }}>Add 3+ timeline markers (M) at least 10 s apart to get YouTube chapters.</p>
            )}
          </Section>
          <Section title="Tags" right={<button className="icon" onClick={() => copy(info.tags.join(', '))} title="Copy"><Copy size={13} /></button>}>
            <div className="chips">{info.tags.map((t) => <span key={t} className="chip">{t}</span>)}</div>
          </Section>
          {thumbTexts.length > 0 && (
            <Section title="Thumbnail text ideas">
              <div className="chips">{thumbTexts.map((t) => <span key={t} className="chip" onClick={() => copy(t)}>{t}</span>)}</div>
            </Section>
          )}
          <button className="small ghost" onClick={() => {
            const srt = captionsToSrt(project);
            if (srt) downloadBlob(new Blob([srt], { type: 'text/plain' }), `${safeFilename(project.name)}.srt`);
            else useEditor.getState().toast('No captions in this project.');
          }}>Download captions (.srt)</button>
        </>
      )}
    </div>
  );
}
