import { useRef, useState } from 'react';
import { AudioLines, Image as ImageIcon, Loader2, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { useEditor } from '../store/editor';
import type { Asset } from '../types';
import { computeWaveform, kindFromFile, probeFile } from '../engine/media';
import { saveMedia } from '../store/persist';
import { createMediaClip, trackEnd } from '../store/timelineOps';
import { formatBytes, formatTime } from '../lib/util';
import { analyzeAsset, applyFacecam } from '../ai/actions';
import { ASSET_MIME } from './Timeline';
import { Empty, guard } from './ui';

/** Import files: probe metadata, store locally, compute waveforms in the background. Re-links missing media. */
export async function importFiles(list: FileList | File[]) {
  const st = useEditor.getState();
  const files = Array.from(list).filter((f) => kindFromFile(f));
  if (!files.length) {
    st.toast('No supported media found. Use MP4/MOV/MKV/WebM video, MP3/WAV/M4A audio or PNG/JPG images.', 'error');
    return;
  }
  for (const file of files) {
    const key = `import:${file.name}`;
    st.setBusy(key, `Importing ${file.name}`, 0.1);
    try {
      // relink a missing asset with the same name+size
      const existing = useEditor.getState().project.assets.find((a) => a.name === file.name && a.size === file.size);
      if (existing) {
        useEditor.getState().setFile(existing.id, file);
        await saveMedia(existing.id, file);
        st.toast(`Re-linked ${file.name}`, 'success');
        continue;
      }
      const asset = await probeFile(file);
      useEditor.getState().addAsset(asset, file);
      void saveMedia(asset.id, file);
      if (asset.hasAudio) {
        computeWaveform(file, (p) => st.setBusy(key, `Reading audio of ${file.name}`, p)).then((wf) => {
          if (wf) useEditor.getState().updateAsset(asset.id, { waveform: wf });
          st.setBusy(key, null);
        });
      } else st.setBusy(key, null);
      // first gameplay clip on an empty timeline: drop it in for convenience and match the frame rate
      const s = useEditor.getState();
      const video = s.project.tracks.find((t) => t.kind === 'video');
      if (asset.kind === 'video' && asset.role === 'gameplay' && video && video.clips.length === 0 && s.project.tracks.every((t) => t.clips.length === 0)) {
        if (asset.fps && asset.fps <= 30) s.edit((p) => { p.settings.fps = 30; }, { skipHistory: true });
        s.addClip(video.id, createMediaClip(asset, 0));
      }
    } catch (e) {
      st.setBusy(key, null);
      st.toast(`Couldn't import ${file.name}: ${e instanceof Error ? e.message : e}`, 'error');
    }
  }
}

export function addAssetToTimeline(asset: Asset) {
  const s = useEditor.getState();
  if (asset.role === 'facecam' && asset.kind === 'video') {
    applyFacecam(asset.id, s.project.settings.height > s.project.settings.width ? 'short-top' : 'br');
    return;
  }
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  let track = s.project.tracks.find((t) => t.kind === kind);
  if (!track) track = s.project.tracks.find((t) => t.id === s.addTrack(kind));
  if (!track) return;
  const clip = createMediaClip(asset, trackEnd(track));
  s.addClip(track.id, clip);
  s.select([clip.id]);
}

export function MediaBin() {
  const assets = useEditor((s) => s.project.assets);
  const files = useEditor((s) => s.files);
  const busy = useEditor((s) => s.busy);
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  return (
    <div className="panel">
      <h3><Upload size={16} /> Media</h3>
      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          void importFiles(e.dataTransfer.files);
        }}
      >
        <Upload size={22} />
        <div style={{ marginTop: 6 }}><b>Drop gameplay, facecam, music</b></div>
        <div style={{ fontSize: 11, marginTop: 4 }}>or click to browse · files stay on your computer</div>
        <input ref={inputRef} type="file" multiple hidden accept="video/*,audio/*,image/*,.mkv" onChange={(e) => e.target.files && importFiles(e.target.files).then(() => (e.target.value = ''))} />
      </div>

      {assets.length === 0 ? (
        <Empty title="No media yet">
          Import your OBS / ShadowPlay / Medal recordings. Tip: name your webcam file with “facecam” and it is auto-tagged.
          <br />
          <button className="small" style={{ marginTop: 10 }} onClick={() => guard(async () => {
            const st = useEditor.getState();
            const { makeDemoClip } = await import('../engine/demoClip');
            try {
              const f = await makeDemoClip((p) => st.setBusy('demo', 'Generating demo gameplay', p));
              await importFiles([f]);
            } finally {
              st.setBusy('demo', null);
            }
          })}>No recording handy? Try a demo clip</button>
        </Empty>
      ) : (
        <div className="assets">
          {assets.map((a) => {
            const missing = !files[a.id];
            const analyzing = !!busy[`analyze:${a.id}`];
            return (
              <div
                key={a.id}
                className={`asset ${missing ? 'missing' : ''}`}
                draggable={!missing}
                onDragStart={(e) => {
                  e.dataTransfer.setData(ASSET_MIME, a.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onDoubleClick={() => !missing && addAssetToTimeline(a)}
                title="Drag onto the timeline, or double-click to append"
              >
                <div className="thumb" style={a.thumbnail ? { backgroundImage: `url(${a.thumbnail})` } : undefined}>
                  {!a.thumbnail && (a.kind === 'audio' ? <AudioLines size={22} /> : <ImageIcon size={22} />)}
                  {a.duration > 0 && <span className="dur">{formatTime(a.duration, false)}</span>}
                </div>
                <div className="meta">
                  <span className="name" title={a.name}>{a.name}</span>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {a.kind === 'video' ? `${a.width}×${a.height} · ${a.fps}fps · ` : ''}{formatBytes(a.size)}
                    {missing && <b style={{ color: 'var(--danger)' }}> · missing — re-import to relink</b>}
                  </span>
                  <div className="row" style={{ gap: 4 }}>
                    <select value={a.role ?? 'other'} onChange={(e) => useEditor.getState().updateAsset(a.id, { role: e.target.value as Asset['role'] })} title="What is this file?">
                      {a.kind !== 'audio' && <option value="gameplay">Gameplay</option>}
                      {a.kind === 'video' && <option value="facecam">Facecam</option>}
                      {a.kind === 'audio' && <option value="music">Music</option>}
                      {a.kind !== 'image' && <option value="sfx">SFX</option>}
                      <option value="other">Other</option>
                    </select>
                    {a.analysis && a.kind !== 'audio' && <span className="tag red">{a.analysis.kills.length} kills</span>}
                    {a.analysis?.bpm ? <span className="tag teal">{a.analysis.bpm} BPM</span> : null}
                  </div>
                  <div className="actions">
                    <button className="small" disabled={missing} onClick={() => addAssetToTimeline(a)} title="Add to timeline"><Plus size={12} /> Add</button>
                    {(a.kind === 'video' && a.role !== 'facecam') || a.kind === 'audio' ? (
                      <button className="small teal" disabled={missing || analyzing} onClick={() => guard(() => analyzeAsset(a.id))} title={a.kind === 'audio' ? 'Detect the beat for beat-synced cuts' : 'Find kills & highlights with AI'}>
                        {analyzing ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />} {a.analysis ? 'Re-analyze' : a.kind === 'audio' ? 'Find beat' : 'Analyze'}
                      </button>
                    ) : null}
                    <button className="small icon danger" onClick={() => confirm(`Remove ${a.name} from this project? Clips using it are removed too.`) && useEditor.getState().removeAsset(a.id)} title="Remove"><Trash2 size={12} /></button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
