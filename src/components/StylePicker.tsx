import { useEffect, useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { useEditor } from '../store/editor';
import { deleteStyle, listStyles } from '../store/persist';
import { learnStyle } from '../ai/actions';
import { BUILTIN_STYLES, styleFilters, type CutKind, type MontageStyle } from '../ai/style';
import type { ColorStats } from '../types';
import { Progress, Select, guard } from './ui';

const MIX_COLORS: Record<CutKind, string> = { cut: 'var(--muted)', flash: 'var(--accent-3)', fade: 'var(--accent-2)' };
const MIX_LABELS: Record<CutKind, string> = { cut: 'hard cut', flash: 'flash', fade: 'fade' };

/** Choose a montage style: built-in, or learned from a reference montage the user likes. */
export function StylePicker(props: { style?: MontageStyle; onChange: (s: MontageStyle | undefined) => void; sourceColor?: ColorStats }) {
  const [saved, setSaved] = useState<MontageStyle[]>([]);
  const busy = useEditor((s) => s.busy.style);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    listStyles().then(setSaved).catch(() => setSaved([]));
  }, []);
  const all = [...BUILTIN_STYLES, ...saved];
  const learn = (file: File) =>
    guard(async () => {
      const style = await learnStyle(file);
      setSaved(await listStyles());
      props.onChange(style);
    });

  return (
    <div className="style-picker">
      <Select
        label="Edit style"
        value={props.style?.id ?? ''}
        options={[
          { value: '', label: 'Default (ClutchCut rules)' },
          ...BUILTIN_STYLES.map((s) => ({ value: s.id, label: s.name })),
          ...saved.map((s) => ({ value: s.id, label: `★ ${s.name}` })),
        ]}
        onChange={(id) => props.onChange(all.find((s) => s.id === id))}
      />
      <button className="small block" disabled={!!busy} onClick={() => fileRef.current?.click()} title="Pick a montage video you love: yours or a creator's">
        <Upload size={13} /> Match a montage I like…
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="video/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) learn(f);
        }}
      />
      {busy && (
        <div>
          <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{busy.label}</div>
          <Progress value={busy.progress} />
        </div>
      )}
      {props.style && (
        <StyleCard
          style={props.style}
          sourceColor={props.sourceColor}
          onDelete={
            props.style.builtin
              ? undefined
              : () =>
                  guard(async () => {
                    await deleteStyle(props.style!.id);
                    setSaved(await listStyles());
                    props.onChange(undefined);
                  })
          }
        />
      )}
      <p className="muted" style={{ margin: 0, fontSize: 11 }}>
        ClutchCut measures the pacing, cuts on the beat, transitions and colour. Only those numbers are saved; the video itself isn't stored or reused.
      </p>
    </div>
  );
}

function StyleCard({ style, sourceColor, onDelete }: { style: MontageStyle; sourceColor?: ColorStats; onDelete?: () => void }) {
  const mix = (Object.keys(style.transitions) as CutKind[]).filter((k) => style.transitions[k] > 0.005);
  const maxPace = Math.max(...style.pacing, 1);
  const grade = styleFilters(style, sourceColor);
  const pct = (v: number) => `${v >= 1 ? '+' : '−'}${Math.round(Math.abs(v - 1) * 100)}%`;
  return (
    <div className="style-card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong style={{ fontSize: 12 }}>{style.name}</strong>
        {onDelete && (
          <button className="icon" title="Delete this style" onClick={onDelete}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
      <div className="row">
        <span className="tag">{style.shotMedian.toFixed(1)}s shots</span>
        <span className="tag">{style.cutsPerMinute} cuts/min</span>
        {!style.builtin && style.bpm > 0 && <span className="tag">{Math.round(style.bpm)} BPM</span>}
        {(style.builtin || style.bpm > 0) && <span className="tag" title="How much more often cuts land on a music hit than chance">{Math.round(style.beatSync * 100)}% on the beat</span>}
      </div>
      <div className="field">
        <span className="field-label">
          <span>Shot length, start → end</span>
          <span>{style.pacing[4] < style.pacing[0] * 0.9 ? 'speeds up' : style.pacing[4] > style.pacing[0] * 1.1 ? 'slows down' : 'steady'}</span>
        </span>
        <div className="pace-bars">
          {style.pacing.map((v, i) => (
            <div key={i} style={{ height: `${Math.max(12, (v / maxPace) * 100)}%` }} title={`${(style.shotMedian * v).toFixed(1)}s`} />
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label">Transitions</span>
        <div className="mix-bar">
          {mix.map((k) => (
            <div key={k} style={{ flex: style.transitions[k], background: MIX_COLORS[k] }} />
          ))}
        </div>
        <span className="muted" style={{ fontSize: 11 }}>{mix.map((k) => `${Math.round(style.transitions[k] * 100)}% ${MIX_LABELS[k]}`).join(' · ')}</span>
      </div>
      {(style.color || style.filters) && (
        <span className="muted" style={{ fontSize: 11 }}>
          Colour: brightness {pct(grade.brightness)} · contrast {pct(grade.contrast)} · saturation {pct(grade.saturation)}
          {grade.vignette > 0.02 ? ` · vignette ${grade.vignette.toFixed(2)}` : ''}
        </span>
      )}
    </div>
  );
}
