// Text, callout and caption rendering (canvas 2D). Shared by preview, export and the thumbnail studio.
import type { CaptionWord, TextClip, TextStyle } from '../types';
import { clamp, easeOutBack, easeOutCubic, noise } from '../lib/util';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function fontString(s: TextStyle, px: number): string {
  return `${s.italic ? 'italic ' : ''}${s.weight} ${px}px "${s.font}", Impact, "Arial Black", sans-serif`;
}

function wrapLines(ctx: Ctx, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = w;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

/** Draws a single styled line (stroke + glow + fill). */
function drawStyledText(ctx: Ctx, text: string, x: number, y: number, s: TextStyle, px: number, fill?: string) {
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  if (s.glow > 0) {
    ctx.save();
    ctx.shadowColor = s.glowColor;
    ctx.shadowBlur = s.glow * (px / 100);
    ctx.fillStyle = s.glowColor;
    ctx.fillText(text, x, y);
    ctx.restore();
  }
  if (s.stroke > 0) {
    ctx.lineWidth = s.stroke * (px / 60);
    ctx.strokeStyle = s.strokeColor;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fill ?? s.color;
  ctx.fillText(text, x, y);
}

export interface TextRenderOpts {
  /** Seconds since clip start. */
  local: number;
  duration: number;
  W: number;
  H: number;
}

export function renderTextClip(ctx: Ctx, clip: TextClip, o: TextRenderOpts) {
  const { local, duration, W, H } = o;
  const s = clip.style;
  const unit = Math.min(W, H) / 1080;
  let px = s.size * unit;
  const cx = clip.x * W;
  let cy = clip.y * H;

  // ----- animation envelope -----
  const inT = clamp(local / 0.35, 0, 1);
  const outT = clamp((duration - local) / 0.25, 0, 1);
  let alpha = 1;
  let scale = 1;
  let dx = 0;
  let glitch = 0;
  let visibleChars = Infinity;
  switch (clip.animation) {
    case 'pop':
      scale = 0.3 + 0.7 * easeOutBack(inT);
      alpha = Math.min(inT * 3, 1) * outT;
      break;
    case 'bounce':
      scale = 1 + 0.25 * Math.max(0, Math.sin(Math.min(local, 0.6) * Math.PI * 3)) * (1 - inT * 0.6);
      alpha = Math.min(inT * 3, 1) * outT;
      break;
    case 'slide':
      dx = (1 - easeOutCubic(inT)) * -W * 0.25;
      alpha = inT * outT;
      break;
    case 'fade':
      alpha = inT * outT;
      break;
    case 'glitch':
      glitch = local < 0.45 ? 1 - local / 0.45 : Math.abs(noise(Math.floor(local * 12))) > 0.92 ? 0.6 : 0;
      alpha = Math.min(inT * 4, 1) * outT;
      break;
    case 'typewriter':
      visibleChars = Math.floor(local * 28);
      alpha = outT;
      break;
    default:
      alpha = 1;
  }
  if (alpha <= 0.001) return;

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.textBaseline = 'middle';

  if (clip.words && clip.words.length) {
    renderCaptionWords(ctx, clip, local, W, H, px, cx, cy);
    ctx.restore();
    return;
  }

  let text = s.uppercase ? clip.text.toUpperCase() : clip.text;
  if (visibleChars !== Infinity) text = text.slice(0, visibleChars);
  ctx.font = fontString(s, px);
  let lines = wrapLines(ctx, text, W * 0.9);
  // auto-shrink very long single words so they fit
  const widest = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
  if (widest > W * 0.92) {
    px *= (W * 0.92) / widest;
    ctx.font = fontString(s, px);
    lines = wrapLines(ctx, text, W * 0.9);
  }
  const lineH = px * 1.12;
  const totalH = lineH * lines.length;
  cy -= totalH / 2 - lineH / 2;
  ctx.textAlign = s.align;

  ctx.translate(cx + dx, cy + totalH / 2 - lineH / 2);
  ctx.scale(scale, scale);
  ctx.translate(-(cx + dx), -(cy + totalH / 2 - lineH / 2));

  if (s.background) {
    const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const pad = px * 0.35;
    let bx = cx + dx - maxW / 2 - pad;
    if (s.align === 'left') bx = cx + dx - pad;
    if (s.align === 'right') bx = cx + dx - maxW - pad;
    ctx.fillStyle = s.background;
    roundRect(ctx, bx, cy - lineH / 2 - pad * 0.5, maxW + pad * 2, totalH + pad, px * 0.18);
    ctx.fill();
    // accent bar for lower thirds
    if (clip.preset === 'lowerthird') {
      ctx.fillStyle = s.glowColor;
      ctx.fillRect(bx, cy - lineH / 2 - pad * 0.5, px * 0.12, totalH + pad);
    }
  }

  lines.forEach((line, i) => {
    const y = cy + i * lineH;
    if (glitch > 0) {
      const off = glitch * px * 0.08;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha *= 0.8;
      ctx.fillStyle = '#ff0040';
      ctx.fillText(line, cx + dx - off + noise(local * 50) * off, y);
      ctx.fillStyle = '#00e5ff';
      ctx.fillText(line, cx + dx + off, y + noise(local * 70) * off * 0.5);
      ctx.restore();
    }
    drawStyledText(ctx, line, cx + dx, y, s, px);
  });
  ctx.restore();
}

/** TikTok/Shorts-style captions: shows a short group of words with the spoken word highlighted. */
function renderCaptionWords(ctx: Ctx, clip: TextClip, local: number, W: number, _H: number, px: number, cx: number, cy: number) {
  const s = clip.style;
  const words = clip.words as CaptionWord[];
  const GROUP = 4;
  let active = words.findIndex((w) => local >= w.start && local < w.end);
  if (active < 0) {
    // between words: keep the last spoken word's group on screen
    active = -1;
    for (let i = 0; i < words.length; i++) if (words[i].start <= local) active = i;
    if (active < 0) return;
  }
  const groupStart = Math.floor(active / GROUP) * GROUP;
  const group = words.slice(groupStart, groupStart + GROUP);
  ctx.font = fontString(s, px);
  const texts = group.map((w) => (s.uppercase ? w.text.toUpperCase() : w.text).trim());
  const space = ctx.measureText(' ').width;
  const widths = texts.map((t) => ctx.measureText(t).width);
  let total = widths.reduce((a, b) => a + b, 0) + space * (texts.length - 1);
  let scaleAll = 1;
  if (total > W * 0.9) {
    scaleAll = (W * 0.9) / total;
    total *= scaleAll;
  }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scaleAll, scaleAll);
  let x = -total / scaleAll / 2;
  ctx.textAlign = 'left';
  texts.forEach((t, i) => {
    const w = group[i];
    const isActive = groupStart + i === active && local < w.end + 0.05;
    const k = isActive ? 1 + 0.12 * easeOutBack(clamp((local - w.start) / 0.12, 0, 1)) : 1;
    ctx.save();
    ctx.translate(x + widths[i] / 2, 0);
    ctx.scale(k, k);
    if (isActive && s.background) {
      ctx.fillStyle = s.highlightColor;
      roundRect(ctx, -widths[i] / 2 - px * 0.12, -px * 0.6, widths[i] + px * 0.24, px * 1.2, px * 0.15);
      ctx.fill();
      drawStyledText(ctx, t, -widths[i] / 2, 0, { ...s, glow: 0 }, px, '#000');
    } else {
      drawStyledText(ctx, t, -widths[i] / 2, 0, s, px, isActive ? s.highlightColor : s.color);
    }
    ctx.restore();
    x += widths[i] + space;
  });
  ctx.restore();
}

export function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
