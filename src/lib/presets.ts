import type { ColorFilters, GamePreset, TextPreset, TextStyle, Transform } from '../types';
import { DEFAULT_FILTERS, DEFAULT_TRANSFORM } from '../types';

export const FONTS = [
  'Bebas Neue',
  'Anton',
  'Oswald',
  'Rajdhani',
  'Russo One',
  'Inter',
  'Impact',
  'Arial Black',
];

export const GOOGLE_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Anton&family=Bebas+Neue&family=Inter:wght@400;600;800&family=Oswald:wght@500;700&family=Rajdhani:wght@600;700&family=Russo+One&display=swap';

const base: TextStyle = {
  font: 'Inter',
  size: 64,
  color: '#ffffff',
  highlightColor: '#ffe14d',
  stroke: 0,
  strokeColor: '#000000',
  glow: 0,
  glowColor: '#ff4655',
  background: '',
  italic: false,
  weight: 800,
  align: 'center',
  uppercase: false,
};

export const TEXT_PRESETS: Record<TextPreset, { label: string; style: TextStyle; y: number; animation: import('../types').TextAnimation }> = {
  callout: {
    label: 'Kill callout',
    style: { ...base, font: 'Anton', size: 150, italic: true, stroke: 8, glow: 28, glowColor: '#ff4655', uppercase: true },
    y: 0.32,
    animation: 'pop',
  },
  caption: {
    label: 'Captions',
    style: { ...base, font: 'Inter', size: 62, stroke: 7, uppercase: true, highlightColor: '#ffe14d' },
    y: 0.8,
    animation: 'none',
  },
  title: {
    label: 'Big title',
    style: { ...base, font: 'Bebas Neue', size: 180, stroke: 0, glow: 40, glowColor: '#2ee6c5', uppercase: true, weight: 400 },
    y: 0.45,
    animation: 'glitch',
  },
  lowerthird: {
    label: 'Lower third',
    style: { ...base, font: 'Rajdhani', size: 56, background: 'rgba(15,17,23,0.82)', align: 'left', weight: 700 },
    y: 0.86,
    animation: 'slide',
  },
  counter: {
    label: 'Kill counter',
    style: { ...base, font: 'Russo One', size: 90, stroke: 6, glow: 20, glowColor: '#ffe14d', color: '#ffe14d', weight: 400 },
    y: 0.14,
    animation: 'bounce',
  },
  plain: { label: 'Plain text', style: { ...base }, y: 0.5, animation: 'fade' },
};

export const COLOR_PRESETS: Record<string, { label: string; filters: ColorFilters }> = {
  none: { label: 'None', filters: { ...DEFAULT_FILTERS } },
  vibrant: { label: 'Vibrant', filters: { ...DEFAULT_FILTERS, saturation: 1.35, contrast: 1.08, sharpen: 0.3 } },
  neon: { label: 'Neon pop', filters: { ...DEFAULT_FILTERS, saturation: 1.55, contrast: 1.15, brightness: 1.03, vignette: 0.25, sharpen: 0.4 } },
  cinematic: { label: 'Cinematic', filters: { ...DEFAULT_FILTERS, saturation: 0.9, contrast: 1.18, brightness: 0.96, vignette: 0.45 } },
  crisp: { label: 'Crisp & clear', filters: { ...DEFAULT_FILTERS, contrast: 1.1, sharpen: 0.6, saturation: 1.12 } },
  dramatic: { label: 'Clutch drama', filters: { ...DEFAULT_FILTERS, saturation: 0.6, contrast: 1.3, brightness: 0.92, vignette: 0.6 } },
  bw: { label: 'Black & white', filters: { ...DEFAULT_FILTERS, saturation: 0, contrast: 1.2 } },
};

export interface FormatPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  fps: number;
}

export const FORMAT_PRESETS: FormatPreset[] = [
  { id: 'yt1080p60', label: 'YouTube 1080p 60fps (16:9)', width: 1920, height: 1080, fps: 60 },
  { id: 'yt1440p60', label: 'YouTube 1440p 60fps (16:9)', width: 2560, height: 1440, fps: 60 },
  { id: 'yt4k60', label: 'YouTube 4K 60fps (16:9)', width: 3840, height: 2160, fps: 60 },
  { id: 'yt1080p30', label: 'YouTube 1080p 30fps (16:9)', width: 1920, height: 1080, fps: 30 },
  { id: 'shorts', label: 'YouTube Shorts / TikTok (9:16)', width: 1080, height: 1920, fps: 60 },
  { id: 'square', label: 'Square post (1:1)', width: 1080, height: 1080, fps: 30 },
];

/** Facecam layouts. Transform x/y are offsets of the clip center from the canvas center (fractions). */
export interface FacecamLayout {
  id: string;
  label: string;
  forVertical?: boolean;
  transform: Partial<Transform>;
  mask: 'none' | 'circle' | 'rounded';
  border: { width: number; color: string; glow: boolean };
}

export const FACECAM_LAYOUTS: FacecamLayout[] = [
  { id: 'br', label: 'Bottom-right corner', transform: { scale: 0.28, x: 0.34, y: 0.33, fit: 'cover' }, mask: 'rounded', border: { width: 4, color: '#ff4655', glow: true } },
  { id: 'bl', label: 'Bottom-left corner', transform: { scale: 0.28, x: -0.34, y: 0.33, fit: 'cover' }, mask: 'rounded', border: { width: 4, color: '#ff4655', glow: true } },
  { id: 'tl', label: 'Top-left corner', transform: { scale: 0.26, x: -0.35, y: -0.34, fit: 'cover' }, mask: 'rounded', border: { width: 4, color: '#2ee6c5', glow: true } },
  { id: 'circle', label: 'Circle bubble', transform: { scale: 0.26, x: 0.36, y: 0.3, fit: 'cover' }, mask: 'circle', border: { width: 6, color: '#ffffff', glow: true } },
  { id: 'short-top', label: 'Shorts: top band', forVertical: true, transform: { scale: 1, x: 0, y: -0.36, fit: 'cover', crop: { l: 0, t: 0.15, r: 0, b: 0.15 } }, mask: 'none', border: { width: 0, color: '#000000', glow: false } },
];

/**
 * Screen regions (fractions of the frame) where each game shows kill confirmations.
 * The AI kill detector watches these regions for sudden bright / saturated flashes.
 * These are heuristics and may need tuning per resolution / HUD settings.
 */
export interface GameRoi {
  label: string;
  /** Kill banner / hit marker area. */
  banner: { x: number; y: number; w: number; h: number };
  /** Kill feed area. */
  feed: { x: number; y: number; w: number; h: number };
  bannerWeight: number;
  feedWeight: number;
}

export const GAME_PRESETS: Record<GamePreset, GameRoi> = {
  valorant: {
    label: 'Valorant',
    banner: { x: 0.43, y: 0.68, w: 0.14, h: 0.16 },
    feed: { x: 0.74, y: 0.08, w: 0.25, h: 0.22 },
    bannerWeight: 0.65,
    feedWeight: 0.35,
  },
  cs2: {
    label: 'Counter-Strike 2',
    banner: { x: 0.45, y: 0.45, w: 0.1, h: 0.1 },
    feed: { x: 0.72, y: 0.04, w: 0.27, h: 0.2 },
    bannerWeight: 0.3,
    feedWeight: 0.7,
  },
  apex: {
    label: 'Apex Legends',
    banner: { x: 0.4, y: 0.6, w: 0.2, h: 0.12 },
    feed: { x: 0.72, y: 0.04, w: 0.27, h: 0.2 },
    bannerWeight: 0.5,
    feedWeight: 0.5,
  },
  fortnite: {
    label: 'Fortnite',
    banner: { x: 0.38, y: 0.62, w: 0.24, h: 0.1 },
    feed: { x: 0.0, y: 0.55, w: 0.3, h: 0.2 },
    bannerWeight: 0.6,
    feedWeight: 0.4,
  },
  generic: {
    label: 'Other / generic FPS',
    banner: { x: 0.42, y: 0.42, w: 0.16, h: 0.16 },
    feed: { x: 0.72, y: 0.04, w: 0.27, h: 0.2 },
    bannerWeight: 0.5,
    feedWeight: 0.5,
  },
};

export function killLabel(kills: number): string {
  if (kills >= 5) return 'ACE';
  if (kills === 4) return '4K';
  if (kills === 3) return '3K';
  if (kills === 2) return '2K';
  if (kills === 1) return 'Kill';
  return 'Big play';
}

export function calloutText(kills: number): string {
  if (kills >= 5) return 'ACE!';
  if (kills === 4) return 'QUADRA KILL';
  if (kills === 3) return 'TRIPLE KILL';
  if (kills === 2) return 'DOUBLE KILL';
  return '';
}

export { DEFAULT_TRANSFORM, DEFAULT_FILTERS };
