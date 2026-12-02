// ClutchCut project data model.
// All times are in seconds. "Timeline time" = position in the edited video,
// "source time" = position inside the original media file.

export type AssetKind = 'video' | 'audio' | 'image';

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  mime: string;
  size: number;
  duration: number; // seconds (images: 0)
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  /** Small JPEG data URL for the media bin. */
  thumbnail?: string;
  /** Peak envelope (0..1) sampled at WAVEFORM_RATE values/sec, for timeline drawing. */
  waveform?: number[];
  /** Role hint so the AI tools know what this is. */
  role?: 'gameplay' | 'facecam' | 'music' | 'sfx' | 'other';
  /** Results of AI analysis, if run. */
  analysis?: AssetAnalysis;
}

export const WAVEFORM_RATE = 20;

export interface AssetAnalysis {
  version: number;
  /** Sample rate of the series below (values per second). */
  rate: number;
  loudness: number[]; // normalized 0..1 RMS
  onset: number[]; // normalized 0..1 spectral flux (transients: gunshots, abilities)
  motion: number[]; // normalized 0..1 frame difference
  killSignal: number[]; // normalized 0..1 kill-banner / killfeed ROI activity
  /** Detected discrete kill events in source seconds. */
  kills: number[];
  /** Fused 0..1 "action score". */
  action: number[];
  highlights: Highlight[];
  /** Best thumbnail candidate times (source seconds). */
  thumbnailTimes: number[];
  /** Beat times in seconds (for music assets). */
  beats?: number[];
  bpm?: number;
  /** Typical look of the footage (medians), used to colour-match it to a reference style. */
  color?: ColorStats;
  game: GamePreset;
  analyzedAt: number;
}

/** Absolute look statistics of a video, all 0..1. */
export interface ColorStats {
  luma: number; // mean brightness
  contrast: number; // brightness standard deviation
  saturation: number; // mean HSV saturation
  vignette: number; // centre minus edge brightness
}

export interface Highlight {
  id: string;
  start: number; // source seconds
  end: number;
  score: number; // 0..1
  kills: number; // estimated kills in this window
  label: string; // e.g. "3K", "Big play"
  peak: number; // most intense moment (source seconds)
}

export type GamePreset = 'valorant' | 'cs2' | 'apex' | 'fortnite' | 'generic';

export type TrackKind = 'video' | 'overlay' | 'audio' | 'text';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
  clips: Clip[];
}

export interface Transform {
  x: number; // center offset as fraction of canvas width (-0.5..0.5 = edge)
  y: number;
  scale: number; // 1 = "fit" the canvas
  rotation: number; // degrees
  fit: 'contain' | 'cover' | 'blur-fill';
  crop: { l: number; t: number; r: number; b: number }; // fractions 0..1 trimmed from each side
}

export interface ColorFilters {
  brightness: number; // 1 = neutral
  contrast: number;
  saturation: number;
  hue: number; // degrees
  blur: number; // px at 1080p
  vignette: number; // 0..1
  sharpen: number; // 0..1 (approximated with contrast pop)
}

export type TransitionKind = 'none' | 'fade' | 'flash' | 'zoom' | 'whip' | 'glitch' | 'shake';

export interface Transition {
  kind: TransitionKind;
  duration: number;
}

/** A short zoom "punch-in", typically placed on kills. Time is relative to clip start (timeline seconds). */
export interface ZoomPunch {
  id: string;
  at: number;
  duration: number;
  scale: number; // e.g. 1.25
  focusX: number; // 0..1 point to zoom into
  focusY: number;
}

export interface MediaClip {
  id: string;
  type: 'media';
  assetId: string;
  start: number; // timeline seconds
  duration: number; // timeline seconds
  in: number; // source seconds where the clip starts
  speed: number; // 1 = normal, 0.5 = slow-mo
  volume: number; // 0..2
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  transform: Transform;
  filters: ColorFilters;
  mask: 'none' | 'circle' | 'rounded';
  border: { width: number; color: string; glow: boolean };
  opacity: number;
  transitionIn: Transition;
  transitionOut: Transition;
  zooms: ZoomPunch[];
  shake: number; // 0..1 continuous camera shake
  label?: string;
}

export type TextPreset = 'callout' | 'caption' | 'title' | 'lowerthird' | 'counter' | 'plain';
export type TextAnimation = 'none' | 'pop' | 'slide' | 'fade' | 'glitch' | 'typewriter' | 'bounce';

export interface TextStyle {
  font: string;
  size: number; // px at 1080p height
  color: string;
  highlightColor: string; // active word color for captions
  stroke: number;
  strokeColor: string;
  glow: number;
  glowColor: string;
  background: string; // '' = none
  italic: boolean;
  weight: number;
  align: 'left' | 'center' | 'right';
  uppercase: boolean;
}

export interface CaptionWord {
  text: string;
  start: number; // relative to clip start
  end: number;
}

export interface TextClip {
  id: string;
  type: 'text';
  start: number;
  duration: number;
  text: string;
  preset: TextPreset;
  style: TextStyle;
  x: number; // 0..1 of canvas
  y: number;
  animation: TextAnimation;
  words?: CaptionWord[]; // for word-by-word captions
  label?: string;
}

export type Clip = MediaClip | TextClip;

export interface Marker {
  id: string;
  time: number;
  label: string;
  color: string;
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  background: string;
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  settings: ProjectSettings;
  tracks: Track[]; // index 0 = top-most layer
  assets: Asset[];
  markers: Marker[];
  /** YouTube metadata drafted by the AI tools. */
  publish?: PublishInfo;
}

export interface PublishInfo {
  titles: string[];
  description: string;
  tags: string[];
  chapters: { time: number; title: string }[];
}

export interface Selection {
  clipIds: string[];
}

export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  fit: 'contain',
  crop: { l: 0, t: 0, r: 0, b: 0 },
};

export const DEFAULT_FILTERS: ColorFilters = {
  brightness: 1,
  contrast: 1,
  saturation: 1,
  hue: 0,
  blur: 0,
  vignette: 0,
  sharpen: 0,
};

export function clipEnd(c: { start: number; duration: number }): number {
  return c.start + c.duration;
}
