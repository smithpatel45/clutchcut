# ClutchCut

**An open source, AI-powered video editor for gaming content that runs in your browser.**
Drop in your Valorant (or CS2 / Apex / Fortnite) recordings. ClutchCut finds your kills,
builds a beat-synced montage, cuts the dead time out of full matches, makes vertical Shorts,
writes captions, designs a thumbnail and drafts your YouTube title, description, tags and chapters.

Your videos **never leave your computer**. Decoding, AI analysis, speech-to-text and the MP4
export all run locally in the browser through WebCodecs, Web Workers and WebGPU/WASM.

> Inspired by [OpenReel Video](https://github.com/Augani/openreel-video) (MIT), an
> open source browser video editor. ClutchCut is a separate, from-scratch codebase built
> specifically around gaming workflows.

---

## Features

### 🎯 AI highlight finder
- **Kill detection** watches the kill banner and killfeed regions of the screen (tuned per game)
  and checks them against gunshot-like audio transients.
- **Multi-kill grouping** labels plays automatically: **Kill → 2K → 3K → 4K → ACE**.
- **"Big play" detection** catches high-action moments without a kill (clutches, ability combos, hype comms)
  using fused loudness, transient, motion and HUD-activity scores.
- **Action graph** shows the intensity over time. Click it to jump, and drag the sensitivity slider to retune instantly.
- Everything runs in a Web Worker. A 60-second 720p clip takes about 3 seconds to analyze.

### 🎨 Style matching: edit like the montages you love
Pick any montage you like (your own best edit, or a creator whose style you admire) and click
**Match a montage I like…** in AI → Auto montage. ClutchCut measures how it's edited:

| Measured | Used for |
|---|---|
| **Shot length** and **pacing curve** (does it speed up towards the end?) | Fast styles cut each play into short shots around every kill. Slow styles keep whole plays |
| **Cuts on the beat** (scored against chance, not just "near a beat") | Snapping every cut to your music's beat |
| **Transition mix** (hard cut / flash / fade) | Spreading the same mix through your montage |
| **Colour grade** (brightness, contrast, saturation, vignette) | Colour-matching each of your recordings to that look |

Only these numbers are saved; the reference video itself isn't stored or reused. Three built-in
styles (**Hype: fast cuts**, **Cinematic: slow and moody**, **Clean: whole plays**) work right away.
You can also ask the AI assistant for a montage "in my Hype style".

### 🎬 One-click edits
| Button | What you get |
|---|---|
| **Build montage** | Best plays ordered for impact, cuts snapped to your music's beat, zoom punches on kills, "TRIPLE KILL" callouts, slow-mo finale, intro title and end card |
| **Cut dead time** | A full match with the walking and buy phase removed, plus chapter markers at each play |
| **Make Short** | 9:16 vertical edit with a blurred-fill, center-crop or facecam-split layout and a hook title |
| **Captions** | Local Whisper speech-to-text with word-by-word highlighted captions, plus an SRT download |

### ✂️ A real editor
- Multi-track timeline (video, overlay/facecam, text, audio) with snapping, trimming, ripple delete, split, duplicate and markers.
- Clip speed (0.25×–4×, for slow-mo), volume and fades, transitions (flash, zoom, whip, glitch, shake, fade), zoom punches.
- Color looks (Vibrant, Neon pop, Cinematic, Clutch drama…) and manual brightness, contrast, saturation and hue.
- Animated text presets: callouts, captions, titles, lower-thirds, kill counter.
- Drag to move or resize anything directly in the preview.
- Unlimited undo/redo; autosave to your browser (IndexedDB); project file import/export.

### 🎥 Facecam-ready (for when you want it)
You don't need a facecam today. When you're ready:
- Record your webcam straight into the project from the **Facecam** tab, or import a separate camera recording.
- One-click layouts: bottom-right, bottom-left, top-left, circle bubble, or a split-screen Short.
- Rounded or circular masks with a neon border.

### 🖼️ Publish kit
- **Thumbnail studio** (1280×720): AI-picked sharp, colorful frames, big outlined text, emoji stickers, neon frame, and a JPG export under 2 MB.
- **Title / description / tags / chapters**: drafted by Claude (or a local Ollama model) from what actually happened in the video. A non-AI fallback works offline.
- **Export** MP4 (H.264 + AAC, the best fit for YouTube) or WebM at 720p–4K, 30/60 fps, with GPU-accelerated encoding where available.

### 🤖 AI assistant (optional)
Chat with an editing assistant: *"make a 60 second montage, chronological, with zoom cuts"*,
*"add a title that says ACE at the start"*, *"cut the dead time and add captions"*. It edits the
project through the same tools the buttons use.

---

## Quick start (Valorant)

1. **Record**: use Windows Game Bar, NVIDIA ShadowPlay/Instant Replay, AMD ReLive or OBS. Record **game audio**, since kill detection uses it.
2. Open ClutchCut and drop your recordings anywhere on the window.
   (No recording handy? Click **Try a demo clip**.)
3. Go to **AI → Analyze gameplay** with **Valorant** selected.
4. Click **Build montage**, **Cut dead time** or the 📱 icon on a highlight to **Make Short**.
5. Add music in the **Media** tab (set its role to *Music* so montages beat-sync to it).
   Optional: in **Auto montage → Edit style**, pick a built-in style or **Match a montage I like…**
6. **Export**, then **Thumbnail**, then **Publish** for your title, description and chapters.

**Tips for better kill detection**
- Keep the default HUD layout (kill banner bottom-center, killfeed top-right).
- If kills are missed, raise **Kill detection sensitivity**. If you see false kills, lower it.
- For other games, pick the matching preset, or **Other / generic FPS**.

---

## Run it locally

Requirements: **Node.js 20+** and a Chromium-based browser (Chrome, Edge, Brave, Opera) version 120 or newer.

```bash
git clone https://github.com/smithpatel45/clutchcut.git
cd clutchcut
npm install
npm run dev
```

Open http://localhost:5173.

| Command | |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Typecheck + production build into `dist/` |
| `npm run preview` | Serve the production build |
| `npm test` | Unit tests (timeline ops, signal processing, captions) |

### Browser support
ClutchCut needs **WebCodecs** (to decode and encode video) and **Web Workers**.
- ✅ Chrome / Edge / Brave / Opera 120+ (recommended)
- ⚠️ Firefox 130+: works, but H.264 encoding support varies by platform; use WebM if MP4 export fails
- ⚠️ Safari 18+: partial support

Captions use **WebGPU** when available and fall back to WASM (slower, but works everywhere).

---

## AI providers

| Feature | Runs on | Setup |
|---|---|---|
| Kill / highlight detection, beat sync, dead-time removal, thumbnail frame picks | Your browser | None |
| Captions (Whisper) | Your browser | The model downloads once (~40–250 MB) and is then cached |
| Titles / descriptions / tags, AI assistant | Claude API **or** local Ollama | **Settings** (⚙️) |

**Claude:** create an API key at [console.anthropic.com](https://console.anthropic.com) and paste
it in Settings. The key is stored only in your browser's localStorage and is sent only to
`api.anthropic.com`. The default model is Claude Opus 5.5; Sonnet 5.5 and Haiku 5.5 are cheaper options.

**Ollama (free, fully local):** install [Ollama](https://ollama.com), run `ollama pull llama3.1`,
then start it with browser access allowed:

```bash
OLLAMA_ORIGINS="*" ollama serve        # macOS / Linux
$env:OLLAMA_ORIGINS="*"; ollama serve   # Windows PowerShell
```

---

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `Space` | Play / pause |
| `←` / `→` | Previous / next frame (hold `Shift`: 1 second) |
| `Home` / `End` | Jump to start / end |
| `S` | Split at playhead |
| `Delete` | Delete selection |
| `Shift + Delete` | Ripple delete (close the gap) |
| `Ctrl + D` | Duplicate selection |
| `Ctrl + Z` / `Ctrl + Shift + Z` | Undo / redo |
| `Ctrl + A` | Select all clips |
| `M` | Add marker |
| `Z` | Zoom punch on selected clip at playhead |
| `+` / `−` | Zoom timeline |
| `Ctrl + E` | Export |
| `?` | Show shortcuts |

---

## How it works

```
src/
├── ai/          analysis.worker (audio + video feature extraction), dsp (kill/beat detection),
│                highlights, montage builder, Whisper captions, Claude/Ollama metadata + assistant
├── engine/      media probing, canvas compositor (shared by preview + export), playback clock,
│                frame-accurate exporter (mediabunny / WebCodecs), text renderer
├── store/       zustand + immer editor state, undo/redo, IndexedDB autosave
├── components/  React UI (timeline, preview, inspector, AI studio, thumbnail studio, dialogs)
└── lib/         presets (games, layouts, looks, fonts), utilities
```

- **One renderer, two outputs:** the same `renderFrame()` draws the live preview (from `<video>` elements) and the export (from frame-accurate decoded samples), so what you see is what you export.
- **Kill detection** samples frames at 4 fps at 320×180, measures "HUD pop-up" pixels (bright or saturated) in the game's kill-banner and killfeed regions, turns that into an onset signal, and keeps rising edges that coincide with gunshot-like audio transients.
- **Style matching** samples the reference at 15 fps and finds edits from colour-histogram jumps, single-frame pixel spikes (jump cuts between similar shots), brightness bursts (flashes) and dips or dissolves (fades). It reads the music's beat from a full-band onset envelope. Tested by round-tripping a synthetic montage with known edits: typical shot length and transition mix came back within a few percent, and beat sync was 100%.
- **Honest caveat:** detection is heuristic, not a trained model, so custom HUDs, colorblind modes or very dark maps can fool it. The sensitivity slider and manual highlight editing cover that. Contributions with trained detectors are very welcome!

## Privacy
- No accounts, no analytics, no uploads. Media stays in your browser (IndexedDB) until you delete the project.
- Network requests: Google Fonts, the one-time Whisper model download from Hugging Face, and, **only if you enable them**, the Claude API or your local Ollama.

## Roadmap
- [ ] Trained kill-feed detector (ONNX) per game
- [ ] Agent/ability icon recognition for richer titles
- [ ] Audio ducking under voice, noise suppression for mic tracks
- [ ] Green-screen / background removal for facecam
- [ ] Direct YouTube upload (OAuth)
- [ ] More transitions, LUT import, keyframed motion

## Contributing
PRs are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md).

## License
[MIT](LICENSE). Inspired by [OpenReel Video](https://github.com/Augani/openreel-video) (MIT).
Not affiliated with Riot Games, Valve, EA/Respawn or Epic Games.
