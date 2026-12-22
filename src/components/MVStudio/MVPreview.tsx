import {clipAudioGain} from '../../lib/mvAudioMix';
import { useOverlayEffectsStore } from '../../store/useOverlayEffectsStore';
import { drawOverlayEffects } from '../../lib/overlayEffects';
import { getEffectiveMVTransition } from '../../lib/mvTransitionSettings';
import { getVideoSyncDecision } from '../../lib/videoPlaybackSync';
import { clipSourceTime, getClipSpeed } from '../../lib/clipSpeed';
import { drawMVClip } from '../../lib/mvClipLook';
import { drawMVTransition } from '../../lib/mvTransitions';
import { drawMVOverlays, overlaysAt, type OverlayMedia } from '../../lib/mvOverlays';
import { resolveMVLyricsStyle } from '../../lib/mvLyricsStyle';
import { layoutMVCaption, drawMVCaption, MVCaptionLayout } from '../../lib/mvCaptionLayout';
import { getBrowserExportTime, sampleBrowserExportVideo } from '../../lib/browserExportClock';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../store/useStore';
import { useMVStore } from '../../store/useMVStore';
import { useLyricsVideoStore } from '../../store/useLyricsVideoStore';
import { LYRIC_VIDEO_TEMPLATES } from '../../lib/lyricsTemplates';
import { renderLyricsVideoFrame, renderLyricsOverlayFrame, syncLyricsBackgroundVideo, pauseInactiveLyricsBackgroundVideos } from '../../lib/lyricsEngine';
import { audioManager } from '../../lib/audio';
import { renderVisualizer } from '../../lib/renderers';
import { drawFramedMedia } from '../../lib/lyricsBackgrounds';
import { drawPositionedLyricsVisualizer } from '../../lib/positionedLyricsVisualizer';
import { getDefaultPositions } from '../../lib/lyricsLayout';
import { InteractiveStageOverlay } from '../LyricsStudio/InteractiveStageOverlay';
import { Play, Pause, Maximize2, Minimize2 } from 'lucide-react';
import { formatTime } from '../../lib/utils';
import { useCoarseTime, usePlaybackTimeEffect } from '../../hooks/usePlaybackTime';
import { OverlayStageHandle } from './OverlayStageHandle';

export function MVPreview({ mode }: { mode?: 'lyrics-video' | 'music-video' }) {
  const activeColor = useStore(s => s.visualizerSettings.color) || '#00e676';
  const currentTime = useCoarseTime();
  const timecodeRef = useRef<HTMLSpanElement>(null);
  usePlaybackTimeEffect(time => { if (timecodeRef.current) timecodeRef.current.textContent = formatTime(time); });
  const isPlaying = useStore(s => s.isPlaying);
  const setIsPlaying = useStore(s => s.setIsPlaying);
  const audioDuration = useStore(s => s.audioDuration);
  const aspectRatio = useStore(s => s.aspectRatio);

  const videoAssets = useMVStore(s => s.videoAssets);
  const updateTimelineClip = useMVStore(s => s.updateTimelineClip);
  const customBackground = useLyricsVideoStore(s => s.customBackground);
  const setCustomBackground = useLyricsVideoStore(s => s.setCustomBackground);
  const [adjustVideo, setAdjustVideo] = useState(false);
  const adjustmentGesture = useRef<{ x: number; y: number; startX: number; startY: number; zoom: number; height: number; operation: 'move' | 'resize' } | null>(null);
  const timelineClips = useMVStore(s => s.timelineClips);
  const storeVideoMode = useLyricsVideoStore(s => s.videoMode);
  const videoMode = mode || storeVideoMode;
  
  const activeClip = timelineClips.find(c => currentTime >= c.startTime && currentTime <= c.endTime);
  const isVinylScene = activeClip && (activeClip.type === 'vinyl-lyrics' || activeClip.assetId === 'vinyl-lyrics');
  const isVisualizerScene = activeClip && (activeClip.type === 'visualizer' || activeClip.assetId === 'visualizer');
  const activeAssetType = videoAssets.find(a => a.id === activeClip?.assetId)?.type;
  const editableClip = videoMode === 'music-video' && activeClip &&
    (activeClip.type === 'video' || (!activeClip.type && activeAssetType === 'video')) ? activeClip : undefined;
  const editableVideo = videoMode === 'lyrics-video' ? (customBackground.type === 'video' || customBackground.type === 'image') : !!editableClip;
  const frameSettings = videoMode === 'lyrics-video' ? customBackground : activeClip;
  const updateFrameSettings = (settings: { offsetX?: number; offsetY?: number; zoom?: number; heightScale?: number; fit?: 'contain' | 'cover' }) => {
    if (videoMode === 'lyrics-video') setCustomBackground(settings);
    else if (editableClip && !editableClip.locked) updateTimelineClip(editableClip.id, settings);
  };
  const startAdjustment = (e: React.PointerEvent, operation: 'move' | 'resize') => {
    e.preventDefault();
    e.stopPropagation();
    if (!editableVideo || (editableClip && editableClip.locked)) return;
    adjustmentGesture.current = {
      x: e.clientX, y: e.clientY,
      startX: frameSettings?.offsetX ?? 0,
      startY: frameSettings?.offsetY ?? 0,
      zoom: frameSettings?.zoom ?? 1,
      height: frameSettings?.heightScale ?? 1,
      operation
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const moveAdjustment = (e: React.PointerEvent) => {
    const gesture = adjustmentGesture.current;
    if (!gesture) return;
    const rect = canvasContainerRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    const dx = e.clientX - gesture.x;
    const dy = e.clientY - gesture.y;
    if (gesture.operation === 'move') {
      updateFrameSettings({
        // Both studios use 2-axis panning. Allow enough travel to reveal
        // portrait footage cropped into a wide landscape output (and vice versa).
        offsetX: Math.max(-3, Math.min(3, gesture.startX + 2 * dx / rect.width)),
        offsetY: Math.max(-3, Math.min(3, gesture.startY + 2 * dy / rect.height))
      });
    } else {
      updateFrameSettings({
        zoom: Math.max(0.25, Math.min(4, gesture.zoom * (1 + dx / rect.width * 2))),
        heightScale: Math.max(0.25, Math.min(3, gesture.height * (1 + dy / rect.height * 2)))
      });
    }
  };

  // Captions remain editable over ordinary MV video/image clips too. Only
  // their draggable text hitbox is exposed, not all the unrelated scene layers.
  const showOverlay = true;

  const mvFilterKeys = isVinylScene
    ? undefined
    : isVisualizerScene
      ? (['visualizer', 'lyrics'] as const)
      : (['lyrics'] as const);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isFallbackFullscreen, setIsFallbackFullscreen] = useState(false);
  const [stageDimensions, setStageDimensions] = useState({ width: 640, height: 360 });
  const [availableStage, setAvailableStage] = useState({ width: 0, height: 0 });
  const [stageHovered, setStageHovered] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Portaled dialogs are outside the preview's DOM tree. They suppress the
  // central play button even if a pointer previously hovered over the stage.
  useEffect(() => {
    const sync = () => {
      const open = !!document.querySelector('[data-mv-dialog]');
      setDialogOpen(open);
      if (open) setStageHovered(false);
    };
    window.addEventListener('mv-dialog-state', sync);
    sync();
    return () => window.removeEventListener('mv-dialog-state', sync);
  }, []);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      setAvailableStage({ width: node.clientWidth, height: node.clientHeight });
    });
    observer.observe(node);
    const measure = () => setAvailableStage({ width: node.clientWidth, height: node.clientHeight });
    window.addEventListener('orientationchange', measure);
    window.visualViewport?.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('orientationchange', measure);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, [isFallbackFullscreen]);

  // Sync canvas container dimensions for accurate interactive stage drag overlay
  useEffect(() => {
    if (!canvasContainerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect && entry.contentRect.width > 0) {
          setStageDimensions({
            width: entry.contentRect.width,
            height: entry.contentRect.height
          });
        }
      }
    });
    observer.observe(canvasContainerRef.current);
    return () => observer.disconnect();
  }, [aspectRatio]);

  // Native fullscreen can be disallowed in embedded browsers. Keep a
  // viewport-sized fallback so the preview button still works in that case.
  useEffect(() => {
    const handleFSChange = () => setIsFullscreen(document.fullscreenElement === stageRef.current || isFallbackFullscreen);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isFallbackFullscreen) {
        setIsFallbackFullscreen(false);
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFSChange);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('fullscreenchange', handleFSChange);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [isFallbackFullscreen]);

  const handleToggleFullscreen = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    if (isFallbackFullscreen) {
      setIsFallbackFullscreen(false);
      setIsFullscreen(false);
      return;
    }
    if (document.fullscreenElement === stage) {
      try { await document.exitFullscreen(); } catch (error) {
        console.warn('[MVPreview] Cannot exit native fullscreen:', error);
      }
      return;
    }
    try {
      if (stage.requestFullscreen) {
        await stage.requestFullscreen();
        setIsFullscreen(true);
      } else {
        setIsFallbackFullscreen(true);
        setIsFullscreen(true);
      }
    } catch (error) {
      console.warn('[MVPreview] Native fullscreen unavailable, using viewport fallback:', error);
      setIsFallbackFullscreen(true);
      setIsFullscreen(true);
    }
  };

  // One decoder per TIMELINE CLIP, not per URL: consecutive trims of the
  // same uploaded video must never seek the same underlying video element.
  const videoElementsRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const lastActiveVideoClipRef = useRef<string | null>(null);
  const pausedClipTimelineRef = useRef<Map<string, number>>(new Map());
  const lastVideoCachePruneRef = useRef(-Infinity);
  const imageElementsRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const overlayVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());

  const ensureClipVideo = (clipId: string, sourceUrl: string): HTMLVideoElement => {
    let element = videoElementsRef.current.get(clipId);
    if (!element || element.dataset.sourceUrl !== sourceUrl) {
      if (element) {
        element.pause();
        element.removeAttribute('src');
        element.load();
      }
      element = document.createElement('video');
      element.muted = true;
      element.playsInline = true;
      element.preload = 'auto';
      element.crossOrigin = 'anonymous';
      element.dataset.sourceUrl = sourceUrl;
      element.src = sourceUrl;
      element.onerror = () => {
        if (element && !element.src.includes('/api/proxy-media') &&
            !sourceUrl.startsWith('blob:')) {
          element.src = `/api/proxy-media?url=${encodeURIComponent(sourceUrl)}`;
        }
      };
      videoElementsRef.current.set(clipId, element);
    }
    return element;
  };

  // Preload metadata (but not playback) for current/nearby footage.
  // Deleted/replaced clips release decoders rather than leaking memory.
  useEffect(() => {
    const activeIds = new Set(timelineClips.filter(c => c.type === 'video').map(c => c.id));
    for (const [clipId, video] of videoElementsRef.current) {
      if (!activeIds.has(clipId)) {
        video.pause();
        video.removeAttribute('src');
        video.load();
        videoElementsRef.current.delete(clipId);
      }
    }
    videoAssets.forEach(asset => {
      if (!asset.url || asset.type !== 'image') return;
      if (!imageElementsRef.current.has(asset.url)) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = asset.url;
        imageElementsRef.current.set(asset.url, img);
      }
    });
  }, [videoAssets, timelineClips]);

  const aspectValues: Record<string, [number, number]> = {
    '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1],
    '4:5': [4, 5], '3:4': [3, 4], '4:3': [4, 3]
  };
  const [ratioWidth, ratioHeight] = aspectValues[aspectRatio] || aspectValues['16:9'];
  // Pixel-sized contain calculation avoids clipping and distorted aspect
  // ratios when the preview pane is shorter or narrower than the video.
  const stageScale = Math.max(0, Math.min(
    Math.max(0, availableStage.width - 12) / ratioWidth,
    Math.max(0, availableStage.height - 12) / ratioHeight
  ));
  const displayWidth = Math.floor(ratioWidth * stageScale);
  const displayHeight = Math.floor(ratioHeight * stageScale);

  // Continuous Canvas Renderer Loop (Serves both live preview and high-quality ExportModal recording)
  useEffect(() => {
    let animFrameId: number;
    let captionCache: { line: object; width: number; height: number; layout: MVCaptionLayout } | null = null;

    const render = () => {
      try {
        const canvas = canvasRef.current;
        if (!canvas) {
          animFrameId = requestAnimationFrame(render);
          return;
        }

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          animFrameId = requestAnimationFrame(render);
          return;
        }

        // Read real-time state safely from stores
        const storeState = useStore.getState();
        const mvState = useMVStore.getState();
        const lyricsVideoState = useLyricsVideoStore.getState();

        // Determine active video mode: prop takes priority over store
        const activeVideoMode = mode || lyricsVideoState.videoMode;

        // Use a monotonic export clock when audio is missing, ends early or stalls.
        const exportTime = getBrowserExportTime();
        const playing = storeState.isPlaying || exportTime !== null;
        const curTime = exportTime ?? (playing ? audioManager.getPreciseCurrentTime() /
          (storeState.activeTab === 'mv-studio' ? mvState.soundtrackSpeed : 1) : storeState.currentTime);
        const resOverride = storeState.exportResolutionOverride;

        // 1. Calculate Target Canvas Resolution
        let baseRes = 1080;
        if (resOverride === '720p') baseRes = 720;
        if (resOverride === '360p') baseRes = 360;

        let targetW = baseRes * (16 / 9);
        let targetH = baseRes;
        if (aspectRatio === '9:16') {
          targetW = baseRes * (9 / 16);
          targetH = baseRes;
        } else if (aspectRatio === '1:1') {
          targetW = baseRes;
          targetH = baseRes;
        } else if (aspectRatio === '4:5') {
          targetW = baseRes * (4 / 5);
          targetH = baseRes;
        } else if (aspectRatio === '3:4') {
          targetW = baseRes * (3 / 4);
          targetH = baseRes;
        } else if (aspectRatio === '4:3') {
          targetW = baseRes * (4 / 3);
          targetH = baseRes;
        }

        targetW = Math.round(targetW);
        targetH = Math.round(targetH);

        // Only resize canvas buffer if dimensions actually changed (prevents flicker & state resets)
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }

        const W = canvas.width;
        const H = canvas.height;

        // Clear Canvas Background for MUSIC VIDEO Mode
        ctx.fillStyle = '#050508';
        ctx.fillRect(0, 0, W, H);

        // 2. Find Active Timeline Clip at current time
        const clips = mvState.timelineClips;
        const assets = mvState.videoAssets;
        const activeClip = clips.find(c => curTime >= c.startTime && curTime < c.endTime);
        // Inactive HTML video sources must not keep decoding in the background.
        // Otherwise each transition consumes an additional decoder and the
        // canvas recording drops frames progressively as the edit gets longer.
        const activeAsset = activeClip ? assets.find(a => a.id === activeClip.assetId) : null;
        const activeVideoUrl = activeClip?.type === 'video' || activeAsset?.type === 'video'
          ? activeAsset?.url
          : null;
        const orderedVideoClips = [...clips].sort((a, b) => a.startTime - b.startTime);
        const activeIndex = activeClip ? orderedVideoClips.findIndex(c => c.id === activeClip.id) : -1;
        const nextClip = activeIndex >= 0 ? orderedVideoClips[activeIndex + 1] : undefined;
        const nextAsset = nextClip ? assets.find(a => a.id === nextClip.assetId) : undefined;
        const incomingTransition = nextClip ? getEffectiveMVTransition(
          nextClip, mvState.autoTransitions, mvState.defaultTransition, mvState.transitionDuration
        ) : null;
        const transitionLead = nextClip && incomingTransition?.type !== 'cut' &&
          Math.abs(activeClip!.endTime - nextClip.startTime) < 0.05
          ? Math.min(incomingTransition!.duration, (activeClip!.endTime - activeClip!.startTime) / 2,
            (nextClip.endTime - nextClip.startTime) / 2) : 0;
        const blendingIncoming = !!(nextClip && transitionLead > 0 &&
          curTime >= nextClip.startTime - transitionLead && curTime < nextClip.startTime);
        // Look ahead to the upcoming cut. Load/seek the next frame before it
        // becomes active; no overlap or duplicated playback is necessary.
        const prewarmNext = playing && !blendingIncoming && nextClip && nextAsset?.type === 'video' &&
          !!nextAsset.url && nextClip.startTime >= curTime &&
          nextClip.startTime - curTime <= 3;
        if (prewarmNext) {
          const nextVideo = ensureClipVideo(nextClip.id, nextAsset.url);
          if (!nextVideo.seeking && nextVideo.readyState >= 1) {
            const desired = nextClip.trimStart;
            if (Math.abs(nextVideo.currentTime - desired) > 0.075) {
              try { nextVideo.currentTime = desired; } catch (_) {}
            }
          }
        }
        // Keep only a small decoder working set; thousands of short Auto
        // Edit cuts must not leave thousands of video elements allocated.
        if (videoElementsRef.current.size > 6 &&
            (curTime < lastVideoCachePruneRef.current ||
             curTime - lastVideoCachePruneRef.current > 1)) {
          lastVideoCachePruneRef.current = curTime;
          for (const [clipId, video] of videoElementsRef.current) {
            if (clipId === activeClip?.id || clipId === nextClip?.id) continue;
            const entry = orderedVideoClips.find(c => c.id === clipId);
            if (entry && Math.abs(entry.startTime - curTime) <= 4) continue;
            video.pause();
            video.removeAttribute('src');
            video.load();
            videoElementsRef.current.delete(clipId);
          }
        }
        for (const [clipId, video] of videoElementsRef.current) {
          if (clipId !== activeClip?.id && !(blendingIncoming && clipId === nextClip?.id) && !video.paused) {
            video.pause();
            video.playbackRate = 1;
          }
        }
        if (!activeVideoUrl) lastActiveVideoClipRef.current = null;

        const isVinylScene = activeClip && (activeClip.type === 'vinyl-lyrics' || activeClip.assetId === 'vinyl-lyrics');
        const isVisualizerScene = activeClip && (activeClip.type === 'visualizer' || activeClip.assetId === 'visualizer');

        const showingLyricsScene = activeVideoMode === 'lyrics-video' ||
          (activeVideoMode === 'music-video' && !!isVinylScene);
        const activeBackground = lyricsVideoState.customBackground;
        const activeBackgroundUrl = showingLyricsScene && activeBackground.type === 'video'
          ? (activeBackground.videoUrl || activeBackground.value)
          : undefined;
        pauseInactiveLyricsBackgroundVideos(activeBackgroundUrl);

        if (activeVideoMode === 'lyrics-video' || (activeVideoMode === 'music-video' && isVinylScene)) {
          // Only the live preview owns playback/pausing of this background.
          // Export uses its own decoded video element and timeline clock.
          const bg = lyricsVideoState.customBackground;
          syncLyricsBackgroundVideo(
            bg.type === 'video' ? (bg.videoUrl || bg.value) : undefined,
            curTime, playing
          );
          // Render Vinyl Lyrics Scene
          const currentTrack = storeState.tracks[storeState.currentTrackIndex];
          const templateId = lyricsVideoState.selectedTemplateId || 'vinyl';
          const tmpl = LYRIC_VIDEO_TEMPLATES[templateId] || LYRIC_VIDEO_TEMPLATES['vinyl'];

          // Fetch real-time audio frequency data to power the visualizer combined with the lyrics video
          const freqData = audioManager.getFrequencyData();
          const timeData = audioManager.getTimeDomainData();

          renderLyricsVideoFrame(
            ctx,
            W,
            H,
            curTime,
            storeState.lyricsSettings?.lines || [],
            {
              title: currentTrack?.name || 'Untitled Track',
              artist: currentTrack?.artist || 'Joelizer Studio',
              albumArtUrl: currentTrack?.albumArt || storeState.albumArt
            },
            {
              template: tmpl,
              aspectRatio: storeState.aspectRatio,
              animationStyle: lyricsVideoState.animationStyle,
              kineticPalette: lyricsVideoState.kineticPalette,
              kineticColor: lyricsVideoState.kineticColor,
              kineticGlow: lyricsVideoState.kineticGlow,
              kineticIntensity: lyricsVideoState.kineticIntensity,
              visibleLineCount: activeVideoMode === 'music-video' ? (mvState.captionLineCount ?? 2) : lyricsVideoState.visibleLineCount,
              customBackground: lyricsVideoState.customBackground,
              typographyOverride: lyricsVideoState.typographyOverride,
              artworkOverride: lyricsVideoState.artworkOverride,
              animationOverride: lyricsVideoState.animationOverride,
              elementPositions: lyricsVideoState.elementPositions,
              preferElementPosition: true,
              watermarkText: 'Made with Joelizer',
              showSafeArea: lyricsVideoState.showSafeArea,
              showArtwork: lyricsVideoState.showArtwork !== false,
              // The positioned visualizer is composited explicitly below.
              showVisualizer: false,
              showArtworkVisualizer: lyricsVideoState.showVinylRing !== false,
              showLyrics: activeVideoMode==='music-video'?mvState.lyrTrackVisible!==false:lyricsVideoState.showLyrics!==false,
              showMeta: lyricsVideoState.showMeta !== false,
              visualizerSettingsOverride: storeState.visualizerSettings,
              showBackgroundVisualizer: activeVideoMode === 'music-video' && !!isVisualizerScene
            },
            freqData,
            timeData
          );

          if (lyricsVideoState.showVisualizer !== false) {
            const visualizerPos = lyricsVideoState.elementPositions?.visualizer ??
              getDefaultPositions(storeState.aspectRatio, tmpl.id).visualizer;
            drawPositionedLyricsVisualizer(
              ctx, W, H, visualizerPos,
              { ...storeState.visualizerSettings, enabled: true },
              freqData, timeData, curTime
            );
          }

          animFrameId = requestAnimationFrame(render);
          return;
        }

        if (isVisualizerScene) {
          // Render Audio-Reactive Visualizer Scene
          const freqData = audioManager.getFrequencyData();
          const timeData = audioManager.getTimeDomainData();

          renderVisualizer(
            ctx,
            freqData,
            timeData,
            storeState.visualizerSettings,
            W,
            H,
            curTime
          );
        } else if (activeClip) {
          const asset = assets.find(a => a.id === activeClip.assetId);
          if (asset && asset.url) {
            // A scene transition replaces the clip's own in/out animation on that side.
            const before = activeIndex > 0 ? orderedVideoClips[activeIndex - 1] : undefined;
            const entersByTransition = !!before && Math.abs(before.endTime - activeClip.startTime) < 0.05 &&
              getEffectiveMVTransition(activeClip, mvState.autoTransitions, mvState.defaultTransition,
                mvState.transitionDuration).type !== 'cut';
            const shownClip = { ...activeClip, animIn: entersByTransition ? 'none' as const : activeClip.animIn,
              animOut: transitionLead > 0 ? 'none' as const : activeClip.animOut };

            if (asset.type === 'video') {
              const videoEl = ensureClipVideo(activeClip.id, asset.url);
              const gain=activeVideoMode==='music-video'?clipAudioGain(activeClip):0;
              videoEl.muted=gain===0;videoEl.volume=gain;videoEl.preservesPitch=false;

              const previousClip = activeIndex > 0 ? orderedVideoClips[activeIndex - 1] : undefined;
              const activeTransition = getEffectiveMVTransition(activeClip,
                mvState.autoTransitions, mvState.defaultTransition, mvState.transitionDuration);
              const activeLead = previousClip && activeTransition.type !== 'cut' &&
                Math.abs(previousClip.endTime - activeClip.startTime) < 0.05
                ? Math.min(activeTransition.duration, (previousClip.endTime - previousClip.startTime) / 2,
                  (activeClip.endTime - activeClip.startTime) / 2) : 0;
              // The incoming source started during the outgoing clip's final
              // frames; keep advancing it instead of rewinding at the cut.
              const playbackSpeed = getClipSpeed(activeClip);
              const targetVideoTime = clipSourceTime(activeClip, curTime, activeLead);
              const clipChanged = lastActiveVideoClipRef.current !== activeClip.id;
              // A pending seek can overlap a cut. Keep clipChanged pending
              // until the decoder accepts its new trim offset.
              // A newly activated or retimed clip is not synchronized until
              // the decoder reaches its requested source timestamp.
              if (!videoEl.seeking && Math.abs(videoEl.currentTime - targetVideoTime) < 0.12) {
                lastActiveVideoClipRef.current = activeClip.id;
              }
              const sync = getVideoSyncDecision({
                targetTime: targetVideoTime,
                actualTime: videoEl.currentTime,
                clipChanged,
                playing,
                seeking: videoEl.seeking,
                baseRate: playbackSpeed
              });
              // Avoid repeatedly seeking for ~200ms audio/video clock jitter.
              // Seek on timeline cuts and large desync only; small drift is
              // absorbed by slightly altering source playback speed.
              // When paused, seek only when the timeline is explicitly
              // scrubbed or a new clip is selected. Holding a still frame
              // must not issue repeated video seeks and produce jitter.
              const lastPausedPosition = pausedClipTimelineRef.current.get(activeClip.id);
              const pausedScrubbed = !playing &&
                (lastPausedPosition === undefined || Math.abs(lastPausedPosition - curTime) > 0.04);
              if (!playing) pausedClipTimelineRef.current.set(activeClip.id, curTime);
              if (sync.seekTo !== null && !videoEl.seeking &&
                  (playing || clipChanged || pausedScrubbed)) {
                try { videoEl.currentTime = sync.seekTo; } catch (_) {}
              }
              if (Math.abs(videoEl.playbackRate - sync.playbackRate) > 0.005) {
                videoEl.playbackRate = sync.playbackRate;
              }
              if (playing && videoEl.paused) {
                videoEl.play().catch(() => {});
              } else if (!playing && !videoEl.paused) {
                videoEl.pause();
              }

              let drewFrame = false;

              // Draw video if current frame is ready
              if (videoEl.readyState >= 2 && !videoEl.seeking &&
                  Math.abs(videoEl.currentTime - targetVideoTime) < Math.max(0.3, 0.14 * playbackSpeed)) {
                const vW = videoEl.videoWidth || 1920;
                const vH = videoEl.videoHeight || 1080;
                try {
                  drawMVClip(ctx, W, H, shownClip, videoEl, vW, vH, curTime);
                  drewFrame = true;
                  sampleBrowserExportVideo(activeClip.id, videoEl.currentTime);
                } catch (e) {
                  drewFrame = false;
                }
              }

              // Fallback: if video frame isn't ready or drawImage threw, draw thumbnail image instead of pitch black
              if (!drewFrame && asset.thumbnail) {
                let thumbImg = imageElementsRef.current.get(asset.thumbnail);
                if (!thumbImg) {
                  thumbImg = new Image();
                  thumbImg.crossOrigin = 'anonymous';
                  thumbImg.src = asset.thumbnail;
                  imageElementsRef.current.set(asset.thumbnail, thumbImg);
                }
                if (thumbImg.complete && thumbImg.naturalWidth > 0) {
                  drawMVClip(ctx, W, H, shownClip, thumbImg, thumbImg.naturalWidth, thumbImg.naturalHeight, curTime);
                } else {
                  ctx.fillStyle = '#0d0e15';
                  ctx.fillRect(0, 0, W, H);
                }
              }
            } else if (asset.type === 'image') {
              let imgEl = imageElementsRef.current.get(asset.url);
              if (!imgEl) {
                imgEl = new Image();
                imgEl.crossOrigin = 'anonymous';
                imgEl.src = asset.url || asset.thumbnail || '';
                imageElementsRef.current.set(asset.url, imgEl);
              }

              if (imgEl.complete && imgEl.naturalWidth > 0) {
                // Exactly the same drawing path as video clips and browser MP4.
                try {
                  drawMVClip(ctx, W, H, shownClip, imgEl, imgEl.naturalWidth, imgEl.naturalHeight, curTime);
                } catch (error) {
                  console.warn('[MVPreview] Unable to draw selected image frame:', error);
                }
              }
            }
          }
        } else {
          // Fallback placeholder stage if gap in timeline
          const grad = ctx.createRadialGradient(W / 2, H / 2, 50, W / 2, H / 2, W / 1.2);
          grad.addColorStop(0, '#131622');
          grad.addColorStop(1, '#050508');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, W, H);

          ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
          ctx.font = `bold ${Math.round(H * 0.035)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText('Nothing on the video track here', W / 2, H / 2);
        }

        // Start the incoming clip during the outgoing clip's *moving* final
        // frames. A cached outgoing still caused the visible pause at each cut.
        if (activeVideoMode === 'music-video' && blendingIncoming && nextClip && nextAsset) {
          const progress = Math.max(0, Math.min(1,
            (curTime - (nextClip.startTime - transitionLead)) / transitionLead));
          const eased = progress * progress * (3 - 2 * progress);
          let incoming: HTMLVideoElement | HTMLImageElement | null = null;
          if (nextAsset.type === 'video' && nextAsset.url) {
            const video = ensureClipVideo(nextClip.id, nextAsset.url);
            video.muted=true;
            const nextSpeed = getClipSpeed(nextClip);
            const desired = clipSourceTime(nextClip, nextClip.startTime, progress * transitionLead);
            if (Math.abs(video.playbackRate - nextSpeed) > 0.005) video.playbackRate = nextSpeed;
            if (!video.seeking && Math.abs(video.currentTime - desired) > 0.18) {
              try { video.currentTime = desired; } catch (_) {}
            }
            if (playing && video.paused) video.play().catch(() => {});
            if (!playing && !video.paused) video.pause();
            if (video.readyState >= 2) incoming = video;
          } else if (nextAsset.type === 'image' && nextAsset.url) {
            let img = imageElementsRef.current.get(nextAsset.url);
            if (!img) {
              img = new Image(); img.crossOrigin = 'anonymous'; img.src = nextAsset.url;
              imageElementsRef.current.set(nextAsset.url, img);
            }
            if (img.complete && img.naturalWidth > 0) incoming = img;
          }
          if (incoming) {
            const picture = incoming;
            drawMVTransition(ctx, W, H, incomingTransition?.type || 'crossfade', progress, curTime, () =>
              drawMVClip(ctx, W, H, { ...nextClip, animIn: 'none' }, picture,
                picture instanceof HTMLVideoElement ? picture.videoWidth : picture.naturalWidth,
                picture instanceof HTMLVideoElement ? picture.videoHeight : picture.naturalHeight, nextClip.startTime));
          }
        }

        // Overlay track: titles, pictures and picture-in-picture video.
        if (activeVideoMode === 'music-video' && mvState.overlayItems?.length) {
          const active = overlaysAt(mvState.overlayItems, curTime);
          const activeIds = new Set(active.filter(item => item.kind === 'video').map(item => item.id));
          for (const [key, video] of overlayVideosRef.current) {
            if (!activeIds.has(key)) {
              if (!video.paused) video.pause();
              const item = mvState.overlayItems.find(candidate => candidate.id === key);
              if (!item || Math.abs(item.startTime - curTime) > 6) {
                video.removeAttribute('src'); video.load(); overlayVideosRef.current.delete(key);
              }
            }
          }
          drawMVOverlays(ctx, W, H, active, curTime, (item): OverlayMedia | null => {
            const asset = assets.find(a => a.id === item.assetId);
            if (!asset?.url) return null;
            if (item.kind === 'image') {
              let img = imageElementsRef.current.get(asset.url);
              if (!img) {
                img = new Image(); img.crossOrigin = 'anonymous'; img.src = asset.url;
                imageElementsRef.current.set(asset.url, img);
              }
              return img.complete && img.naturalWidth > 0
                ? { source: img, width: img.naturalWidth, height: img.naturalHeight } : null;
            }
            let video = overlayVideosRef.current.get(item.id);
            if (!video || video.dataset.sourceUrl !== asset.url) {
              video = document.createElement('video');
              video.muted = true; video.playsInline = true; video.preload = 'auto';
              video.crossOrigin = 'anonymous'; video.dataset.sourceUrl = asset.url; video.src = asset.url;
              overlayVideosRef.current.set(item.id, video);
            }
            const desired = (item.trimStart ?? 0) + (curTime - item.startTime);
            if (!video.seeking && Math.abs(video.currentTime - desired) > (playing ? 0.3 : 0.04)) {
              try { video.currentTime = desired; } catch (_) {}
            }
            if (playing && video.paused) video.play().catch(() => {});
            if (!playing && !video.paused) video.pause();
            return video.readyState >= 2 && video.videoWidth > 0
              ? { source: video, width: video.videoWidth, height: video.videoHeight } : null;
          });
        } else if (overlayVideosRef.current.size) {
          for (const video of overlayVideosRef.current.values()) if (!video.paused) video.pause();
        }

        // The visual track and source audio are independent. Keep decoder
        // playback alive, then hide only the visual pixels before captions.
        if(activeVideoMode==='music-video'&&mvState.visTrackVisible===false){ctx.fillStyle='#050508';ctx.fillRect(0,0,W,H);}
        if (activeVideoMode==='music-video' && mvState.lyrTrackVisible!==false &&
            (!isVinylScene||mvState.visTrackVisible===false) && storeState.lyricsSettings?.lines?.length) {
          const templateId = lyricsVideoState.selectedTemplateId || 'vinyl';
          const tmpl = LYRIC_VIDEO_TEMPLATES[templateId] || LYRIC_VIDEO_TEMPLATES['vinyl'];
          const lyricPosSetting = storeState.lyricsSettings?.position || lyricsVideoState.typographyOverride?.position || 'bottom';
          const effectiveShowBox = storeState.lyricsSettings?.showBackgroundBox ?? lyricsVideoState.typographyOverride?.showContainerPill ?? true;

          // Composite lyrics only: never re-render the background or watermark
          // over an imported MV clip. The full lyrics scene renderer is used
          // separately above for dedicated vinyl-lyrics timeline scenes.
          renderLyricsOverlayFrame(ctx, W, H, curTime, storeState.lyricsSettings.lines, {
            template: tmpl,
            aspectRatio: storeState.aspectRatio,
            animationStyle: resolveMVLyricsStyle(storeState.lyricsSettings?.animationStyle, lyricsVideoState.animationStyle),
            kineticPalette: lyricsVideoState.kineticPalette,
            kineticColor: lyricsVideoState.kineticColor,
            kineticGlow: lyricsVideoState.kineticGlow,
            kineticIntensity: lyricsVideoState.kineticIntensity,
            visibleLineCount: mvState.captionLineCount ?? 2,
            showLyrics: true,
            bilingualEnabled: storeState.lyricsSettings.lines.some(line => !!line.secondaryText?.trim()) ||
              (storeState.lyricsSettings?.bilingualEnabled ?? lyricsVideoState.bilingualEnabled),
            fadeInDuration: storeState.lyricsSettings?.fadeInDuration ?? lyricsVideoState.fadeInDuration,
            fadeOutDuration: storeState.lyricsSettings?.fadeOutDuration ?? lyricsVideoState.fadeOutDuration,
            fadeEasing: storeState.lyricsSettings?.fadeEasing ?? lyricsVideoState.fadeEasing,
            typographyOverride: {
              ...lyricsVideoState.typographyOverride,
              showContainerPill: effectiveShowBox,
              position: lyricPosSetting
            },
            animationOverride: lyricsVideoState.animationOverride,
            elementPositions: lyricsVideoState.elementPositions,
            preferElementPosition: true,
            showSafeArea: false
          });
        }
        // The same rendered canvas is used for playback and browser export.
        // Apply timed effects after captions, not just to an HTML preview layer.
        const overlays = useOverlayEffectsStore.getState();
        drawOverlayEffects(ctx, W, H,
          activeVideoMode === 'music-video' ? overlays.mv : overlays.lyrics, curTime);
      } catch (err) {
        console.error("Renderer Loop Exception:", err);
      }

      animFrameId = requestAnimationFrame(render);
    };

    animFrameId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animFrameId);
      for (const video of videoElementsRef.current.values()) {
        video.pause();
        video.playbackRate = 1;
      }
      lastActiveVideoClipRef.current = null;
    };
  }, [aspectRatio]);

  // Portaled fullscreen fallback escapes the mobile studio's clipped layout
  // and follows the actual viewport when a device rotates to landscape.
  const stage = (
      <div
        ref={stageRef}
        className={`flex-1 min-h-0 w-full flex items-center justify-center relative overflow-hidden p-1 bg-[#0a0c0f] ${isFallbackFullscreen ? 'fixed inset-0 z-[9999] !w-screen !h-[100dvh] max-w-none max-h-none' : ''} fullscreen:!w-screen fullscreen:!h-[100dvh]`}
      >
        <div
          ref={canvasContainerRef}
          onPointerEnter={() => setStageHovered(true)}
          onPointerLeave={() => setStageHovered(false)}
          className="bg-black rounded-lg border border-[#232933] overflow-hidden relative shadow-[0_10px_36px_rgba(0,0,0,0.55)] flex items-center justify-center group/mvpreview"
          style={availableStage.width > 0 && availableStage.height > 0
            ? { width: displayWidth, height: displayHeight, flexShrink: 0 }
            : { aspectRatio: `${ratioWidth}/${ratioHeight}`, height: '100%', maxWidth: '100%' }}
        >
          {/* Main Canvas Element - Used by ExportModal via id="visualizer-canvas" */}
          <canvas
            id="visualizer-canvas"
            data-joelizer-stage="mv"
            ref={canvasRef}
            className="w-full h-full object-contain block"
          />

          {/* Interactive Drag & Drop Overlay inside exact canvas boundaries */}
          {showOverlay && !adjustVideo && (
            <InteractiveStageOverlay
              stageWidth={stageDimensions.width}
              stageHeight={stageDimensions.height}
              filterKeys={videoMode === 'music-video' && mvFilterKeys ? [...mvFilterKeys] : undefined}
              mode={videoMode}
            />
          )}

          {editableVideo && videoMode === 'lyrics-video' && (
            <div className="absolute top-12 left-2 z-40 flex flex-col items-start gap-1 pointer-events-auto">
              <button type="button" onClick={() => setAdjustVideo(v => !v)}
                className={`rounded border px-2 py-1.5 text-[10px] font-semibold shadow-lg ${adjustVideo ? 'border-accent bg-accent text-black' : 'border-white/30 bg-black/70 text-white'}`}
                title="Select the video to drag, resize, or reframe">
                {adjustVideo ? 'Done adjusting' : 'Adjust video'}
              </button>
              {adjustVideo && (
                <div className="flex gap-1 rounded bg-black/75 p-1">
                  <button type="button" className="text-white text-[10px] px-1.5" onClick={() => updateFrameSettings({ fit: frameSettings?.fit === 'contain' ? 'cover' : 'contain' })}>
                    {frameSettings?.fit === 'contain' ? 'Fit whole' : 'Fill / Crop'}
                  </button>
                  <button type="button" className="text-white text-[10px] px-1.5" onClick={() => updateFrameSettings({ zoom: 1, heightScale: 1, offsetX: 0, offsetY: 0 })}>
                    Reset
                  </button>
                </div>
              )}
            </div>
          )}
          {/* MV clips: drag the footage directly without any obstructing controls.
              Lyrics Video retains its explicit adjustment mode and resize handle. */}
          {editableVideo && (videoMode === 'music-video' || adjustVideo) && (
            <div
              className={`absolute inset-x-0 bottom-0 top-11 z-30 touch-none select-none ${adjustmentGesture.current ? 'cursor-grabbing' : 'cursor-grab'} ${videoMode === 'lyrics-video' ? 'border-2 border-accent/70' : ''}`}
              aria-label={videoMode === 'music-video' ? 'Drag video up or down to reposition crop' : 'Drag to reposition video'}
              title={videoMode === 'music-video' ? 'Drag up or down to reposition video' : undefined}
              onPointerDown={e => startAdjustment(e, 'move')}
              onPointerMove={moveAdjustment}
              onPointerUp={() => { adjustmentGesture.current = null; }}
              onPointerCancel={() => { adjustmentGesture.current = null; }}
            >
              {videoMode === 'lyrics-video' && (
                <div
                  onPointerDown={e => startAdjustment(e, 'resize')}
                  onPointerMove={moveAdjustment}
                  onPointerUp={e => { e.stopPropagation(); adjustmentGesture.current = null; }}
                  onPointerCancel={() => { adjustmentGesture.current = null; }}
                  className="absolute bottom-0 right-0 h-7 w-7 rounded-tl border border-accent bg-black/80 text-accent flex items-center justify-center cursor-nwse-resize touch-none"
                  title="Drag corner horizontally to zoom, vertically to adjust height">↘</div>
              )}
            </div>
          )}

          {videoMode === 'music-video' && <OverlayStageHandle stageWidth={stageDimensions.width} stageHeight={stageDimensions.height} />}

          {/* Transport appears only on the video surface, never under a dialog. */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsPlaying(!isPlaying);
              }}
              className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-[#0e1115]/85 border border-white/20 flex items-center justify-center text-white backdrop-blur-md transition-opacity duration-150 shadow-xl focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent ${
                stageHovered && !dialogOpen && !editableVideo
                  ? 'opacity-100 pointer-events-auto hover:scale-105 cursor-pointer'
                  : 'opacity-0 pointer-events-none'
              }`}
              disabled={dialogOpen}
              title={isPlaying ? 'Pause playback' : 'Play video'}
              aria-label={isPlaying ? 'Pause video' : 'Play video'}
            >
              {isPlaying ? <Pause size={21} /> : <Play size={21} className="ml-0.5 fill-white/20" />}
            </button>
          </div>

          {/* Timecode Overlay */}
          <div className="absolute top-2 left-2 flex items-center gap-1.5 z-20 pointer-events-none">
            <div className="bg-[#0e1115]/90 backdrop-blur-md px-2 py-0.5 rounded text-[#f0f3f6] font-mono text-[10px] font-semibold shadow-md border border-[#232933]">
              <span className="text-accent mr-1 font-bold">TC</span>
              <span ref={timecodeRef}>{formatTime(currentTime)}</span> / {formatTime(audioDuration || 0)}
            </div>
          </div>

          {/* Fullscreen Toggle Button */}
          <button
            type="button"
            onClick={(event) => { event.stopPropagation(); void handleToggleFullscreen(); }}
            onPointerDown={(event) => event.stopPropagation()}
            className={`absolute top-2 right-2 z-[60] bg-[#0e1115]/85 hover:bg-[#161b22] text-[#c9d1d9] hover:text-white p-2 rounded-lg border border-[#303846] cursor-pointer transition-all focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent ${!dialogOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen Preview"}
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>
  );

  return (
    <div className="flex flex-col items-center justify-center w-full h-full min-h-0 p-1.5 sm:p-2 overflow-hidden gap-1.5 sm:gap-2 bg-[#0a0c0f]">
      {isFallbackFullscreen ? createPortal(stage, document.body) : stage}
    </div>
  );
}
