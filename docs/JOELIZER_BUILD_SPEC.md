# Joelizer build spec

> **23 Dec 2026:** the v2 interface described under "Status" was rolled back at Joel's request, and the 3 December interface is the current one. Not in the app any more: overlay track, inspector, clip filters and animations, freeze frame, ripple tools, extra transitions, on-demand studio loading. They remain in Git history at `146cdd3`. Kept: B1, B2, B3, B4, B9 (partly), B10, B13, the playhead and saving work, and cloud rendering. Still open: B5, B6, B7, B8, B11, B12. Do not bring interface changes back without asking him.

## Status after the first build pass (22 Dec 2026, branch `joelizer-v2`)

**Done and tested in Chrome**
- B1 one decoder per clip (same-file crossfade test: 32.6 s → 6.1 s), with a browser regression test.
- B2, B3, B4, B5, B6, B7, B8, B10, B13. B9 partly: the exporter snapshots the lyric-design store at start; `lyricsEngine.ts` still reads `useStore`.
- Shared drawing for preview and browser export: 16 transitions, clip look (9 filters, colour, blur, opacity, rotation, flip), in/out animations.
- Overlay track: titles, pictures, picture-in-picture video, blend modes, drag on the preview.
- Ripple delete, magnetic main track, trim before/after playhead, freeze frame, multi-delete, gap-only auto-fill.
- Inspector for the selected clip or title. Song sections drawn as bands on the ruler.
- Playhead and timecode no longer re-render React; project saving is debounced; the single 864 KB (compressed) script is split so each studio loads on demand.
- Portable project file (`.joelizer`), `colab/render.mjs`, `colab/Joelizer_Render.ipynb`, `docs/CLOUD_RENDER.md`.

**Changed from this spec**
- Section 5 (GPU encoding): measured and dropped as the default. Chrome encoding ran at about 17 fps and raw frames to ffmpeg at about 8 fps on the same machine, so the notebook uses Chrome encoding. `--encoder nvenc` remains as an untested experiment.
- Section 3 (WebGL engine, project format v2, transport module): not built. Features were added to the existing shared Canvas 2D path instead, which already serves preview and browser export.

**Not done yet**
- Keyframes, speed curves, reverse, chroma key, masks, LUT import, effect track, compound clips, templates, proxies, audio fades and ducking, beat-cut tool.
- Remotion server export does not draw the new look, animations, overlays or new transitions. Use browser export or the render script.
- B11 (invented waveform shown when audio cannot be decoded), B12 beyond renaming the provider labels.
- Export in a Web Worker, writing straight to disk, the full visual redesign and the phone layout.
- The Colab notebook has not been run on Colab.

---

Written 22 Dec 2026 against commit `dd57111` (3 Dec 2026). This is the input for the implementation pass. No repo code has been changed yet.

**Goal:** much faster exports without a paid server, an editor that feels smooth, and the CapCut features that matter for music videos and lyric videos.

Labels used below:
- **Measured**: I ran the real app in Chrome and recorded the result.
- **Read**: found in the source, not run.
- **Untested**: a design that still has to be proven, usually because it needs a GPU or the internet.

---

## 1. What to know first

1. **The slowest exports come from a bug, not from missing hardware.** When two neighbouring clips come from the same video file and have a transition, the exporter restarts its video decoder on nearly every transition frame. This is what Auto Edit normally produces. In a scratch copy, a small fix cut a 6-second test export from 32.6 s to 7.9 s.
2. **The editor redraws far too much during playback.** With 80 clips and 50 lyric lines, playback dropped from 60 to 9 frames per second.
3. **A Colab GPU does not automatically speed up the current renderer.** Most export time goes on decoding and drawing in Chrome. An NVIDIA GPU helps with that only if the pipeline is built for it. Colab is still useful for long or 4K renders, weak laptops, and AI jobs. Build it after the bug fix, with a speed test that decides how far to take it.
4. **There are three renderers that draw differently:** live preview, browser export and Remotion. Adding CapCut features to all three would triple the work and the bugs. Merge them into one before adding features.

### Measurements

Test machine: 2 CPU cores, no GPU, headless Chrome, development build. Use the ratios; absolute times will differ on a real computer. Source: 1080p30 H.264. Output: 6 s, no audio.

| Export test | Time | Decoder restarts |
|---|---|---|
| 720p30, 4 clips, same file, plain cuts | 4.9 s | 4 |
| 720p30, 4 clips, same file, 0.5 s crossfades | **32.6 s** | **88** |
| The same crossfade test with the scratch fix | **7.9 s** | 4 |
| 720p30, 4 clips, two alternating files, crossfades | 7.2 s | 4 |
| 720p, 1 clip, 30 fps / 60 fps | 3.7 s / 6.2 s | 1 / 1 |
| 1080p30, 1 clip | 5.1 s | 1 |

| Editor test (80 clips, 50 lyric lines) | Result |
|---|---|
| Paused | 60 fps, 23% script time |
| Playback clock running (simulated the same way the player updates it, no audio) | **9 fps, 86% script time** |
| 60 clip-drag updates | 60 full project writes to localStorage, 1.3 MB |

A production build will be faster than these editor figures, but the cause is the same.

---

## 2. Bugs to fix first (Phase 0)

| # | Problem | Evidence | Fix |
|---|---|---|---|
| B1 | Transitions between clips from one file restart the decoder repeatedly | Measured. `fastVideos` is keyed by URL: `src/lib/renderers/OfflineFrameCompositor.ts:427` and `:510`; restart rule at `FastMp4Source.ts:204` | One decoder session per clip, sharing the parsed file data. See 4.1 |
| B2 | With a clip selected, `[` or `]` trims the clip **and** changes a lyric's timing | Measured: one keypress moved the clip 5→6 s and a lyric 4→6 s. `useGlobalKeyboardShortcuts.ts:99` and `MVTimeline.tsx:241` | One shortcut registry with scopes; only one handler may act |
| B3 | Delete removes one clip when several are selected | Measured: 3 selected, 1 removed. `MVTimeline.tsx:225` | Delete the whole selection as one undo step. Skip locked clips |
| B4 | Arrow-key seeking goes to the wrong place when the soundtrack speed is not 1× | Measured: at 2×, audio went to 15 s instead of 30 s. `useGlobalKeyboardShortcuts.ts:85`, `:91` | Convert timeline time to source time in one shared `transport.seek()` |
| B5 | Guides, Safe area, Alignment and Reset cannot be clicked over a video clip | Measured: the drag layer covers them. `MVPreview.tsx:818`. Reset also sits under the fullscreen button | Move these controls to a bar outside the canvas |
| B6 | "Glitch", "Fade" and "Dissolve" look the same as "Crossfade" in preview and browser export | Read. Only slide, zoom and morph have their own code. Remotion draws glitch as a hue shift (`JoelizerComposition.tsx:71`) | Implement each properly in the shared renderer |
| B7 | "Auto-fill" replaces the whole timeline, including locked and hand-edited clips | Read. `MVTimeline.tsx:796` | Use the existing `addGapFillClips`, which protects existing clips |
| B8 | Export defaults to 60 fps and Maximum quality, even for 30 fps footage | Read. `ExportModal.tsx:71-72` | Default to the main source's frame rate and High quality |
| B9 | Export reads live editor settings while rendering, so editing mid-export can change the output | Read. `OfflineFrameCompositor.ts:294`, `:532-533` | Freeze everything into the project snapshot. The renderer must not import any store |
| B10 | The server path uploads the same file once per clip | Read. `projectJsonBuilder.ts:134` | Upload once per asset |
| B11 | If audio cannot be decoded, the app shows an invented waveform and 120 BPM beats as if they were real | Read. `audioAnalysis.ts`, `createFallbackWaveformData` | Show "Couldn't read this audio" and turn off beat features |
| B12 | "WhisperX", "FasterWhisper" and "OpenAI Whisper" all call Gemini | Read. `transcriptionProvider.ts:237-280` | Remove the false names until each is real (see 5.4) |
| B13 | `/api/proxy-media` fetches any http address it is given | Read. `server.ts:393`, `api/index.ts:70` | Allow known media hosts only, block private addresses on every redirect, cap size and time |

Also remove `public/exports/*.mp4` and `test-output.mp4` from Git and ignore them. They ship with every deployment. Do not rewrite Git history unless Joel asks.

**Regression test for B1:** four adjacent clips from one file with crossfades must cause no more than one decoder start per clip. Count starts; do not test on time alone.

---

## 3. Architecture (Phase 1)

### 3.1 One renderer

Create `src/engine/` with no React and no store imports:

```
src/engine/
  schema.ts        Project v2 types and validation
  migrate.ts       v1 timelineClips -> v2 tracks
  evaluate.ts      (project, time) -> ordered list of layers with resolved values
  keyframes.ts     interpolation and easing
  timeMap.ts       speed, curves, reverse, freeze -> source time
  compositor/      WebGL2 passes: transform, colour, LUT, chroma, mask, blend, transitions, effects
  text/            existing lyric drawing, rendered to a cached texture
  sources/         demux and decode sessions, images, text
  audio/           offline mix using the same item timing
  renderFrame.ts   renderFrame(gl, project, time, sources)
```

- Live preview, browser export and Colab all call `renderFrame`. They differ only in where frames come from (`<video>` elements for live playback, exact decoders for export) and where they go.
- Keep `lyricsEngine.ts`, `renderers.ts` and `lyricsBackgrounds.ts` as Canvas 2D code at first. Upload the result as a texture and redraw it only when it changes. Do not rewrite 1,600 lines of lyric drawing in shaders.
- Keep a Canvas 2D fallback for basic clips if WebGL2 is unavailable, and say which effects are off.
- Retire `src/remotion/JoelizerComposition.tsx` and `server/renderEngine.ts` only after the parity tests in section 8 pass. Until then, do not add features to them.

### 3.2 Project format v2

```ts
type Id = string;
type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'hold' | [number, number, number, number];
type Animated<T> = { value: T; keys?: { t: number; v: T; ease: Ease }[] }; // t = seconds from item start

interface ProjectV2 {
  version: '2.0';
  id: Id; name: string;
  canvas: { width: number; height: number; fps: number; background: string };
  assets: Record<Id, Asset>;      // referenced by id, never by blob URL
  tracks: Track[];                // bottom to top
  markers: { id: Id; t: number; label: string; color?: string }[];
  song?: { assetId: Id; bpm?: number; beats: number[]; sections: Section[]; analysed: boolean };
  lyrics: LyricsDoc;              // current lines, words and styling, including translations
  scene: LyricsSceneSettings;     // current template, artwork, visualizer, positions, watermark
}
interface Track {
  id: Id; kind: 'main' | 'overlay' | 'text' | 'lyrics' | 'effect' | 'audio';
  name: string; muted: boolean; hidden: boolean; locked: boolean; items: Item[];
}
interface Item {
  id: Id; assetId?: Id; type: 'video' | 'image' | 'audio' | 'text' | 'sticker' | 'effect' | 'scene';
  start: number; duration: number;                       // timeline seconds
  source?: { in: number; out: number };                  // source seconds
  time?: { speed: number; curve?: { x: number; speed: number }[]; reverse?: boolean; freezeAt?: number; keepPitch?: boolean };
  transform?: { x: Animated<number>; y: Animated<number>; scale: Animated<number>; scaleY?: Animated<number>; rotation: Animated<number>; opacity: Animated<number>; fit: 'cover' | 'contain'; crop?: Rect; flipX?: boolean; flipY?: boolean };
  color?: ColorAdjust; lut?: { id: Id; amount: number };
  chroma?: { color: string; similarity: number; smoothness: number; spill: number };
  mask?: Mask; matteAssetId?: Id; blend?: BlendMode;
  animation?: { in?: AnimRef; out?: AnimRef; loop?: AnimRef };
  transitionIn?: { type: TransitionType; duration: number };
  audio?: { volume: Animated<number>; muted: boolean; fadeIn: number; fadeOut: number };
  text?: TextStyle; groupId?: Id; locked?: boolean;
  origin: 'auto' | 'manual'; edited: boolean;            // keeps today's Auto Edit protection
}
```

Migration rules:
- `timelineClips` becomes the `main` track. Keep clip ids, trims, speed, framing, motion, volume, lock and Auto Edit flags.
- `effect: 'ken-burns-in'` and the pans become transform keyframes that match `mvClipMotion.ts`.
- `heightScale` becomes `scaleY`, a multiplier on top of `scale`, so old framing is preserved exactly.
- Today `audioMuted` missing means **muted**. Preserve that when migrating.
- Back up the v1 record in IndexedDB before converting. If migration fails, open the project unchanged and report the failure.

### 3.3 State and storage

- **Clock:** move playback time out of React state into `src/engine/transport.ts` with `play`, `pause`, `seek`, `getTime` and `subscribe`. The playhead, timecode and karaoke highlight update through refs. React components subscribe only to derived values such as "active lyric id", which change rarely. Today every tick calls `setCurrentTime` (`GlobalAudioPlayer.tsx:225`) and re-renders the whole 1,900-line timeline.
- **Dragging:** keep the drag in local state and move the element with a CSS transform. Commit once on release.
- **Saving:** save the project to IndexedDB 800 ms after the last change and when the tab is hidden. Keep localStorage for small preferences only.
- **Undo:** use one history. Store patches rather than up to 60 full JSON copies. A drag, a slider move or a group edit is one step.
- **Timeline drawing:** split `MVTimeline.tsx` into ruler, track, item, playhead and toolbar. Render only items near the visible area. Draw the waveform and filmstrip on canvas, not as one SVG shape per peak (`MVTimeline.tsx:1693`).
- **Preview:** draw at the displayed size times device pixel ratio, capped at 1080p. Stop the loop when paused and nothing has changed. Offer Full, Half and Quarter quality.
- **Loading:** the main script is 3.17 MB (864 KB compressed). Load each studio on demand with `React.lazy`; `App.tsx:14-18` imports them all up front. Host the used fonts with the app instead of loading 17 families from Google.

---

## 4. Faster browser export (Phase 2)

Most people should never need Colab for a normal 1080p video.

### 4.1 Decoding
- Split `FastMp4Source` into `DemuxedFile` (cached by asset) and `DecodeSession` (one per clip). Open a session about 1 s before the clip is needed and close it when the clip ends.
- Keep at most 4 sessions open. If more layers are visible, use up to 8 and warn before export.
- `FastMp4Source.ts:78` loads the whole file and then copies every sample. Mediabunny is already installed; check its docs for reading from a Blob in pieces, and use that if it supports the needed seeking.
- Keep the `<video>` fallback, but tell the user which clip needs it and offer to convert that clip once.

### 4.2 Pipeline
- Run export in a Web Worker with `OffscreenCanvas`, so the editor stays usable.
- Worker requirements: `ImageBitmap` instead of `<img>`, fonts loaded into the worker, no DOM and no stores. Keep the main-thread path for clips that need `<video>`.
- Overlap decode, draw and encode with small limited queues. Today each frame waits for all three in turn.
- When a time span is one untouched clip with matching size, codec and frame rate, copying the original video packets is possible. Treat this as a later optimisation because joins need care.
- Write to disk with `showSaveFilePicker` where available. The exporter now holds the finished file in memory (`SynchronizedMp4Renderer.ts:27`). By its own bitrate formula, 4 minutes of 1080p60 Maximum is about 900 MB; 1080p30 High is about 300 MB.

### 4.3 Export screen
- Three choices: **Quick** (720p30), **Standard** (1080p at the source frame rate, High) and **Best** (up to 4K, Maximum). Put everything else under "More options".
- Show estimated file size. After 3 seconds of rendering, show measured time remaining.
- Export runs in a small progress panel, with Cancel and a notification when it finishes.
- Let users queue several formats, such as 16:9 and 9:16.
- Errors name the clip and the next step, and keep all settings.

---

## 5. Colab rendering (Phase 4)

### 5.1 How it should work

```
Joelizer                          Colab notebook                   User
"Render on Colab"
  -> saves MySong.joelizer   ->   1. Set up
  -> opens the notebook           2. Choose the project file
                                  3. Render, with live progress
                                  4. Save to Drive or download  -> MySong.mp4
```

**Do not make Colab a hidden server for the website.** As I understand Google's rules, free Colab restricts using a session as a web service, through tunnels, or mainly through another interface instead of the notebook. GPU access is also not guaranteed, and sessions end. A project file opened in a notebook the user runs avoids that problem. I couldn't open Google's current terms from here, so **read the Colab FAQ before release**.

### 5.2 Project file: `.joelizer`
A ZIP without compression, because media is already compressed:

```
manifest.json    format version, app commit, file list with sizes and SHA-256
project.json     ProjectV2 with asset ids only
media/<sha256>.<ext>    each file once
fonts/           only fonts used and allowed to be shared
```
- Build it as a stream so a large project does not fill memory.
- Never include API keys.
- Also offer "Save project file" and "Open project file" in the app. This gives users a real backup.
- When reading, reject absolute paths, `..`, links, unknown file types and hash mismatches.

### 5.3 The renderer

Files:
```
colab/Joelizer_Render.ipynb
colab/render.mjs            starts Chrome, serves files locally, reports progress
src/render-harness/         small page that loads a project and calls renderFrame
.github/workflows/colab-harness.yml    publishes a prebuilt harness for each release
```

- Pin the notebook to a release, not to `main`. Use the prebuilt harness so users do not wait for a full `npm install`.
- Install Google Chrome, not plain Chromium, because H.264 support is needed.
- Bind the local server to `127.0.0.1`.
- Render in 20-second parts and save each to Drive if the user connects it. A dropped session can then continue from the last finished part. Render audio once for the full length and add it at the end, which avoids clicks at joins.
- Finish with `ffprobe`: check duration, frame count, size and that audio exists.

**Step A: same renderer, off the user's computer.** Headless Chrome runs `renderFrame` and encodes there. The existing browser exporter already ran this way in my test environment, without a GPU. This is the safe first version and should look the same as local export.

**Step B: use the NVIDIA encoder (untested).** Send raw frames from the page to `ffmpeg` through a local WebSocket and encode with `h264_nvenc`.
- Convert to NV12 in a WebGL pass before reading pixels back. A canvas `VideoFrame` generally cannot be copied out directly as I420.
- NV12 at 1080p60 is about 187 MB/s, so measure the transfer as well as the encode.
- Check that Chrome really uses the GPU. If `WEBGL_debug_renderer_info` reports SwiftShader or llvmpipe, it does not.

**Step C: full GPU path for simple sections (untested).** Decode, scale and encode plain clips with FFmpeg's CUDA filters, and use Chrome only for frames with lyrics or effects.

**Decision rule.** Add a benchmark cell that renders the same 20-second project each way and prints frames per second and the GPU name.
- Ship Step A regardless.
- Keep Step B only if it is at least 1.3× faster than Step A.
- Start Step C only if Step B is still slower than real time at 1080p30.
- Do not advertise a speed until the benchmark has run on Colab.

### 5.4 Where a free GPU really helps
Separate notebooks that return a file to import. Check each model's licence first.

| Job | Returns | Why it matters here |
|---|---|---|
| Word-level lyric timing (WhisperX) | lyrics JSON | Makes the existing "WhisperX" option real |
| Vocal separation (Demucs) | vocals and instrumental WAV | Better lyric timing, karaoke versions |
| Background removal | matte video | CapCut-style cutout; used by `matteAssetId` |
| Upscaling or frame interpolation | new video asset | Improves AI-generated or low-quality clips |

---

## 6. CapCut features

This list is based on CapCut's publicly visible behaviour. Build our own code, names, icons, templates and effects. Do not copy CapCut's code, assets, fonts, sounds or branding.

**Already in Joelizer; keep:** split, trim, duplicate, copy and paste, constant speed, snapping to beats, clips and lyrics, box selection, group move, framing, simple pan and zoom, word karaoke, kinetic lyrics, bilingual lyrics, visualizers, Auto Edit with protected clips, overlay effects, stock media, saved projects.

### Must have (Phase 3)

| Feature | Behaviour to build |
|---|---|
| Multiple tracks | One magnetic main track plus overlay, text, effect and audio tracks. Drag an item up to make an overlay. Higher tracks draw on top |
| Magnetic main track | Deleting or trimming closes the gap. A toolbar switch turns this off. Lyrics and song stay fixed to song time unless linked |
| Trim tools | Trim left or right of playhead (`Q` / `W`), ripple delete, slip and roll |
| Keyframes | Diamond button beside each animatable value. Diamonds appear on the clip. Easing: linear, in, out, both, hold, custom |
| Canvas editing | Select, move, scale and rotate on the preview with handles, centre and edge guides, and numeric values in the inspector |
| Speed curves | Presets: montage, hero, bullet, jump, flash in, flash out, custom. Item length updates with the curve |
| Reverse and freeze frame | Freeze inserts a still at the playhead, 3 s by default. Reverse makes a cached reversed copy instead of decoding backwards live |
| Real transitions | Fade through black, crossfade, dissolve, slide ×4, push, zoom, blur, spin, glitch, flash, light leak. Drag to a cut; drag its edge to change length; "Apply to all" |
| Clip animations | In, out and loop, with duration |
| Text | Title and subtitle items with font, stroke, shadow, background, spacing, curve, presets and animations |
| Colour | Exposure, contrast, highlights, shadows, saturation, temperature, tint, sharpen, vignette, plus LUT filters with strength and `.cube` import |
| Audio | Fade handles on clips, volume keyframes, detach audio, voice recording, several audio tracks, automatic music ducking |
| Beat tools | Beat markers on the song, manual tap, every beat / 2 / 4, "Cut to beat" for selected clips |

### Next (Phase 5)

| Feature | Note |
|---|---|
| Chroma key | Colour picker, similarity, edge smoothness, spill removal |
| Masks | Line, mirror, circle, rectangle, heart, star; feather, invert, keyframes |
| Blend modes | Normal, screen, multiply, overlay, soft light, add, lighten, darken |
| Effect track | Shake, RGB split, blur, VHS, strobe, bloom, lens; can follow the beat |
| Compound clips | Group items into one nested clip |
| Templates | Save a project with replaceable media slots. Match Auto Edit cuts to a template |
| Proxy editing | Make 540p proxies for large files; export always uses the originals |
| Cover image | Choose a frame, add text, export PNG |
| Stickers and shapes | Our own small set plus PNG, WebP and GIF import |
| Reframe | Change 16:9 to 9:16 with editable subject positions |

### Not now
Accounts, cloud collaboration, effect marketplaces, AI avatars, text-to-speech, beauty filters and mobile apps. They need a server or licensing, or do not serve the core music video job.

### Details that are easy to get wrong
- **Speed curves:** source time is `in + ∫ speed dt`. Use the exact integral for each straight segment. Preview, export and audio must call the same function.
- **Transitions:** keep today's rule that the incoming clip plays before the cut, so song sync does not move. If the source has too little spare footage, shorten the transition and tell the user.
- **Colour order:** source → chroma → colour adjust → LUT → mask → transform → blend. Lock this order with tests.
- **Randomness:** glitch, shake and grain use the project seed and frame number, never `Math.random()` or the wall clock.

---

## 7. UI and experience (Phase 3, with the new timeline)

### 7.1 What is wrong now
- Green marks everything: buttons, labels, icons, badges and borders. Nothing stands out.
- 576 text styles are 7–10 px. Many are uppercase monospace. The faintest grey, `#5E6877` on `#12161C`, has 3.2:1 contrast; small text needs 4.5:1.
- There are 236 different hard-coded colours in 1,841 places, so consistent changes are nearly impossible.
- There is no contextual inspector. Clip settings are under "Design" on the left and follow the clip under the playhead instead of the selected clip.
- The top bar shows six studios at equal weight. On a phone they collapse to a cut-off "LRC".
- The aspect ratio shows as "16:9 16:9 (LANDSCAPE)", and the first section badge is clipped to "SE".
- Timeline zoom only covers 1–20× of the full song, so short clips on a long song cannot be opened up enough.

### 7.2 Design idea: the song is the ruler
CapCut's timeline is built around footage. Joelizer's should be built around the song. That is the one bold element; everything else stays quiet.

- The ruler is a tall band showing real sections, such as Verse and Chorus, over the song's waveform, with beat lines that appear as you zoom in.
- Lyrics sit directly below as readable words. Clips sit below the words they illustrate.
- When a clip edge meets a beat or word start, both light up briefly. This makes musical sync visible.
- Click a section to select its time range, then fill, loop or export it.

### 7.3 Layout

```
┌ Joelizer  Project name ▾  Saved     Write  Lyrics  Video  Sound        9:16 ▾  Export ┐
├──────┬───────────────┬───────────────────────────────┬──────────────────┤
│ Media│ Library       │            Preview            │ Inspector        │
│ Text │ for the tool  │                               │ for the selection│
│ FX   │               ├───────────────────────────────┤ Video Audio Speed│
│ Auto │               │ 0:42.10   ◀  ▶  ▶   Fit  Full │ Animate Colour   │
├──────┴───────────────┴───────────────────────────────┴──────────────────┤
│ Undo Redo │ Split Trim◀ Trim▶ Delete │ Magnet Snap Beats       − zoom +  │
│ SONG   ▓▓ Verse ▓▓▓▓▓▓│▓▓▓ Chorus ▓▓▓▓▓▓▓│  waveform and beats           │
│ Lyrics   neon   lights   on   the   river                                │
│ Overlay        [ clip ]                                                  │
│ Main   [ filmstrip ][ filmstrip ][ filmstrip ]                           │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Four areas:** Write (LRC Studio), Lyrics, Video and Sound (Music Studio, Audio Lab, YouTube Audio). Old tab ids keep working.
- **Inspector:** follows the selection, never the playhead. With nothing selected it shows project settings. With several items it shows shared values and "Mixed".
- **Panels:** resizable and remembered. Keep the current preview/timeline divider and its keyboard support.

### 7.4 Design tokens
Put these in `src/index.css`. Components may not use raw hex values, except in user-facing colour presets.

| Token | Value | Use |
|---|---|---|
| `bg` | `#111318` | App background and timeline |
| `surface` | `#191C22` | Panels |
| `raised` | `#23272F` | Inputs, menus, clips |
| `line` | `#323843` | Dividers |
| `text` / `text-2` / `text-3` | `#ECEFF3` / `#AEB6C2` / `#8A93A1` | All pass 4.5:1 on the three backgrounds |
| `accent` | user colour, `#00E676` default | Export, selection, playhead and keyboard focus only |
| `video` / `lyrics` / `audio` / `effect` | `#6EA8FE` / `#F2B84B` / `#3CCB9B` / `#C792EA` | Item type, always with an icon or label |
| `danger` | `#FF6B6B` | Destructive actions and errors |

If a user picks a dark accent, choose black or white text on it by contrast.

- **Type:** Plus Jakarta Sans throughout. Sizes 12, 13, 15 and 20 px, with 11 px only for ruler numbers. Monospace only for timecode.
- **Labels:** sentence case. "Snap", not "SNAP: ON".
- **Spacing:** 4, 8, 12, 16, 24. **Corners:** 4 px for clips, 6 px for controls, 10 px for dialogs.
- **Targets:** at least 28 px on desktop and 44 px on touch.

### 7.5 Interaction
- **First screen:** "Add your song" is the main action. Then "Add clips", then "Make a first cut". A sample project lets people try it at once.
- **Import:** drop files anywhere. Filmstrips and waveforms fill in progressively and work is never blocked.
- **Zoom:** zoom around the cursor in pixels per second, from the full song to single frames. `Shift+Z` fits all.
- **Dragging:** auto-scroll near edges, show a drop line and time tooltip, hold `Alt` to turn off snapping, `Esc` to cancel.
- **Hover:** scrub library clips on hover. Do not scrub the main preview on hover.
- **Motion:** 120 ms for feedback, 180 ms for panels, only when the user did something. Remove the staggered panel entrances. Respect reduced-motion settings everywhere.
- **Feedback:** use a toast with Undo for deletions. Replace `window.prompt` and `window.confirm`. Show "Saving", "Saved" or "Couldn't save".
- **Phone:** preview on top, timeline below, one bottom tool bar that changes with the selection, and sheets for settings.
- **Accessibility:** clips are focusable with names such as "Beach.mp4, 0:12 to 0:15". Arrow keys nudge a focused clip. Menus and dialogs return focus when closed.

### 7.6 Shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `Space` | Play or pause | `Ctrl/Cmd+B` | Split at playhead |
| `←` `→` | One frame | `Q` / `W` | Trim left / right |
| `Shift+←` `→` | One second | `Delete` | Delete selection |
| `↑` `↓` | Previous or next cut | `Ctrl/Cmd+Z`, `+Shift` | Undo, redo |
| `M` | Add marker | `N` | Snapping on or off |
| `[` `]` | Lyric start and end, **Write area only** | `Ctrl/Cmd+S` | Save now |

This changes existing keys. Arrow keys now seek 5 s; `Shift+arrow` and `N` now change track; `Ctrl+S` now toggles snapping. Move track changes to `Alt+←` `→`, and show the new list once after updating.

---

## 8. Build order and checks

Work on a branch. Commit after each phase and keep the app usable at every step.

| Phase | Work | Done when |
|---|---|---|
| 0 | Section 2 bugs | Each bug has a test that failed before and passes now |
| 1 | Engine, project v2, transport, saving, undo | Old projects open unchanged; preview and export match |
| 2 | Browser export | Worker export works; the editor stays responsive; targets below pass |
| 3 | New timeline, inspector, visual design, must-have features | Every must-have feature works in preview **and** export |
| 4 | Project file and Colab Step A, then the benchmark | A project renders on a fresh Colab session and passes `ffprobe` |
| 5 | Next features and AI notebooks | Same rule as Phase 3 |

**Targets on the 2-core test machine above**
- Same-file crossfade test: no more than 2× the plain-cut time, and one decoder start per clip.
- Playback with 80 clips and 50 lyric lines: at least 50 fps in a production build.
- Dragging a clip: no project save until release, then one.
- First load: under 350 KB of compressed JavaScript before opening a studio.

**Tests for every visual feature**
1. A unit test for its timing or maths.
2. A parity test: the same project and time in preview and export, compared as images with a small tolerance.
3. A project save, reload and undo test.

Keep the existing tests. `npx tsc --noEmit` and `npm run build` both pass today and must keep passing. If a test locks in old behaviour that this spec changes, update it and explain why in the commit.

**Do not**
- drop lyric, bilingual, visualizer, vinyl, DAW, Audio Lab or project features;
- fake results: no invented progress, waveforms, beats or engine names;
- lower resolution or quality without telling the user;
- add a paid service or require an account;
- show a feature in the UI before it works in export.

---

## 9. Decisions already made

Joel can change any of these before the build starts.

1. Browser export stays the default; Colab is optional.
2. Colab uses a project file and notebook, not a live connection to the website.
3. Remotion is retired once the shared renderer matches it.
4. MV Studio becomes the "Video" area and gets the CapCut features first. Lyrics Video uses the same engine but keeps its simpler screen.
5. Green stays as the default brand colour, used much less.

---

## 10. Prompt for the implementation session

> Read `JOELIZER_BUILD_SPEC.md` in full, then check its file references against the current code, because the repo may have moved on. Work on a new branch. Complete Phase 0 and commit, then continue phase by phase in the order in section 8. Run the checks for each phase before starting the next, and fix failures rather than skipping them. Follow section 9 unless I say otherwise. If you run out of room, stop at the end of a phase with the app working and list exactly what remains. Report measured results only, and say plainly what you could not test.
