/**
 * Headless render harness. Loaded by colab/render.mjs in Chrome; it runs the
 * same compositor as the in-app exporter, so output matches the editor.
 *
 *   mode "webcodecs": Chrome encodes H.264/AAC and the MP4 is posted back.
 *                     A frame range lets several pages render parts in parallel.
 *   mode "audio":     the mixed soundtrack is posted back as WAV.
 *   mode "frames":    experimental. Raw RGBA frames are posted to ffmpeg
 *                     (libx264 or h264_nvenc). Measured slower than "webcodecs"
 *                     because moving raw frames out of Chrome is the bottleneck.
 */
import '../index.css';
import { useStore } from '../store/useStore';
import { useLyricsVideoStore } from '../store/useLyricsVideoStore';
import { OfflineFrameCompositor } from '../lib/renderers/OfflineFrameCompositor';
import { OfflineWebCodecsRenderer, decodeSoundtrack } from '../lib/renderers/OfflineWebCodecsRenderer';
import type { CanonicalProjectJson } from '../types/projectJson';

type Options = {
  mode: 'webcodecs' | 'frames' | 'audio';
  /** Frame range [from, to) on the export frame grid. */
  from?: number; to?: number;
  /** Frames rendered before `from` and thrown away, so smoothed visualizer state matches a single pass. */
  warmup?: number;
  sendAudio?: boolean;
  worker?: number;
};
const status = (text: string) => { const el = document.getElementById('status'); if (el) el.textContent = text; };
const post = async (path: string, body: BodyInit) => {
  const response = await fetch(path, { method: 'POST', body });
  if (!response.ok) throw new Error(`Render server rejected ${path} (HTTP ${response.status})`);
};
const report = (worker: number, data: object) =>
  fetch('/__progress', { method: 'POST', body: JSON.stringify({ worker, ...data }) }).catch(() => {});

function bundleUrl(path: string | null | undefined): string | null | undefined {
  return path && path.startsWith('media/') ? `/__bundle/${path}` : path;
}
function resolveMedia(project: CanonicalProjectJson): CanonicalProjectJson {
  project.audio.url = bundleUrl(project.audio.url) ?? null;
  project.audio.albumArt = bundleUrl(project.audio.albumArt) ?? null;
  project.background.value = bundleUrl(project.background.value) || project.background.value;
  project.background.videoUrl = bundleUrl(project.background.videoUrl) ?? undefined;
  for (const clip of project.videoClips) clip.url = bundleUrl(clip.url) || clip.url;
  for (const item of project.overlays || []) item.url = bundleUrl(item.url) ?? undefined;
  return project;
}
async function loadFonts(project: CanonicalProjectJson): Promise<void> {
  const families = new Set<string>([project.lyrics.fontFamily, 'Plus Jakarta Sans', 'Inter',
    ...(project.overlays || []).map(item => item.fontFamily || 'Montserrat')]);
  await Promise.all([...families].filter(Boolean).flatMap(family =>
    ['500', '700', '800', '900'].map(weight => document.fonts.load(`${weight} 48px "${family}"`).catch(() => []))));
  await document.fonts.ready;
}
function wavFromAudioBuffer(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels, frames = buffer.length;
  const data = new DataView(new ArrayBuffer(44 + frames * channels * 2));
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) data.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); data.setUint32(4, 36 + frames * channels * 2, true); text(8, 'WAVEfmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, channels, true);
  data.setUint32(24, buffer.sampleRate, true); data.setUint32(28, buffer.sampleRate * channels * 2, true);
  data.setUint16(32, channels * 2, true); data.setUint16(34, 16, true); text(36, 'data');
  data.setUint32(40, frames * channels * 2, true);
  const pcm = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  let offset = 44;
  for (let i = 0; i < frames; i++) for (let channel = 0; channel < channels; channel++) {
    const sample = Math.max(-1, Math.min(1, pcm[channel][i]));
    data.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true); offset += 2;
  }
  return new Blob([data], { type: 'audio/wav' });
}

async function render(project: CanonicalProjectJson, stores: { main?: object; lyricsVideo?: object } | null, options: Options) {
  const worker = options.worker ?? 0;
  if (stores?.main) useStore.setState(stores.main as never);
  if (stores?.lyricsVideo) useLyricsVideoStore.setState(stores.lyricsVideo as never);
  resolveMedia(project);
  status('Loading fonts…');
  await loadFonts(project);
  const totalFrames = Math.max(1, Math.ceil(project.exportRange.duration * project.fps));

  const from = Math.max(0, options.from ?? 0), to = Math.min(totalFrames, options.to ?? totalFrames);
  if (options.mode === 'audio') {
    const audio = await decodeSoundtrack(project);
    if (audio) await post('/__audio', wavFromAudioBuffer(audio));
    return { audio: !!audio };
  }
  if (options.mode === 'webcodecs') {
    // A part of the timeline on the same frame grid as the full export.
    const start = project.exportRange.start + from / project.fps;
    const duration = (to - from) / project.fps;
    const part: CanonicalProjectJson = { ...project, exportRange: { start, end: start + duration, duration } };
    const count = to - from;
    const result = await new OfflineWebCodecsRenderer().render(part, progress => {
      status(progress.stageMessage);
      // The renderer reports 15..90 % while frames are produced.
      const done = Math.max(0, Math.min(1, (progress.progress - 15) / 75));
      void report(worker, { frame: Math.round(done * count), total: count, message: progress.stageMessage });
    });
    if (result.resolution && result.resolution !== project.resolution) {
      throw new Error(`Chrome on this machine cannot encode ${project.width}×${project.height} at ${project.fps} fps.`);
    }
    const blob = await (await fetch(result.outputUrl)).blob();
    const chunk = 16 * 1024 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunk) await post(`/__output?worker=${worker}`, blob.slice(offset, offset + chunk));
    void report(worker, { frame: count, total: count });
    return { frames: count, bytes: blob.size };
  }

  const compositor = new OfflineFrameCompositor(project);
  try {
    status('Decoding soundtrack…');
    const audio = await decodeSoundtrack(project);
    compositor.setAudioBuffer(audio);
    if (options.sendAudio && audio) await post('/__audio', wavFromAudioBuffer(audio));
    await compositor.prepare();
    const { width, height, fps } = project;
    const frameBytes = width * height * 4;
    const perBatch = Math.max(1, Math.floor(48 * 1024 * 1024 / frameBytes));
    let batch = new Uint8Array(perBatch * frameBytes), filled = 0;
    const ctx = compositor.canvas.getContext('2d')!;
    for (let index = Math.max(0, from - (options.warmup ?? 0)); index < to; index++) {
      const canvas = await compositor.frame(project.exportRange.start + index / fps);
      if (index < from) continue;
      const target = batch.subarray(filled * frameBytes, (filled + 1) * frameBytes);
      let copied = false;
      try {
        const frame = new VideoFrame(canvas, { timestamp: Math.round(index * 1e6 / fps) });
        try { await frame.copyTo(target, { format: 'RGBA' } as VideoFrameCopyToOptions); copied = true; } finally { frame.close(); }
      } catch { /* fall back to a canvas read-back */ }
      if (!copied) target.set(ctx.getImageData(0, 0, width, height).data);
      if (++filled === perBatch || index === to - 1) {
        // A Blob body uploads several times faster than a typed array in Chrome.
        await post(`/__frames?worker=${worker}`, new Blob([batch.subarray(0, filled * frameBytes)]));
        batch = new Uint8Array(perBatch * frameBytes); filled = 0;
        status(`Rendered frame ${index + 1} of ${totalFrames}`);
        void report(worker, { frame: index + 1 - from, total: to - from });
      }
    }
    return { frames: to - from, decoders: compositor.decoderSessionsOpened };
  } finally { compositor.dispose(); }
}

(window as never as { joelizerRender: typeof render }).joelizerRender = render;
status('Joelizer render harness: ready.');
