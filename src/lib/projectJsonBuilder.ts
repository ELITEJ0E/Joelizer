import { useOverlayEffectsStore } from '../store/useOverlayEffectsStore';
import { getEffectiveMVTransition } from './mvTransitionSettings';
import { useStore } from '../store/useStore';
import { effectiveLyricEnd } from './lyricTiming';
import { useMVStore } from '../store/useMVStore';
import { useLyricsVideoStore } from '../store/useLyricsVideoStore';
import { resolveMVLyricsStyle } from './mvLyricsStyle';
import { stageAssetIfNeeded } from './assetStaging';
import { pickClipLook } from './mvClipLook';
import type { MVOverlayItem } from './mvOverlays';
import { 
  CanonicalProjectJson, 
  CanonicalLyricLine, 
  CanonicalVideoClip, 
  ExportResolutionType, 
  ExportModeType, 
  getResolutionDimensions 
} from '../types/projectJson';

export async function buildCanonicalProjectJson(options?: {
  resolution?: ExportResolutionType;
  fps?: number;
  quality?: 'balanced' | 'high' | 'maximum';
  modeOverride?: ExportModeType;
  skipStaging?: boolean;
}): Promise<CanonicalProjectJson> {
  const mainStore = useStore.getState();
  const mvStore = useMVStore.getState();
  const lyricsVideoStore = useLyricsVideoStore.getState();

  const exportMode: ExportModeType = options?.modeOverride || lyricsVideoStore.videoMode || 'lyrics-video';
  const resolution: ExportResolutionType = options?.resolution || mainStore.exportResolutionOverride || '1080p';
  const fps = options?.fps || 60;
  const aspectRatio = mainStore.aspectRatio || '16:9';

  const { width, height } = getResolutionDimensions(aspectRatio, resolution);

  // Audio track info
  const currentTrack = mainStore.tracks[mainStore.currentTrackIndex];
  const audioDuration = mainStore.audioDuration || currentTrack?.duration || 0;
  const soundtrackSpeed = exportMode === 'music-video'
    ? Math.max(0.1, Math.min(8, mvStore.soundtrackSpeed ?? 1)) : 1;
  const maxMVClipEnd = exportMode === 'music-video'
    ? Math.max(0, ...mvStore.timelineClips.map(clip => clip.endTime), ...(mvStore.overlayItems || []).map(item => item.endTime))
    : 0;
  const maxLyricEnd = Math.max(0, ...(mainStore.lyricsSettings.lines || []).map(line => line.endTime || 0));
  const projectEnd = Math.max(audioDuration / soundtrackSpeed, maxMVClipEnd, maxLyricEnd) || 10;
  
  let rawAudioUrl = mainStore.audioUrl || currentTrack?.url || null;
  let stagedAudioUrl: string | null = rawAudioUrl;

  if (!options?.skipStaging) {
    try {
      if (mainStore.audioFile) {
        const staged = await stageAssetIfNeeded(mainStore.audioFile, 'track_audio');
        if (staged) stagedAudioUrl = staged;
      } else if (rawAudioUrl) {
        const staged = await stageAssetIfNeeded(rawAudioUrl, 'track_audio');
        if (staged) stagedAudioUrl = staged;
      }
    } catch (stagingErr) {
      throw new Error(`Cannot prepare soundtrack for server rendering: ${stagingErr instanceof Error ? stagingErr.message : String(stagingErr)}`);
    }
  }

  const rangeStart = Math.max(0, mainStore.exportRangeStart || 0);
  const rawRangeEnd = mainStore.exportRangeEnd;
  // The default range created when loading audio must not silently truncate a longer MV timeline.
  const inheritedAudioEnd = exportMode === 'music-video' &&
    (maxMVClipEnd > audioDuration || Math.abs(soundtrackSpeed - 1) > 0.0001)
    && rawRangeEnd !== null && Math.abs(rawRangeEnd - audioDuration) < 0.02;
  const rangeEnd = (rawRangeEnd !== null && rawRangeEnd > rangeStart && !inheritedAudioEnd)
    ? rawRangeEnd : projectEnd;
  if (!Number.isFinite(rangeEnd) || rangeEnd <= rangeStart) {
    throw new Error('Export end must be greater than the start time');
  }
  const duration = Math.max(1 / fps, rangeEnd - rangeStart);

  // Process lyrics lines and word-level timestamps
  const rawLines = mainStore.lyricsSettings.lines || [];
  const canonicalLines: CanonicalLyricLine[] = rawLines.map((line, idx) => {
    const lineStart = typeof line.startTime === 'number' ? line.startTime : idx * 4;
    const lineEnd = line.endTimeAuto
      ? effectiveLyricEnd(line, rawLines, projectEnd)
      : typeof line.endTime === 'number' ? line.endTime : lineStart + 3.5;

    let canonicalWords = undefined;
    if (Array.isArray(line.words) && line.words.length > 0) {
      canonicalWords = line.words.map((w, wIdx) => {
        const wStart = w.start ?? w.startTime ?? lineStart + (wIdx * 0.3);
        const wEnd = w.end ?? w.endTime ?? wStart + 0.3;
        return {
          word: w.word,
          startTime: Number(wStart.toFixed(3)),
          endTime: Number(wEnd.toFixed(3))
        };
      });
    } else if (line.text && line.text.trim().length > 0) {
      // Auto-distribute word karaoke timing across line duration
      const tokens = line.text.trim().split(/\s+/);
      const lineDur = Math.max(0.6, lineEnd - lineStart);
      const wordDur = lineDur / tokens.length;
      canonicalWords = tokens.map((word, wIdx) => {
        const wStart = lineStart + (wIdx * wordDur);
        const wEnd = wStart + (wordDur * 0.95);
        return {
          word,
          startTime: Number(wStart.toFixed(3)),
          endTime: Number(wEnd.toFixed(3))
        };
      });
    }

    return {
      id: line.id || `line-${idx}`,
      startTime: Number(lineStart.toFixed(3)),
      endTime: Number(lineEnd.toFixed(3)),
      text: line.text || '',
      secondaryText: line.secondaryText,
      words: canonicalWords
    };
  });

  // Lyrics Video is its own canvas composition. Do not serialize unrelated
  // MV timeline clips into it; the server compositor could treat those as
  // active clips and suppress the artwork / visualizer overlay.
  const rawClips = exportMode === 'music-video' ? (mvStore.timelineClips || []) : [];
  const canonicalClips: CanonicalVideoClip[] = [];

  // Upload each source file once, however many clips are cut from it.
  const stagedByAsset = new Map<string, Promise<string>>();
  const resolveAssetUrl = (assetId: string): Promise<string> => {
    const cached = stagedByAsset.get(assetId);
    if (cached) return cached;
    const asset = mvStore.videoAssets.find(a => a.id === assetId);
    const local = asset?.url || assetId;
    const pending = (async () => {
      if (options?.skipStaging || !local) return local;
      return (await stageAssetIfNeeded(asset?.file || local, `asset_${assetId}`)) || local;
    })();
    stagedByAsset.set(assetId, pending);
    return pending;
  };

  for (const clip of rawClips) {
    const asset = mvStore.videoAssets.find(a => a.id === clip.assetId);
    const clipUrl = await resolveAssetUrl(clip.assetId);

    const transition = getEffectiveMVTransition(
      clip, mvStore.autoTransitions, mvStore.defaultTransition, mvStore.transitionDuration
    );
    canonicalClips.push({
      id: clip.id,
      assetId: clip.assetId,
      url: clipUrl,
      type: clip.type || asset?.type || 'video',
      startTime: Number(clip.startTime.toFixed(3)),
      endTime: Number(clip.endTime.toFixed(3)),
      duration: Number((clip.endTime - clip.startTime).toFixed(3)),
      trimStart: Number(clip.trimStart.toFixed(3)),
      trimEnd: Number(clip.trimEnd.toFixed(3)),
      speed: clip.speed ?? 1,
      audioMuted:clip.audioMuted!==false,
      audioVolume:clip.audioVolume??1,
      fit: clip.fit,
      zoom: clip.zoom,
      heightScale: clip.heightScale,
      offsetX: clip.offsetX,
      offsetY: clip.offsetY,
      effect: clip.effect || 'none',
      transition: transition.type,
      transitionDuration: transition.duration,
      ...pickClipLook(clip)
    });
  }

  const overlays: MVOverlayItem[] = [];
  for (const item of exportMode === 'music-video' ? (mvStore.overlayItems || []) : []) {
    if (item.kind === 'text') { overlays.push({ ...item }); continue; }
    if (!item.assetId || !mvStore.videoAssets.some(a => a.id === item.assetId)) continue;
    overlays.push({ ...item, url: await resolveAssetUrl(item.assetId) });
  }

  // Typography & background configuration
  const typo = lyricsVideoStore.typographyOverride;
  const bg = lyricsVideoStore.customBackground;
  const artwork = lyricsVideoStore.artworkOverride;
  const vis = mainStore.visualizerSettings;

  let albumArtUrl = currentTrack?.albumArt || mainStore.albumArt;
  if (!options?.skipStaging && albumArtUrl) {
    albumArtUrl = (await stageAssetIfNeeded(albumArtUrl, 'album_art')) || albumArtUrl;
  }

  let bgVideoUrl = bg.videoUrl;
  if (!options?.skipStaging && bgVideoUrl) {
    bgVideoUrl = (await stageAssetIfNeeded(bgVideoUrl, 'bg_video')) || bgVideoUrl;
  }

  let bgValue = bg.value || '#111111';
  if (!options?.skipStaging && bg.type === 'image' && bgValue) {
    bgValue = (await stageAssetIfNeeded(bgValue, 'bg_image')) || bgValue;
  }

  const projectJson: CanonicalProjectJson = {
    version: '1.0',
    exportMode,
    projectName: mainStore.name || 'Joelizer Video Production',
    aspectRatio,
    fps,
    resolution,
    exportQuality: options?.quality ?? 'high',
    width,
    height,
    exportRange: {
      start: Number(rangeStart.toFixed(3)),
      end: Number(rangeEnd.toFixed(3)),
      duration: Number(duration.toFixed(3))
    },
    audio: {
      url: stagedAudioUrl,
      speed: soundtrackSpeed,
      muted:exportMode==='music-video'&&mvStore.soundtrackMuted,
      volume:exportMode==='music-video'?mvStore.soundtrackVolume:1,
      audioDataUri: null,
      title: currentTrack?.name || mainStore.name || 'Untitled Song',
      artist: currentTrack?.artist || 'Joelizer Studio',
      albumArt: albumArtUrl,
      duration: audioDuration,
      bpm: mvStore.songAnalysis?.bpm ? mvStore.songAnalysis.bpm * soundtrackSpeed : undefined,
      key: mvStore.songAnalysis?.key
    },
    lyrics: {
      lines: canonicalLines,
      fontFamily: typo.fontFamily || 'Permanent Marker',
      fontWeight: typo.fontWeight || '700',
      fontSizeScale: typo.fontSizeScale || 1.0,
      textColor: typo.textColor || '#ffffff',
      activeWordColor: typo.activeWordColor || '#fde047',
      inactiveWordColor: typo.inactiveWordColor || 'rgba(255, 255, 255, 0.7)',
      glowColor: typo.glowColor || '#eab308',
      showContainerPill: typo.showContainerPill ?? false,
      pillBgColor: typo.pillBgColor || 'rgba(10, 10, 12, 0.85)',
      animationStyle: exportMode === 'music-video'
        ? resolveMVLyricsStyle(mainStore.lyricsSettings?.animationStyle, lyricsVideoStore.animationStyle)
        : lyricsVideoStore.animationStyle,
      kineticPalette: lyricsVideoStore.kineticPalette || 'solid',
      kineticColor: lyricsVideoStore.kineticColor || '#ffffff',
      kineticGlow: lyricsVideoStore.kineticGlow,
      kineticIntensity: lyricsVideoStore.kineticIntensity ?? 1,
      position: typo.position ?? mainStore.lyricsSettings?.position,
      showBackgroundBox: mainStore.lyricsSettings?.showBackgroundBox ?? false,
      visibleLineCount: exportMode === 'music-video'
        ? (mvStore.captionLineCount ?? 2)
        : (lyricsVideoStore.visibleLineCount as 1 | 2 | 5),
      // A translation entered in LRC Studio is a request for bilingual output,
      // including projects created before the toggle was automatically enabled.
      bilingualEnabled: canonicalLines.some(line => !!line.secondaryText?.trim()) ||
        (lyricsVideoStore.bilingualEnabled ?? mainStore.lyricsSettings?.bilingualEnabled ?? false),
      fadeInDuration: lyricsVideoStore.fadeInDuration ?? mainStore.lyricsSettings?.fadeInDuration ?? 0.4,
      fadeOutDuration: lyricsVideoStore.fadeOutDuration ?? mainStore.lyricsSettings?.fadeOutDuration ?? 0.4,
      fadeEasing: lyricsVideoStore.fadeEasing ?? mainStore.lyricsSettings?.fadeEasing ?? 'smooth'
    },
    background: {
      type: bg.type || 'color',
      value: bgValue,
      videoUrl: bgVideoUrl,
      fit: bg.fit,
      zoom: bg.zoom,
      heightScale: bg.heightScale,
      offsetX: bg.offsetX,
      offsetY: bg.offsetY,
      blurAlbumArt: mainStore.backgroundSettings.blurAlbumArt,
      blur: bg.blur ?? mainStore.backgroundSettings?.blur ?? 0,
      dim: bg.dim ?? mainStore.backgroundSettings?.dim ?? 0,
      brightness: bg.brightness ?? mainStore.backgroundSettings?.brightness,
      contrast: bg.contrast ?? mainStore.backgroundSettings?.contrast,
      saturation: bg.saturation ?? mainStore.backgroundSettings?.saturation,
      vignette: typeof bg.vignette === 'number' ? bg.vignette : (mainStore.backgroundSettings?.vignette ? 0.4 : 0)
    },
    artwork: {
      style: artwork.style || 'vinyl',
      animation: artwork.animation || 'rotate',
      sizeScale: artwork.sizeScale || 1.0,
      enabled: lyricsVideoStore.showArtwork ?? (lyricsVideoStore.selectedTemplateId !== 'cinematic-clean')
    },
    visualizer: {
      style: vis.style || 'bars',
      color: vis.color || '#00e676',
      colorMode: vis.colorMode === 'rainbow' ? 'rainbow' : 'fixed',
      sensitivity: vis.sensitivity ?? 0.95,
      smoothing: vis.smoothing ?? 0.65,
      segments: vis.segments ?? 8,
      hitResponse: vis.hitResponse ?? 0.15,
      glitchIntensity: vis.glitchIntensity ?? 0,
      shakeIntensity: vis.shakeIntensity ?? 0,
      showGrain: vis.showGrain ?? false,
      showScanlines: vis.showScanlines ?? false,
      scale: vis.scale ?? 1.0,
      thickness: vis.thickness ?? 1.0,
      expansion: vis.expansion ?? 1.0,
      adaptiveLevel: vis.adaptiveLevel !== false,
      enabled: lyricsVideoStore.showVisualizer ?? (vis.enabled !== false && lyricsVideoStore.selectedTemplateId !== 'cinematic-clean')
    },
    videoClips: canonicalClips,
    overlays,
    showMVVideo:exportMode!=='music-video'||mvStore.visTrackVisible!==false,
    overlayEffects: exportMode === 'music-video' ? useOverlayEffectsStore.getState().mv : useOverlayEffectsStore.getState().lyrics,
    effects: {
      showGrain: vis.showGrain,
      showScanlines: vis.showScanlines,
      glow: !!typo.glowColor,
      vignette: true
    },
    elementPositions: lyricsVideoStore.elementPositions,
    watermarkText: 'Made with Joelizer',
    safeArea: lyricsVideoStore.showSafeArea,
    templateId: lyricsVideoStore.selectedTemplateId,
    showArtwork: lyricsVideoStore.showArtwork ?? (lyricsVideoStore.selectedTemplateId !== 'cinematic-clean'),
    showVisualizer: lyricsVideoStore.showVisualizer ?? (vis.enabled !== false && lyricsVideoStore.selectedTemplateId !== 'cinematic-clean'),
    showVinylRing: lyricsVideoStore.showVinylRing !== false,
    showLyrics: exportMode==='music-video'?mvStore.lyrTrackVisible!==false:lyricsVideoStore.showLyrics??true,
    showMeta: lyricsVideoStore.showMeta ?? (lyricsVideoStore.selectedTemplateId !== 'cinematic-clean')
  };

  return projectJson;
}
