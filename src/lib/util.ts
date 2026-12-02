import { current, isDraft } from 'immer';

export function uid(prefix = ''): string {
  const r = crypto.getRandomValues(new Uint32Array(2));
  return prefix + r[0].toString(36) + r[1].toString(36);
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 75.5 -> "1:15.50" (or "1:15" when precise=false) */
export function formatTime(t: number, precise = true): string {
  if (!isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = precise ? s.toFixed(2).padStart(5, '0') : Math.floor(s).toString().padStart(2, '0');
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** YouTube chapter timestamp format: 0:00, 1:05, 1:02:03 */
export function chapterTime(t: number): string {
  return formatTime(Math.floor(t), false);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

/** Deterministic pseudo-random in [-1, 1] for a given seed (used for shake so preview == export). */
export function noise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/** Moving-average smoothing. */
export function smooth(arr: number[], radius: number): number[] {
  if (radius <= 0) return arr.slice();
  const out = new Array(arr.length).fill(0);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < arr.length + radius; i++) {
    if (i < arr.length) {
      sum += arr[i];
      count++;
    }
    if (i - 2 * radius - 1 >= 0) {
      sum -= arr[i - 2 * radius - 1];
      count--;
    }
    const center = i - radius;
    if (center >= 0 && center < arr.length) out[center] = sum / count;
  }
  return out;
}

/** Normalize to 0..1 using a robust percentile range so one huge spike doesn't flatten everything. */
export function normalize(arr: number[], lowPct = 0.05, highPct = 0.995): number[] {
  if (arr.length === 0) return [];
  const sorted = arr.slice().sort((a, b) => a - b);
  const lo = sorted[Math.floor((sorted.length - 1) * lowPct)];
  const hi = sorted[Math.floor((sorted.length - 1) * highPct)];
  const range = hi - lo || 1;
  return arr.map((v) => clamp((v - lo) / range, 0, 1));
}

export function percentile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const sorted = arr.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * p)];
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function safeFilename(name: string): string {
  return name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'clutchcut';
}

/** Deep copy that also works on immer drafts (structuredClone can't clone Proxies). */
export function deepClone<T>(v: T): T {
  return structuredClone(isDraft(v) ? (current(v as never) as T) : v);
}
