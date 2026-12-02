import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useEditor } from '../store/editor';

export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  const { label, value, min, max, step = 0.01, onChange, format } = props;
  return (
    <label className="field slider">
      <span className="field-label">
        {label}
        <em>{format ? format(value) : Math.round(value * 100) / 100}</em>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={() => useEditor.getState().checkpoint()}
        onKeyDown={() => useEditor.getState().checkpoint()}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </label>
  );
}

export function Select<T extends string>(props: { label?: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <label className="field">
      {props.label && <span className="field-label">{props.label}</span>}
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="toggle" title={props.hint}>
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

export function TextInput(props: { label?: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; multiline?: boolean }) {
  return (
    <label className="field">
      {props.label && <span className="field-label">{props.label}</span>}
      {props.multiline ? (
        <textarea value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} rows={3} />
      ) : (
        <input type={props.type ?? 'text'} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
      )}
    </label>
  );
}

export function ColorInput(props: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="field color">
      <span className="field-label">{props.label}</span>
      <input type="color" value={props.value.startsWith('#') ? props.value.slice(0, 7) : '#000000'} onPointerDown={() => useEditor.getState().checkpoint()} onChange={(e) => props.onChange(e.target.value)} />
    </label>
  );
}

export function Section(props: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="section">
      <header>
        <h4>{props.title}</h4>
        {props.right}
      </header>
      <div className="section-body">{props.children}</div>
    </section>
  );
}

export function Modal(props: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? 'wide' : ''}`} role="dialog" aria-label={props.title}>
        <header>
          <h3>{props.title}</h3>
          <button className="icon" onClick={props.onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{props.children}</div>
        {props.footer && <footer>{props.footer}</footer>}
      </div>
    </div>
  );
}

export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div className="progress">
      <div className="bar" style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
      {label && <span>{label}</span>}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}

/** Wraps an async action with toast error reporting. */
export async function guard<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return undefined;
    console.error(e);
    useEditor.getState().toast(e instanceof Error ? e.message : String(e), 'error');
    return undefined;
  }
}
