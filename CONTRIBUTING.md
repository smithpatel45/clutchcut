# Contributing to ClutchCut

Thanks for helping make gaming edits easier! 🎮

## Setup
```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build    # typecheck + production build
```
Use a Chromium-based browser (WebCodecs is required).

## Where things live
- `src/ai/`: feature extraction (`analysis.worker.ts`), pure signal processing (`dsp.ts`, unit tested), montage/Shorts builders, captions, LLM helpers.
- `src/engine/`: compositor (shared by preview and export), exporter, playback, text rendering.
- `src/store/`: editor state. **All project mutations go through `useEditor.getState().edit(fn)`** so undo/redo and autosave work.
- `src/lib/presets.ts`: game HUD regions, facecam layouts, color looks, text presets. **Adding a new game preset is a great first PR.**

## Guidelines
- Keep everything local-first: no uploads of user media, no analytics.
- Pure logic (timeline ops, DSP) belongs in plain functions with tests in `tests/`.
- Run `npm test` and `npm run build` before opening a PR.
- For kill-detection changes, describe what footage you tested on (game, resolution, HUD settings).

## Reporting bugs
Include your browser and version, OS, the recording's resolution/fps/codec (shown in the Media tab), and steps to reproduce.
