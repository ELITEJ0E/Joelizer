/**
 * Portable project file (.joelizer): a ZIP holding the export project, the
 * editor settings the renderer reads, and every media file it uses. It can be
 * rendered outside the browser tab (render script, Colab or Kaggle notebook)
 * and doubles as a full backup of a project.
 */
import { buildCanonicalProjectJson } from './projectJsonBuilder';
import { useStore } from '../store/useStore';
import { useLyricsVideoStore } from '../store/useLyricsVideoStore';
import type { CanonicalProjectJson, ExportModeType, ExportResolutionType } from '../types/projectJson';

export const BUNDLE_FORMAT = 'joelizer-bundle';
export const BUNDLE_VERSION = 1;
export interface BundleManifest {
  format: typeof BUNDLE_FORMAT;
  version: number;
  createdAt: string;
  projectName: string;
  files: { path: string; size: number; sha256: string }[];
}
export interface BundleStores {
  main: Record<string, unknown>;
  lyricsVideo: Record<string, unknown>;
}

const EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/aac': 'aac', 'audio/webm': 'webm',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg'
};
function extensionFor(url: string, type: string): string {
  const known = EXTENSIONS[type.split(';')[0].trim().toLowerCase()];
  if (known) return known;
  const match = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url.startsWith('blob:') || url.startsWith('data:') ? '' : url);
  return match ? match[1].toLowerCase() : 'bin';
}
async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
/** Plain JSON copy of a store's data (functions, files and elements are dropped). */
function plainState(state: object, skip: string[] = []): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    if (typeof value === 'function' || skip.includes(key)) continue;
    try { result[key] = JSON.parse(JSON.stringify(value)); } catch { /* not serialisable */ }
  }
  return result;
}

export async function buildProjectBundle(options: {
  resolution: ExportResolutionType; fps: number; quality: 'balanced' | 'high' | 'maximum'; mode: ExportModeType;
  onProgress?: (message: string) => void;
}): Promise<{ blob: Blob; fileName: string; manifest: BundleManifest }> {
  const { default: JSZip } = await import('jszip');
  const project: CanonicalProjectJson = await buildCanonicalProjectJson({
    resolution: options.resolution, fps: options.fps, quality: options.quality,
    modeOverride: options.mode, skipStaging: true
  });
  const zip = new JSZip();
  const files: BundleManifest['files'] = [];
  const packed = new Map<string, Promise<string | null>>();
  const pack = (url: string | null | undefined, required: boolean): Promise<string | null> => {
    if (!url || url.startsWith('#') || /^(linear|radial|conic)-gradient/.test(url)) return Promise.resolve(url ?? null);
    const existing = packed.get(url);
    if (existing) return existing;
    const pending = (async () => {
      try {
        options.onProgress?.(`Packing media ${packed.size} …`);
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const buffer = await blob.arrayBuffer();
        const hash = await sha256(buffer);
        const path = `media/${hash.slice(0, 32)}.${extensionFor(url, blob.type)}`;
        if (!files.some(file => file.path === path)) {
          zip.file(path, buffer, { compression: 'STORE' });
          files.push({ path, size: buffer.byteLength, sha256: hash });
        }
        return path;
      } catch (error) {
        if (required) throw new Error(`Could not read a media file for the project file (${error instanceof Error ? error.message : error}). Re-import it and try again.`);
        return null;
      }
    })();
    packed.set(url, pending);
    return pending;
  };

  project.audio.url = await pack(project.audio.audioDataUri || project.audio.url, true);
  project.audio.audioDataUri = null;
  project.audio.albumArt = await pack(project.audio.albumArt, false);
  if (project.background.type === 'video') {
    const video = project.background.videoUrl || project.background.value;
    project.background.videoUrl = (await pack(video, false)) ?? undefined;
    if (project.background.videoUrl) project.background.value = project.background.videoUrl;
  } else if (project.background.type === 'image') {
    project.background.value = (await pack(project.background.value, false)) || '#111111';
  }
  for (const clip of project.videoClips) {
    if (clip.type === 'video' || clip.type === 'image') clip.url = (await pack(clip.url, true))!;
  }
  for (const item of project.overlays || []) {
    if (item.kind !== 'text' && item.url) item.url = (await pack(item.url, true))!;
  }

  const stores: BundleStores = {
    main: plainState(useStore.getState(), ['audioFile', 'audioUrl', 'tracks', 'waveformPeaks', 'isPlaying', 'currentTime',
      'exportResolutionOverride']),
    lyricsVideo: plainState(useLyricsVideoStore.getState())
  };
  const manifest: BundleManifest = { format: BUNDLE_FORMAT, version: BUNDLE_VERSION,
    createdAt: new Date().toISOString(), projectName: project.projectName, files };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('project.json', JSON.stringify(project));
  zip.file('stores.json', JSON.stringify(stores));
  options.onProgress?.('Writing project file …');
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
  const safeName = (project.projectName || 'Joelizer project').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'Joelizer project';
  return { blob, fileName: `${safeName}.joelizer`, manifest };
}
