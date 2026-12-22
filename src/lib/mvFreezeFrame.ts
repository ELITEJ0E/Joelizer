import { useMVStore, type TimelineClip } from '../store/useMVStore';
import { clipSourceTime, getClipSpeed } from './clipSpeed';

/**
 * Freeze frame: hold the picture under the playhead for `hold` seconds.
 * The clip is split, a still made from that exact source frame is inserted,
 * and everything after it moves later by the same amount.
 */
export async function freezeFrameAtPlayhead(clipId: string, time: number, hold = 2): Promise<{ ok: boolean; error?: string }> {
  const state = useMVStore.getState();
  const clip = state.timelineClips.find(c => c.id === clipId);
  const asset = state.videoAssets.find(a => a.id === clip?.assetId);
  if (!clip || !asset || (clip.type ?? asset.type) !== 'video') return { ok: false, error: 'Select a video clip first.' };
  if (clip.locked) return { ok: false, error: 'Unlock the clip first.' };
  if (time <= clip.startTime + 0.1 || time >= clip.endTime - 0.1) {
    return { ok: false, error: 'Move the playhead inside the clip.' };
  }
  if (state.timelineClips.some(c => c.locked && c.startTime >= clip.endTime - 0.001)) {
    return { ok: false, error: 'A locked clip later on the timeline cannot be moved. Unlock it first.' };
  }
  const sourceTime = clipSourceTime(clip, time);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  if (!asset.url.startsWith('blob:') && !asset.url.startsWith('data:')) video.crossOrigin = 'anonymous';
  video.src = asset.url;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 15000);
      video.addEventListener('loadeddata', () => { clearTimeout(timer); resolve(); }, { once: true });
      video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('could not be decoded')); }, { once: true });
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 15000);
      video.addEventListener('seeked', () => { clearTimeout(timer); resolve(); }, { once: true });
      video.currentTime = Math.min(sourceTime, Math.max(0, (video.duration || sourceTime) - 0.01));
    });
    const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('could not be captured');
    const thumb = document.createElement('canvas');
    thumb.width = 240; thumb.height = Math.round(240 * canvas.height / canvas.width);
    thumb.getContext('2d')!.drawImage(canvas, 0, 0, thumb.width, thumb.height);
    const stamp = Date.now().toString(36);
    const file = new File([blob], `${asset.name.replace(/\.[^.]+$/, '')}-freeze-${stamp}.png`, { type: 'image/png' });
    const stillId = `asset-freeze-${stamp}`;
    state.addVideoAsset({ id: stillId, file, url: URL.createObjectURL(file), name: file.name, type: 'image',
      duration: hold, thumbnail: thumb.toDataURL('image/jpeg', 0.7), sourceType: 'local', status: 'ready' });

    const speed = getClipSpeed(clip);
    const round = (value: number) => Math.round(value * 100) / 100;
    const at = round(time);
    const before: TimelineClip = { ...clip, endTime: at, trimEnd: round(clip.trimStart + (at - clip.startTime) * speed),
      editOrigin: 'manual', manuallyEdited: true };
    const still: TimelineClip = { id: `clip-freeze-${stamp}`, assetId: stillId, type: 'image', startTime: at,
      endTime: round(at + hold), trimStart: 0, trimEnd: hold, fit: clip.fit, zoom: clip.zoom, heightScale: clip.heightScale,
      offsetX: clip.offsetX, offsetY: clip.offsetY, brightness: clip.brightness, contrast: clip.contrast,
      saturation: clip.saturation, blur: clip.blur, filterPreset: clip.filterPreset, filterStrength: clip.filterStrength,
      rotation: clip.rotation, flipX: clip.flipX, flipY: clip.flipY, effect: 'none', transition: 'cut',
      transitionManuallyEdited: true, editOrigin: 'manual', manuallyEdited: true };
    const after: TimelineClip = { ...clip, id: `clip-after-freeze-${stamp}`, startTime: round(at + hold),
      endTime: round(clip.endTime + hold), trimStart: before.trimEnd, transition: 'cut', transitionManuallyEdited: true,
      animIn: 'none', editOrigin: 'manual', manuallyEdited: true };
    before.animOut = 'none';
    const clips = useMVStore.getState().timelineClips.flatMap(c => {
      if (c.id === clip.id) return [before, still, after];
      if (c.startTime >= clip.endTime - 0.001) return [{ ...c, startTime: round(c.startTime + hold), endTime: round(c.endTime + hold) }];
      return [c];
    }).sort((a, b) => a.startTime - b.startTime);
    useMVStore.setState({ timelineClips: clips, selectedClipId: still.id });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `The frame ${error instanceof Error ? error.message : 'could not be captured'}.` };
  } finally {
    video.removeAttribute('src'); video.load();
  }
}
