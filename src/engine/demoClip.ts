// Generates a synthetic "FPS gameplay" clip locally so you can try ClutchCut without your own recording.
// It contains fights with gunshot sounds, Valorant-style kill banners/killfeed entries, and quiet dead time.
// Also used to test the AI highlight detector against known kill times.
import { AudioSample, AudioSampleSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeAudio } from 'mediabunny';

export const DEMO_KILLS = [12, 14.5, 17, 40, 52, 53.4];

export async function makeDemoClip(onProgress?: (p: number) => void, duration = 60): Promise<File> {
  const W = 1280;
  const H = 720;
  const FPS = 30;
  const SR = 48000;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d')!;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const video = new CanvasSource(canvas, { codec: 'avc', bitrate: 4e6 });
  output.addVideoTrack(video, { frameRate: FPS });
  const hasAac = await canEncodeAudio('aac');
  const audio = new AudioSampleSource({ codec: hasAac ? 'aac' : 'opus', bitrate: 128000 });
  output.addAudioTrack(audio);
  await output.start();

  const fighting = (t: number) => DEMO_KILLS.some((k) => t > k - 3 && t < k + 1.5);
  const rand = mulberry(7);
  const blocks = Array.from({ length: 40 }, () => ({ x: rand() * W, y: rand() * H * 0.6 + H * 0.15, w: 40 + rand() * 160, h: 30 + rand() * 120, c: `hsl(${180 + rand() * 60},25%,${18 + rand() * 20}%)` }));

  for (let i = 0; i < duration * FPS; i++) {
    const t = i / FPS;
    const fight = fighting(t);
    const pan = fight ? Math.sin(t * 3) * 120 + t * 40 : t * 4; // fast camera in fights, slow walking otherwise
    // world
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#6f8fae');
    g.addColorStop(0.55, '#c9b48a');
    g.addColorStop(1, '#7a6a52');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    for (const b of blocks) {
      ctx.fillStyle = b.c;
      const x = (((b.x - pan) % (W + 200)) + W + 200) % (W + 200) - 100;
      ctx.fillRect(x, b.y, b.w, b.h);
    }
    // enemy silhouette during fights
    if (fight) {
      ctx.fillStyle = '#d23c3c';
      const ex = W / 2 + Math.sin(t * 5) * 180;
      ctx.beginPath();
      ctx.arc(ex, H * 0.45, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(ex - 22, H * 0.45 + 20, 44, 90);
    }
    // gun + crosshair + HUD
    ctx.fillStyle = '#222';
    ctx.fillRect(W * 0.62, H * 0.72 + (fight ? Math.sin(t * 40) * 6 : 0), 260, 120);
    ctx.strokeStyle = '#40ffb0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(W / 2 - 10, H / 2);
    ctx.lineTo(W / 2 + 10, H / 2);
    ctx.moveTo(W / 2, H / 2 - 10);
    ctx.lineTo(W / 2, H / 2 + 10);
    ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(W * 0.42, H * 0.92, W * 0.16, 40);
    ctx.fillStyle = '#ddd';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('100   25 / 75', W * 0.44, H * 0.92 + 28);
    // killfeed entries (top right) stay ~4 s
    DEMO_KILLS.filter((k) => t >= k && t < k + 4).forEach((k, j) => {
      const y = H * 0.1 + j * 34;
      ctx.fillStyle = 'rgba(20,20,20,0.75)';
      ctx.fillRect(W * 0.76, y, W * 0.22, 28);
      ctx.strokeStyle = '#f5e663';
      ctx.lineWidth = 3;
      ctx.strokeRect(W * 0.76, y, W * 0.22, 28);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 18px sans-serif';
      ctx.fillText(`YOU  ⌖  Enemy${DEMO_KILLS.indexOf(k) + 1}`, W * 0.77, y + 20);
    });
    // kill banner (bottom center) for 1.5 s
    const kb = DEMO_KILLS.find((k) => t >= k && t < k + 1.5);
    if (kb !== undefined) {
      const a = 1 - (t - kb) / 1.5;
      ctx.save();
      ctx.globalAlpha = Math.min(1, a * 2);
      ctx.fillStyle = '#ff3b4e';
      ctx.beginPath();
      ctx.arc(W / 2, H * 0.76, 48, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(W / 2, H * 0.76, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    await video.add(t, 1 / FPS);

    // one second of audio at a time
    if (i % FPS === 0) {
      const n = SR;
      const data = new Float32Array(n * 2);
      for (let s = 0; s < n; s++) {
        const ts = t + s / SR;
        let v = (rand() * 2 - 1) * (fighting(ts) ? 0.04 : 0.015); // ambience
        // gunshots: bursts before each kill, plus sprays during fights
        for (const k of DEMO_KILLS) {
          for (const shot of [k - 0.9, k - 0.55, k - 0.25, k]) {
            const d = ts - shot;
            if (d >= 0 && d < 0.12) v += (rand() * 2 - 1) * 0.8 * Math.exp(-d * 40);
          }
          const dk = ts - k - 0.05; // kill "ding"
          if (dk >= 0 && dk < 0.35) v += Math.sin(2 * Math.PI * 1320 * dk) * 0.3 * Math.exp(-dk * 9);
        }
        v = Math.max(-1, Math.min(1, v));
        data[s] = v;
        data[n + s] = v;
      }
      const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: SR, timestamp: t });
      await audio.add(sample);
      sample.close();
    }
    if (i % 30 === 0) onProgress?.(i / (duration * FPS));
  }
  await output.finalize();
  const buf = (output.target as BufferTarget).buffer!;
  return new File([buf], 'demo-gameplay.mp4', { type: 'video/mp4' });
}

function mulberry(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
