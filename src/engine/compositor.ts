// Frame compositor: draws the whole timeline at time t onto a 2D canvas.
// The same function powers the live preview and the final export, so what you see is what you get.
import type { Asset, ColorFilters, MediaClip, Project, Transition } from '../types';
import { clipEnd } from '../types';
import { sourceTime } from '../store/timelineOps';
import { clamp, easeOutBack, easeOutCubic, noise } from '../lib/util';
import { renderTextClip, roundRect } from './text';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface FrameSource {
  image: CanvasImageSource;
  width: number;
  height: number;
}

/** Returns the decoded frame for `clip` at source time `srcTime`, or null if not ready. */
export type FrameProvider = (clip: MediaClip, asset: Asset, srcTime: number) => FrameSource | null;

let blurCanvas: OffscreenCanvas | null = null;

export function filterString(f: ColorFilters, unit: number): string {
  const parts: string[] = [];
  const contrast = f.contrast * (1 + f.sharpen * 0.08);
  if (f.brightness !== 1) parts.push(`brightness(${f.brightness})`);
  if (contrast !== 1) parts.push(`contrast(${contrast})`);
  if (f.saturation !== 1) parts.push(`saturate(${f.saturation})`);
  if (f.hue) parts.push(`hue-rotate(${f.hue}deg)`);
  if (f.blur > 0) parts.push(`blur(${f.blur * unit}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

/** Zoom-punch scale at local clip time. */
export function zoomAt(clip: MediaClip, local: number): { s: number; fx: number; fy: number } {
  let s = 1;
  let fx = 0.5;
  let fy = 0.5;
  for (const z of clip.zooms) {
    const t = local - z.at;
    if (t < 0 || t > z.duration) continue;
    const up = Math.min(0.18, z.duration * 0.25);
    const down = Math.min(0.35, z.duration * 0.35);
    let k: number;
    if (t < up) k = easeOutBack(t / up);
    else if (t > z.duration - down) k = easeOutCubic((z.duration - t) / down);
    else k = 1;
    const zs = 1 + (z.scale - 1) * k;
    if (zs > s) {
      s = zs;
      fx = z.focusX;
      fy = z.focusY;
    }
  }
  return { s, fx, fy };
}

interface TransitionFx {
  alpha: number;
  scale: number;
  dx: number;
  dy: number;
  flash: number;
  blur: number;
  glitch: number;
}

function transitionFx(tr: Transition, p: number, seed: number, dir: 1 | -1): TransitionFx {
  const fx: TransitionFx = { alpha: 1, scale: 1, dx: 0, dy: 0, flash: 0, blur: 0, glitch: 0 };
  if (p >= 1 || tr.kind === 'none') return fx;
  const e = easeOutCubic(p);
  switch (tr.kind) {
    case 'fade':
      fx.alpha = p;
      break;
    case 'flash':
      fx.flash = 1 - p;
      break;
    case 'zoom':
      fx.scale = 1 + 0.45 * (1 - e);
      fx.alpha = Math.min(1, p * 2);
      fx.blur = (1 - e) * 6;
      break;
    case 'whip':
      fx.dx = (1 - e) * 0.6 * dir;
      fx.blur = (1 - e) * 18;
      break;
    case 'glitch':
      fx.glitch = 1 - p;
      fx.dx = noise(seed * 7.1) * 0.03 * (1 - p);
      break;
    case 'shake':
      fx.dx = noise(seed * 3.3) * 0.04 * (1 - p);
      fx.dy = noise(seed * 5.7) * 0.04 * (1 - p);
      fx.scale = 1.06;
      break;
  }
  return fx;
}

export interface RenderOptions {
  /** Draw selection outlines etc. (preview only). */
  selection?: string[];
  /** Only render these track ids (used for thumbnails). */
  skipText?: boolean;
}

export function renderFrame(ctx: Ctx, project: Project, t: number, provider: FrameProvider, opts: RenderOptions = {}) {
  const { width: W, height: H, background } = project.settings;
  ctx.save(); // caller controls the base transform (preview may scale down)
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.fillStyle = background || '#000';
  ctx.fillRect(0, 0, W, H);
  const unit = Math.min(W, H) / 1080;
  const assets = new Map(project.assets.map((a) => [a.id, a]));

  for (let ti = project.tracks.length - 1; ti >= 0; ti--) {
    const track = project.tracks[ti];
    if (track.hidden || track.kind === 'audio') continue;
    for (const clip of track.clips) {
      if (t < clip.start || t >= clipEnd(clip)) continue;
      const local = t - clip.start;
      if (clip.type === 'text') {
        if (!opts.skipText) renderTextClip(ctx, clip, { local, duration: clip.duration, W, H });
        continue;
      }
      const asset = assets.get(clip.assetId);
      if (!asset || asset.kind === 'audio') continue;
      const frame = provider(clip, asset, sourceTime(clip, t));
      if (!frame) continue;
      drawMediaClip(ctx, clip, frame, local, t, W, H, unit);
      if (opts.selection?.includes(clip.id)) {
        // selection hint drawn by preview overlay instead
      }
    }
  }
  ctx.restore();
}

function drawMediaClip(ctx: Ctx, clip: MediaClip, frame: FrameSource, local: number, t: number, W: number, H: number, unit: number) {
  const tr = clip.transform;
  const seed = Math.floor(t * 30);
  // ----- transitions & fades -----
  const inP = clip.transitionIn.kind !== 'none' ? clamp(local / Math.max(0.01, clip.transitionIn.duration), 0, 1) : 1;
  const outP = clip.transitionOut.kind !== 'none' ? clamp((clip.duration - local) / Math.max(0.01, clip.transitionOut.duration), 0, 1) : 1;
  const fin = transitionFx(clip.transitionIn, inP, seed, -1);
  const fout = transitionFx(clip.transitionOut, outP, seed, 1);
  let alpha = clip.opacity * fin.alpha * fout.alpha;
  if (clip.fadeIn > 0) alpha *= clamp(local / clip.fadeIn, 0, 1);
  if (clip.fadeOut > 0) alpha *= clamp((clip.duration - local) / clip.fadeOut, 0, 1);
  if (alpha <= 0.001) return;

  // ----- source crop -----
  const sx = frame.width * tr.crop.l;
  const sy = frame.height * tr.crop.t;
  const sw = Math.max(1, frame.width * (1 - tr.crop.l - tr.crop.r));
  const sh = Math.max(1, frame.height * (1 - tr.crop.t - tr.crop.b));

  // ----- destination rect -----
  const fitScale = tr.fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
  const zoom = zoomAt(clip, local);
  const s = fitScale * tr.scale * fin.scale * fout.scale;
  let dw = sw * s;
  let dh = sh * s;
  const shake = clip.shake > 0 ? clip.shake : 0;
  const cx = W / 2 + (tr.x + fin.dx + fout.dx + noise(seed * 1.7) * shake * 0.015) * W;
  const cy = H / 2 + (tr.y + fin.dy + fout.dy + noise(seed * 2.3 + 4) * shake * 0.015) * H;
  let dx = cx - dw / 2;
  let dy = cy - dh / 2;
  if (zoom.s !== 1) {
    const px = dx + zoom.fx * dw;
    const py = dy + zoom.fy * dh;
    dx = px - (px - dx) * zoom.s;
    dy = py - (py - dy) * zoom.s;
    dw *= zoom.s;
    dh *= zoom.s;
  }

  ctx.save();
  ctx.globalAlpha = alpha;

  // blurred background fill for vertical / mismatched aspect ratios
  if (tr.fit === 'blur-fill') {
    if (!blurCanvas) blurCanvas = new OffscreenCanvas(96, 96);
    const bs = Math.max(W / sw, H / sh);
    const bw = 96;
    const bh = Math.max(1, Math.round((96 * H) / W));
    blurCanvas.width = bw;
    blurCanvas.height = bh;
    const bctx = blurCanvas.getContext('2d')!;
    const k = bw / W;
    bctx.drawImage(frame.image, sx, sy, sw, sh, (W - sw * bs) / 2 * k, (H - sh * bs) / 2 * k, sw * bs * k, sh * bs * k);
    ctx.filter = `blur(${12 * unit}px) brightness(0.6) saturate(1.2)`;
    ctx.drawImage(blurCanvas, -W * 0.05, -H * 0.05, W * 1.1, H * 1.1);
    ctx.filter = 'none';
  }

  if (tr.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate((tr.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  // mask
  const hasMask = clip.mask !== 'none';
  const maskPath = () => {
    if (clip.mask === 'circle') {
      const r = Math.min(dw, dh) / 2;
      ctx.beginPath();
      ctx.arc(dx + dw / 2, dy + dh / 2, r, 0, Math.PI * 2);
    } else roundRect(ctx, dx, dy, dw, dh, Math.min(dw, dh) * 0.08);
  };
  if (hasMask) {
    ctx.save();
    maskPath();
    ctx.clip();
  }

  let f = filterString(clip.filters, unit);
  const extraBlur = fin.blur + fout.blur;
  if (extraBlur > 0) f = (f === 'none' ? '' : f + ' ') + `blur(${extraBlur * unit}px)`;
  ctx.filter = f;

  // circle mask on a non-square frame: crop to the centered square
  if (clip.mask === 'circle') {
    const side = Math.min(dw, dh);
    const ssx = sx + (sw - (sw * side) / dw) / 2;
    const ssy = sy + (sh - (sh * side) / dh) / 2;
    ctx.drawImage(frame.image, ssx, ssy, (sw * side) / dw, (sh * side) / dh, dx + (dw - side) / 2, dy + (dh - side) / 2, side, side);
  } else {
    ctx.drawImage(frame.image, sx, sy, sw, sh, dx, dy, dw, dh);
  }
  ctx.filter = 'none';

  // glitch: RGB-split slices
  const glitch = Math.max(fin.glitch, fout.glitch);
  if (glitch > 0.02) {
    const slices = 6;
    for (let i = 0; i < slices; i++) {
      if (Math.abs(noise(seed + i * 13)) < 0.5) continue;
      const yy = dy + (Math.abs(noise(seed * 3 + i)) * dh);
      const hh = dh * 0.04 * (1 + Math.abs(noise(i + seed)));
      const off = noise(seed + i * 7) * W * 0.04 * glitch;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha * 0.5 * glitch;
      ctx.drawImage(frame.image, sx, sy + ((yy - dy) / dh) * sh, sw, (hh / dh) * sh, dx + off, yy, dw, hh);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = alpha;
  }

  // vignette
  if (clip.filters.vignette > 0) {
    const g = ctx.createRadialGradient(dx + dw / 2, dy + dh / 2, Math.min(dw, dh) * 0.35, dx + dw / 2, dy + dh / 2, Math.hypot(dw, dh) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${clip.filters.vignette * 0.85})`);
    ctx.fillStyle = g;
    ctx.fillRect(dx, dy, dw, dh);
  }

  // flash
  const flash = Math.max(fin.flash, fout.flash);
  if (flash > 0) {
    ctx.globalAlpha = alpha * flash;
    ctx.fillStyle = '#fff';
    ctx.fillRect(dx, dy, dw, dh);
    ctx.globalAlpha = alpha;
  }

  if (hasMask) ctx.restore();

  // border
  if (clip.border.width > 0) {
    ctx.save();
    if (clip.border.glow) {
      ctx.shadowColor = clip.border.color;
      ctx.shadowBlur = 18 * unit;
    }
    ctx.lineWidth = clip.border.width * unit;
    ctx.strokeStyle = clip.border.color;
    if (clip.mask === 'circle') {
      ctx.beginPath();
      ctx.arc(dx + dw / 2, dy + dh / 2, Math.min(dw, dh) / 2, 0, Math.PI * 2);
    } else if (clip.mask === 'rounded') maskPath();
    else {
      ctx.beginPath();
      ctx.rect(dx, dy, dw, dh);
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/** Screen-space rect of a media clip at time t (for the preview's drag handles). */
export function clipRect(clip: MediaClip, asset: Asset, W: number, H: number) {
  const tr = clip.transform;
  const sw = Math.max(1, asset.width * (1 - tr.crop.l - tr.crop.r));
  const sh = Math.max(1, asset.height * (1 - tr.crop.t - tr.crop.b));
  const fitScale = tr.fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
  let dw = sw * fitScale * tr.scale;
  let dh = sh * fitScale * tr.scale;
  if (clip.mask === 'circle') dw = dh = Math.min(dw, dh);
  return { x: W / 2 + tr.x * W - dw / 2, y: H / 2 + tr.y * H - dh / 2, w: dw, h: dh };
}
