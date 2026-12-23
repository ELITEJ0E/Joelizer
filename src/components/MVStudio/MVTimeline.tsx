import { FloatingContextBar } from './Timeline/FloatingContextBar';
import * as Dialog from '@radix-ui/react-dialog';
import { TimelinePopover, timelinePopupAnchor, type TimelinePopupAnchor } from '../ui/timeline-popover';
import { clipAudioGain } from '../../lib/mvAudioMix';
import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { useStore, LyricLine } from '../../store/useStore';
import { audioManager } from '../../lib/audio';
import { useMVStore, TimelineClip, TimelineText } from '../../store/useMVStore';
import { 
  Lock, Unlock, Scissors, Trash2, Film, Image as ImageIcon, Music, Type, 
  Play, Pause, Undo2, Redo2, Eye, EyeOff, Volume2, VolumeX, Magnet, 
  Plus, ZoomIn, ZoomOut, Maximize2, MoreVertical, Layers, ChevronRight, ChevronDown, Copy, Edit3, Sparkles
} from 'lucide-react';
import { formatTime } from '../../lib/utils';
import { useGlobalHistory } from '../../lib/globalHistory';
import { usePopstateModal } from '../../hooks/usePopstateModal';
import { collectSnapTargets, calculateSnap, SnapTarget } from '../../lib/timelineSnapping';
import { 
  syncAllLyrics, updateLyricLineTiming, splitLyricLine, mergeLyricWithNext, 
  duplicateLyricLine, deleteLyricLine, addLyricLineAtTime, updateLyricLineText,
  updateWordTiming, updateWordText, deleteWord, insertWord, ensureLineWords
} from '../../lib/timelineLyricsSync';
import { ClipContextBar } from './Timeline/ClipContextBar';
import { LyricContextBar } from './Timeline/LyricContextBar';
import { WordContextBar } from './Timeline/WordContextBar';
import { TrackHeaderMenu } from './Timeline/TrackHeaderMenu';
import { ClipSpeedPopover } from './Timeline/ClipSpeedPopover';
import { getClipSpeed } from '../../lib/clipSpeed';
import { getMarqueeMVClipIds, moveMVClipGroup } from '../../lib/mvGroupMove';
import { useCoarseTime, usePlaybackTimeEffect, playbackNow } from '../../hooks/usePlaybackTime';
import { OverlayLane } from './Timeline/OverlayLane';
import { WaveformCanvas } from './Timeline/WaveformCanvas';
import { defaultTextOverlay } from '../../lib/mvOverlays';

interface DragSession {
  target: 'clip-body' | 'clip-left' | 'clip-right' | 'lyric-body' | 'lyric-left' | 'lyric-right' | 'word-body' | 'word-left' | 'word-right';
  id: string; // clipId or lyricId
  subId?: string; // word index or sub-id
  startX: number;
  origStart: number;
  origEnd: number;
  origTrimStart?: number;
  pointerId: number;
  groupIds?: string[];
  originalClips?: TimelineClip[];
}

export function MVTimeline() {
  const activeColor = useStore(s => s.visualizerSettings.color) || '#00e676';
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollWrapperRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  // Audio / Player State
  // Coarse while playing (the playhead itself moves through a ref), exact while paused.
  const currentTime = useCoarseTime();
  const rawAudioDuration = useStore(s => s.audioDuration) || 120;
  const soundtrackSpeed = useMVStore(s => s.soundtrackSpeed);
  const setSoundtrackSpeed = useMVStore(s => s.setSoundtrackSpeed);
  const duration = Math.max(rawAudioDuration, rawAudioDuration / soundtrackSpeed);
  const setCurrentTime = useStore(s => s.setCurrentTime);
  const isPlaying = useStore(s => s.isPlaying);
  const setIsPlaying = useStore(s => s.setIsPlaying);
  const waveformPeaks = useStore(s => s.waveformPeaks);
  const lyricsLines = useStore(s => s.lyricsSettings?.lines) || [];
  
  // MV Store State
  const timelineClips = useMVStore(s => s.timelineClips);
  const setTimelineClips = useMVStore(s => s.setTimelineClips);
  const [confirmClearClips, setConfirmClearClips] = useState(false);
  const { handleClose: closeClearClips } = usePopstateModal(confirmClearClips, () => setConfirmClearClips(false));
  const videoAssets = useMVStore(s => s.videoAssets);
  const wordTimings = useMVStore(s => s.wordTimings);
  const songAnalysis = useMVStore(s => s.songAnalysis);
  const effectiveSongAnalysis = useMemo(() => songAnalysis ? {
    ...songAnalysis,
    bpm: songAnalysis.bpm * soundtrackSpeed,
    sections: songAnalysis.sections.map(section => ({
      ...section,
      startTime: section.startTime / soundtrackSpeed,
      endTime: section.endTime / soundtrackSpeed
    }))
  } : null, [songAnalysis, soundtrackSpeed]);
  const selectedClipId = useMVStore(s => s.selectedClipId);
  const setSelectedClipId = useMVStore(s => s.setSelectedClipId);
  const toggleLockClip = useMVStore(s => s.toggleLockClip);
  const setClipAutoManaged = useMVStore(s => s.setClipAutoManaged);
  const removeTimelineClip = useMVStore(s => s.removeTimelineClip);
  const splitTimelineClip = useMVStore(s => s.splitTimelineClip);
  const duplicateTimelineClip = useMVStore(s => s.duplicateTimelineClip);
  const copiedTimelineClip = useMVStore(s => s.copiedTimelineClip);
  const copyTimelineClip = useMVStore(s => s.copyTimelineClip);
  const pasteTimelineClip = useMVStore(s => s.pasteTimelineClip);
  const addTimelineClip = useMVStore(s => s.addTimelineClip);
  const updateTimelineClip = useMVStore(s => s.updateTimelineClip);
  const setClipSpeed = useMVStore(s => s.setClipSpeed);
  const commitTimeline = useMVStore(s => s.commitTimeline);

  // Global History hook
  const { canUndo, canRedo, undo, redo, recordSnapshot } = useGlobalHistory();

  // Timeline UI States
  const [zoom, setZoom] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640 ? 7 : 1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const scrubbingRef = useRef(false);
  const scrubPointerXRef = useRef(0);
  const scrubFrameRef = useRef<number | null>(null);
  const [snappingEnabled, setSnappingEnabled] = useState(true);
  const [activeSnapGuide, setActiveSnapGuide] = useState<{ time: number; label: string } | null>(null);

  // Selection states
  const [selectedLyricId, setSelectedLyricId] = useState<string | null>(null);
  const [selectedWordKey, setSelectedWordKey] = useState<{ lineId: string; wordIndex: number } | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const marqueeRef = useRef<{ start: number; pointerId: number; initial: string[] } | null>(null);
  const [marqueeRange, setMarqueeRange] = useState<{ start: number; end: number } | null>(null);
  const groupDeltaRef = useRef(0);
  useEffect(() => {
    setSelectedClipIds(ids => {
      const next = ids.filter(id => timelineClips.some(clip => clip.id === id));
      return next.length === ids.length ? ids : next;
    });
  }, [timelineClips]);

  // Track Visibility & Mute States
  const visTrackVisible=useMVStore(s=>s.visTrackVisible);
  const setVisTrackVisible=useMVStore(s=>s.setVisTrackVisible);
  const [visTrackLocked, setVisTrackLocked] = useState(false);
  const lyrTrackVisible=useMVStore(s=>s.lyrTrackVisible);
  const setLyrTrackVisible=useMVStore(s=>s.setLyrTrackVisible);
  const [lyrTrackLocked, setLyrTrackLocked] = useState(false);
  const [wordsExpanded, setWordsExpanded] = useState(false);
  const audioMuted = useMVStore(s => s.soundtrackMuted);
  const audioVolume = useMVStore(s => s.soundtrackVolume);
  const setAudioMuted = useMVStore(s => s.setSoundtrackMuted);
  const setAudioVolume = useMVStore(s => s.setSoundtrackVolume);
  const showWaveform = useMVStore(s => s.showSoundtrackWaveform);
  const setShowWaveform = useMVStore(s => s.setShowSoundtrackWaveform);
  const videoClipsWithAudio = timelineClips.filter(c => c.type === 'video' || (!c.type && videoAssets.some(a => a.id === c.assetId && a.type === 'video')));
  const anyClipAudioEnabled = videoClipsWithAudio.some(c => !c.locked && c.audioMuted === false);
  const [volumeAnchor, setVolumeAnchor] = useState<TimelinePopupAnchor | null>(null);
  const [activeTrackMenu, setActiveTrackMenu] = useState<{track:'vis'|'lyr'|'aud';anchor:TimelinePopupAnchor}|null>(null);

  // Drag Session Ref & State (Pointer capture)
  const dragSessionRef = useRef<DragSession | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [speedMenu, setSpeedMenu] = useState<{ id: string; anchor:TimelinePopupAnchor } | null>(null);
  const [soundtrackSpeedMenu, setSoundtrackSpeedMenu] = useState<TimelinePopupAnchor | null>(null);
  const closeTimelinePopups = () => {setActiveTrackMenu(null);setVolumeAnchor(null);setSpeedMenu(null);setSoundtrackSpeedMenu(null);};
  const openTrackMenu = (track:'vis'|'lyr'|'aud',element:HTMLElement) => {
    const wasOpen=activeTrackMenu?.track===track;
    closeTimelinePopups();
    if(!wasOpen)setActiveTrackMenu({track,anchor:timelinePopupAnchor(element)});
  };

  // Synchronize lyrics from store if empty
  useEffect(() => {
    if (lyricsLines.length > 0 && wordTimings.length === 0) {
      syncAllLyrics(lyricsLines);
    }
  }, [lyricsLines, wordTimings.length]);

  // Combined Lyrics Source (Prefer useStore lines synced with wordTimings)
  const displayLyrics = useMemo(() => {
    if (lyricsLines.length > 0) return lyricsLines;
    return wordTimings.map(wt => ({
      id: wt.id,
      text: wt.text,
      startTime: wt.startTime,
      endTime: wt.endTime,
      words: wt.words
    }));
  }, [lyricsLines, wordTimings]);

  // Keyboard Shortcuts: Global Undo/Redo & Delete
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable || target.closest('[role="slider"]') !== null
      );

      // CapCut-style MV editing commands; keep native copy/paste in inputs.
      const modifier = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (modifier && !e.altKey && !isInput && (key === 'c' || key === 'v' || key === 'd' || key === 'b')) {
        if (key === 'c' && selectedClipId) {
          e.preventDefault();
          copyTimelineClip(selectedClipId);
          return;
        }
        if (key === 'v' && useMVStore.getState().copiedTimelineClip) {
          e.preventDefault();
          pasteTimelineClip(playbackNow());
          commitTimeline();
          return;
        }
        if (key === 'd' && selectedClipId) {
          e.preventDefault();
          duplicateTimelineClip(selectedClipId);
          commitTimeline();
          return;
        }
        if (key === 'b' && selectedClipId) {
          const clip = useMVStore.getState().timelineClips.find(c => c.id === selectedClipId);
          if (clip && !clip.locked && currentTime > clip.startTime + 0.1 &&
            currentTime < clip.endTime - 0.1) {
            e.preventDefault();
            splitTimelineClip(selectedClipId, playbackNow());
            commitTimeline();
            return;
          }
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (isInput) return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (isInput) return;
        e.preventDefault();
        redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !isInput) {
        const mv = useMVStore.getState();
        if (mv.selectedOverlayId && !selectedClipId) {
          e.preventDefault();
          mv.removeOverlayItem(mv.selectedOverlayId);
          recordSnapshot('Delete overlay');
        } else if (selectedClipId || selectedClipIds.length) {
          e.preventDefault();
          // Every selected clip goes in one undo step. Shift closes the gap (ripple delete).
          const ids = selectedClipIds.length ? selectedClipIds : [selectedClipId!];
          mv.removeTimelineClips(ids, e.shiftKey ? true : undefined);
          setSelectedClipIds([]);
          setSelectedClipId(null);
          recordSnapshot(ids.length > 1 ? `Delete ${ids.length} clips` : 'Delete Clip');
        } else if (selectedWordKey) {
          e.preventDefault();
          deleteWord(selectedWordKey.lineId, selectedWordKey.wordIndex);
          setSelectedWordKey(null);
        } else if (selectedLyricId) {
          e.preventDefault();
          deleteLyricLine(selectedLyricId);
          setSelectedLyricId(null);
        }
      } else if ((key === 'q' || key === 'w') && !isInput && !modifier && !e.altKey && selectedClipId) {
        // Trim everything before (Q) or after (W) the playhead.
        if (useMVStore.getState().trimClipAtPlayhead(selectedClipId, key === 'q' ? 'left' : 'right', playbackNow())) {
          e.preventDefault();
          recordSnapshot(key === 'q' ? 'Trim before playhead' : 'Trim after playhead');
        }
      } else if (key === 't' && !isInput && !modifier && !e.altKey) {
        e.preventDefault();
        useMVStore.getState().addOverlayItem(defaultTextOverlay(Number(playbackNow().toFixed(2))));
        recordSnapshot('Add title');
      } else if ((e.key === 's' || e.key === 'S') && !isInput && (e.ctrlKey || e.metaKey)) {
        // Toggle snapping
        e.preventDefault();
        setSnappingEnabled(prev => !prev);
      } else if ((e.key === '[' || (!e.shiftKey && e.code === 'BracketLeft')) && !isInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (selectedClipId) {
          e.preventDefault();
          const clip = timelineClips.find(c => c.id === selectedClipId);
          if (clip) {
            const newStart = Math.min(currentTime, clip.endTime - 0.2);
            updateTimelineClip(selectedClipId, { startTime: newStart });
            recordSnapshot('Trim Clip In-Point [');
          }
        }
      } else if ((e.key === ']' || (!e.shiftKey && e.code === 'BracketRight')) && !isInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (selectedClipId) {
          e.preventDefault();
          const clip = timelineClips.find(c => c.id === selectedClipId);
          if (clip) {
            const newEnd = Math.max(currentTime, clip.startTime + 0.2);
            updateTimelineClip(selectedClipId, { endTime: newEnd });
            recordSnapshot('Trim Clip Out-Point ]');
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, selectedClipId, selectedClipIds, selectedLyricId, selectedWordKey, removeTimelineClip, setSelectedClipId, recordSnapshot, timelineClips, currentTime, updateTimelineClip, copyTimelineClip, pasteTimelineClip, duplicateTimelineClip, splitTimelineClip, commitTimeline]);

  // Non-passive Wheel Listener for smooth Zoom around cursor/playhead
  useEffect(() => {
    const container = scrollWrapperRef.current;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const zoomFactor = Math.pow(1.002, -e.deltaY);
        setZoom(z => Math.min(60, Math.max(1, z * zoomFactor)));
      }
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleWheel);
    };
  }, []);

  // Time conversion helpers
  const timeToPx = useCallback((time: number, totalWidth: number) => {
    if (duration <= 0) return 0;
    return (time / duration) * totalWidth;
  }, [duration]);

  const pxToTime = useCallback((px: number, totalWidth: number) => {
    if (totalWidth <= 0 || duration <= 0) return 0;
    return Math.max(0, Math.min(duration, (px / totalWidth) * duration));
  }, [duration]);

  // Seek through the actual Joelizer audio player, not a generic document
  // <audio> element that may be unrelated to the selected soundtrack.
  const handleSeek = useCallback((clientX: number) => {
    const ruler = containerRef.current;
    if (!ruler || duration <= 0) return;
    const rect = ruler.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
    const time = Math.max(0, Math.min(duration, x / rect.width * duration));
    setCurrentTime(time);
    if (time * soundtrackSpeed < rawAudioDuration) {
      audioManager.seek(time * soundtrackSpeed);
    } else {
      // Keep video-only tail frames scrubbable after the retimed song ends.
      audioManager.pause();
      setIsPlaying(false);
    }
  }, [duration, rawAudioDuration, soundtrackSpeed, setCurrentTime, setIsPlaying]);

  // Keep the playhead advancing through horizontally scrolled/zoomed sections.
  // A captured pointer can sit at the viewport edge while the timeline pans.
  const scrollWhileScrubbing = useCallback(() => {
    if (!scrubbingRef.current) { scrubFrameRef.current = null; return; }
    const wrapper = scrollWrapperRef.current;
    if (wrapper) {
      const rect = wrapper.getBoundingClientRect();
      const previousScroll = wrapper.scrollLeft;
      const distance = 32;
      const x = scrubPointerXRef.current;
      if (x > rect.right - distance && wrapper.scrollLeft < wrapper.scrollWidth - wrapper.clientWidth) {
        wrapper.scrollLeft += Math.max(2, (x - (rect.right - distance)) * 0.38);
      } else if (x < rect.left + distance && wrapper.scrollLeft > 0) {
        wrapper.scrollLeft -= Math.max(2, ((rect.left + distance) - x) * 0.38);
      }
      // Avoid a redundant React/audio seek on every animation frame when the
      // playhead hasn't moved. Pointer-move events handle normal dragging.
      if (wrapper.scrollLeft !== previousScroll) handleSeek(x);
    }
    scrubFrameRef.current = requestAnimationFrame(scrollWhileScrubbing);
  }, [handleSeek]);

  useEffect(() => () => {
    scrubbingRef.current = false;
    if (scrubFrameRef.current !== null) cancelAnimationFrame(scrubFrameRef.current);
  }, []);

  const handleRulerPointerDown = (e: React.PointerEvent) => {
    if (dragSessionRef.current || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubPointerXRef.current = e.clientX;
    scrubbingRef.current = true;
    setIsScrubbing(true);
    handleSeek(e.clientX);
    if (scrubFrameRef.current === null) {
      scrubFrameRef.current = requestAnimationFrame(scrollWhileScrubbing);
    }
  };

  const handleRulerPointerMove = (e: React.PointerEvent) => {
    if (!scrubbingRef.current) return;
    scrubPointerXRef.current = e.clientX;
    handleSeek(e.clientX);
  };

  const finishRulerScrub = (e: React.PointerEvent) => {
    if (!scrubbingRef.current) return;
    scrubPointerXRef.current = e.clientX;
    handleSeek(e.clientX);
    scrubbingRef.current = false;
    setIsScrubbing(false);
    if (scrubFrameRef.current !== null) {
      cancelAnimationFrame(scrubFrameRef.current);
      scrubFrameRef.current = null;
    }
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
  };

  // Drag a selection rectangle across the empty VIS lane. Locked clips are
  // excluded because they cannot be moved, even when the rectangle covers them.
  const handleMarqueePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || visTrackLocked || e.pointerType === 'touch' || !containerRef.current) return;
    if (dragSessionRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const position = Math.max(0, Math.min(duration, (e.clientX - rect.left) / rect.width * duration));
    const initial = e.shiftKey || e.ctrlKey || e.metaKey ? selectedClipIds : [];
    marqueeRef.current = { start: position, pointerId: e.pointerId, initial };
    setMarqueeRange({ start: position, end: position });
    if (!initial.length) {
      setSelectedClipIds([]);
      setSelectedClipId(null);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    e.stopPropagation();
  };

  // Pointer Down for Dragging Visual Clip
  const handleClipPointerDown = (
    e: React.PointerEvent,
    clip: TimelineClip,
    type: 'clip-body' | 'clip-left' | 'clip-right'
  ) => {
    if (e.button !== 0) return;
    if (clip.locked || visTrackLocked) return;
    e.stopPropagation();

    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      const updated = selectedClipIds.includes(clip.id)
        ? selectedClipIds.filter(id => id !== clip.id)
        : [...selectedClipIds, clip.id];
      setSelectedClipIds(updated);
      setSelectedClipId(updated[updated.length - 1] ?? null);
      setSelectedLyricId(null);
      setSelectedWordKey(null);
      return;
    }
    const moveGroup = type === 'clip-body' &&
      selectedClipIds.length > 1 && selectedClipIds.includes(clip.id);
    if (!moveGroup) setSelectedClipIds([clip.id]);
    e.currentTarget.setPointerCapture(e.pointerId);

    setSelectedClipId(clip.id);
    setSelectedLyricId(null);
    setSelectedWordKey(null);

    dragSessionRef.current = {
      target: type,
      id: clip.id,
      startX: e.clientX,
      origStart: clip.startTime,
      origEnd: clip.endTime,
      origTrimStart: clip.trimStart,
      pointerId: e.pointerId,
      groupIds: moveGroup ? selectedClipIds : undefined,
      originalClips: moveGroup ? [...timelineClips] : undefined
    };
    groupDeltaRef.current = 0;
    setActiveDragId(clip.id);
  };

  // Pointer Down for Dragging Lyric Line
  const handleLyricPointerDown = (
    e: React.PointerEvent,
    line: LyricLine,
    type: 'lyric-body' | 'lyric-left' | 'lyric-right'
  ) => {
    if (lyrTrackLocked) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);

    setSelectedLyricId(line.id);
    setSelectedClipId(null);
    setSelectedWordKey(null);

    dragSessionRef.current = {
      target: type,
      id: line.id,
      startX: e.clientX,
      origStart: line.startTime,
      origEnd: line.endTime,
      pointerId: e.pointerId,
    };
    setActiveDragId(line.id);
  };

  // Pointer Down for Dragging Word
  const handleWordPointerDown = (
    e: React.PointerEvent,
    lineId: string,
    wordIndex: number,
    word: { word: string; start: number; end: number },
    type: 'word-body' | 'word-left' | 'word-right'
  ) => {
    if (lyrTrackLocked) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);

    setSelectedWordKey({ lineId, wordIndex });
    setSelectedLyricId(lineId);
    setSelectedClipId(null);

    dragSessionRef.current = {
      target: type,
      id: lineId,
      subId: String(wordIndex),
      startX: e.clientX,
      origStart: word.start,
      origEnd: word.end,
      pointerId: e.pointerId,
    };
    setActiveDragId(`word-${lineId}-${wordIndex}`);
  };

  // Global Pointer Move for Dragging Clips / Lyrics / Words
  const handleGlobalPointerMove = useCallback((e: React.PointerEvent) => {
    const marquee = marqueeRef.current;
    if (marquee && e.pointerId === marquee.pointerId && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const position = Math.max(0, Math.min(duration, (e.clientX - rect.left) / rect.width * duration));
      setMarqueeRange({ start: marquee.start, end: position });
      const found = getMarqueeMVClipIds(timelineClips, marquee.start, position);
      const ids = Array.from(new Set([...marquee.initial, ...found]));
      setSelectedClipIds(ids);
      setSelectedClipId(ids[0] ?? null);
      return;
    }
    const session = dragSessionRef.current;
    if (!session || !containerRef.current || duration <= 0) return;

    const rect = containerRef.current.getBoundingClientRect();
    const deltaX = e.clientX - session.startX;
    const deltaTime = (deltaX / rect.width) * duration;
    const dur = session.origEnd - session.origStart;

    // Collect Snapping Targets if enabled
    let snapTargets: SnapTarget[] = [];
    if (snappingEnabled) {
      snapTargets = collectSnapTargets({
        currentTime,
        duration,
        clips: timelineClips,
        lyrics: displayLyrics,
        songAnalysis: effectiveSongAnalysis,
        ignoreClipId: session.target.startsWith('clip') ? session.id : undefined,
        ignoreLyricId: session.target.startsWith('lyric') ? session.id : undefined,
        includeWords: wordsExpanded,
      });
    }

    // 1. VISUAL CLIP DRAG / RESIZE
    if (session.target.startsWith('clip')) {
      if (session.target === 'clip-body' && session.groupIds && session.originalClips) {
        let groupDelta = deltaTime;
        if (snappingEnabled) {
          const group = new Set(session.groupIds);
          const anchor = session.originalClips.find(clip => clip.id === session.id);
          if (anchor) {
            const targets = collectSnapTargets({
              currentTime, duration,
              clips: session.originalClips.filter(clip => !group.has(clip.id)),
              lyrics: displayLyrics, songAnalysis: effectiveSongAnalysis,
              includeWords: wordsExpanded
            });
            const snap = calculateSnap(anchor.startTime + groupDelta, targets);
            if (snap.isSnapped) {
              groupDelta = snap.snappedTime - anchor.startTime;
              setActiveSnapGuide({ time: snap.snappedTime, label: snap.target?.label || 'Group snap' });
            } else setActiveSnapGuide(null);
          }
        }
        const result = moveMVClipGroup<TimelineClip>(session.originalClips, session.groupIds, groupDelta, duration);
        if (Math.abs(result.delta - groupDeltaRef.current) > 0.0005) {
          groupDeltaRef.current = result.delta;
          setTimelineClips(result.clips);
        }
        return;
      }
      const clip = timelineClips.find(c => c.id === session.id);
      if (!clip) return;

      let maxAssetDuration = Infinity;
      const asset = videoAssets.find(v => v.id === clip.assetId);
      if (asset && asset.duration) maxAssetDuration = asset.duration;
      const currentTrimStart = clip.trimStart || 0;
      const clipSpeed = getClipSpeed(clip);

      if (session.target === 'clip-body') {
        let rawStart = Math.max(0, Math.min(duration - dur, session.origStart + deltaTime));
        let rawEnd = rawStart + dur;

        // Check snapping on start or end
        let finalStart = rawStart;
        let snapInfo: { time: number; label: string } | null = null;

        if (snappingEnabled) {
          const snapStart = calculateSnap(rawStart, snapTargets);
          const snapEnd = calculateSnap(rawEnd, snapTargets);

          if (snapStart.isSnapped) {
            finalStart = snapStart.snappedTime;
            snapInfo = { time: snapStart.snappedTime, label: snapStart.target?.label || 'Snap' };
          } else if (snapEnd.isSnapped) {
            finalStart = snapEnd.snappedTime - dur;
            snapInfo = { time: snapEnd.snappedTime, label: snapEnd.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        updateTimelineClip(session.id, {
          startTime: Number(finalStart.toFixed(2)),
          endTime: Number((finalStart + dur).toFixed(2)),
        });
      } else if (session.target === 'clip-left') {
        const maxLeftShift = session.origStart - (session.origTrimStart ?? currentTrimStart) / clipSpeed;
        let rawStart = Math.max(Math.max(0, maxLeftShift), Math.min(session.origEnd - 0.3, session.origStart + deltaTime));
        
        let finalStart = rawStart;
        let snapInfo: { time: number; label: string } | null = null;
        if (snappingEnabled) {
          const snap = calculateSnap(rawStart, snapTargets);
          if (snap.isSnapped) {
            finalStart = Math.max(Math.max(0, maxLeftShift), Math.min(session.origEnd - 0.3, snap.snappedTime));
            snapInfo = { time: snap.snappedTime, label: snap.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        const newTrimStart = Math.max(0, currentTrimStart + (finalStart - clip.startTime) * clipSpeed);
        updateTimelineClip(session.id, {
          startTime: Number(finalStart.toFixed(2)),
          trimStart: Number(newTrimStart.toFixed(2)),
        });
      } else if (session.target === 'clip-right') {
        const maxPossibleEnd = session.origStart + (maxAssetDuration - currentTrimStart) / clipSpeed;
        let rawEnd = Math.max(session.origStart + 0.3, Math.min(Math.min(duration, maxPossibleEnd), session.origEnd + deltaTime));

        let finalEnd = rawEnd;
        let snapInfo: { time: number; label: string } | null = null;
        if (snappingEnabled) {
          const snap = calculateSnap(rawEnd, snapTargets);
          if (snap.isSnapped) {
            finalEnd = Math.max(session.origStart + 0.3, Math.min(Math.min(duration, maxPossibleEnd), snap.snappedTime));
            snapInfo = { time: snap.snappedTime, label: snap.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        const newTrimEnd = Math.max(0.3 * clipSpeed, currentTrimStart + (finalEnd - session.origStart) * clipSpeed);
        updateTimelineClip(session.id, {
          endTime: Number(finalEnd.toFixed(2)),
          trimEnd: Number(newTrimEnd.toFixed(2)),
        });
      }
    }

    // 2. LYRIC LINE DRAG / RESIZE
    else if (session.target.startsWith('lyric')) {
      if (session.target === 'lyric-body') {
        let rawStart = Math.max(0, Math.min(duration - dur, session.origStart + deltaTime));
        let rawEnd = rawStart + dur;

        let finalStart = rawStart;
        let snapInfo: { time: number; label: string } | null = null;

        if (snappingEnabled) {
          const snapStart = calculateSnap(rawStart, snapTargets);
          const snapEnd = calculateSnap(rawEnd, snapTargets);

          if (snapStart.isSnapped) {
            finalStart = snapStart.snappedTime;
            snapInfo = { time: snapStart.snappedTime, label: snapStart.target?.label || 'Snap' };
          } else if (snapEnd.isSnapped) {
            finalStart = snapEnd.snappedTime - dur;
            snapInfo = { time: snapEnd.snappedTime, label: snapEnd.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        updateLyricLineTiming(session.id, finalStart, finalStart + dur, false);
      } else if (session.target === 'lyric-left') {
        let rawStart = Math.max(0, Math.min(session.origEnd - 0.3, session.origStart + deltaTime));
        let finalStart = rawStart;
        let snapInfo: { time: number; label: string } | null = null;

        if (snappingEnabled) {
          const snap = calculateSnap(rawStart, snapTargets);
          if (snap.isSnapped) {
            finalStart = Math.max(0, Math.min(session.origEnd - 0.3, snap.snappedTime));
            snapInfo = { time: snap.snappedTime, label: snap.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        updateLyricLineTiming(session.id, finalStart, session.origEnd, false);
      } else if (session.target === 'lyric-right') {
        let rawEnd = Math.max(session.origStart + 0.3, Math.min(duration, session.origEnd + deltaTime));
        let finalEnd = rawEnd;
        let snapInfo: { time: number; label: string } | null = null;

        if (snappingEnabled) {
          const snap = calculateSnap(rawEnd, snapTargets);
          if (snap.isSnapped) {
            finalEnd = Math.max(session.origStart + 0.3, Math.min(duration, snap.snappedTime));
            snapInfo = { time: snap.snappedTime, label: snap.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        updateLyricLineTiming(session.id, session.origStart, finalEnd, false);
      }
    }

    // 3. WORD DRAG / RESIZE
    else if (session.target.startsWith('word')) {
      const wordIdx = Number(session.subId);
      if (session.target === 'word-body') {
        let rawStart = Math.max(0, session.origStart + deltaTime);
        let rawEnd = rawStart + dur;

        let finalStart = rawStart;
        let snapInfo: { time: number; label: string } | null = null;

        if (snappingEnabled) {
          const snap = calculateSnap(rawStart, snapTargets);
          if (snap.isSnapped) {
            finalStart = snap.snappedTime;
            snapInfo = { time: snap.snappedTime, label: snap.target?.label || 'Snap' };
          }
        }

        setActiveSnapGuide(snapInfo);
        updateWordTiming(session.id, wordIdx, finalStart, finalStart + dur, false);
      } else if (session.target === 'word-left') {
        let rawStart = Math.max(0, Math.min(session.origEnd - 0.1, session.origStart + deltaTime));
        updateWordTiming(session.id, wordIdx, rawStart, session.origEnd, false);
      } else if (session.target === 'word-right') {
        let rawEnd = Math.max(session.origStart + 0.1, session.origEnd + deltaTime);
        updateWordTiming(session.id, wordIdx, session.origStart, rawEnd, false);
      }
    }
  }, [duration, snappingEnabled, currentTime, timelineClips, displayLyrics, effectiveSongAnalysis, wordsExpanded, updateTimelineClip, videoAssets, setTimelineClips, setSelectedClipId]);

  // Global Pointer Up: Commit to History & Clean Session
  const handleGlobalPointerUp = useCallback((e: React.PointerEvent) => {
    if (marqueeRef.current?.pointerId === e.pointerId) {
      marqueeRef.current = null;
      setMarqueeRange(null);
      return;
    }
    if (dragSessionRef.current) {
      const session = dragSessionRef.current;
      if (session.target.startsWith('clip')) {
        commitTimeline();
      } else if (session.target.startsWith('lyric') || session.target.startsWith('word')) {
        recordSnapshot('Edit Lyric Timing');
      }

      dragSessionRef.current = null;
      setActiveDragId(null);
      setActiveSnapGuide(null);
    }
  }, [commitTimeline, recordSnapshot]);

  // Drop handler on VIS track lane from media asset library
  const handleDropOnVisTrack = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const assetId = e.dataTransfer.getData('application/joelizer-asset-id') || e.dataTransfer.getData('text/plain');
    if (!assetId || !containerRef.current || duration <= 0) return;

    const asset = videoAssets.find(v => v.id === assetId);
    if (!asset) return;

    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
    const dropTime = (x / rect.width) * duration;
    const clipDur = Math.min(4, asset.duration || 4);

    addTimelineClip({
      id: `clip-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      assetId: asset.id,
      startTime: Number(dropTime.toFixed(2)),
      endTime: Number(Math.min(duration, dropTime + clipDur).toFixed(2)),
      trimStart: 0,
      trimEnd: clipDur,
      locked: false,
      type: asset.type,
    });
    commitTimeline();
  };

  // Track Menu Actions
  const handleTrackAction = (track: 'vis' | 'lyr' | 'aud', action: string) => {
    if (track === 'vis') {
      if (action === 'add-visualizer') {
        addTimelineClip({
          id: `clip-vis-${Date.now()}`,
          assetId: 'visualizer',
          startTime: Number(currentTime.toFixed(2)),
          endTime: Number(Math.min(duration, currentTime + 5).toFixed(2)),
          trimStart: 0,
          trimEnd: 5,
          locked: false,
          type: 'visualizer',
        });
        commitTimeline();
      } else if (action === 'add-vinyl') {
        addTimelineClip({
          id: `clip-vinyl-${Date.now()}`,
          assetId: 'vinyl-lyrics',
          startTime: Number(currentTime.toFixed(2)),
          endTime: Number(Math.min(duration, currentTime + 6).toFixed(2)),
          trimStart: 0,
          trimEnd: 6,
          locked: false,
          type: 'vinyl-lyrics',
        });
        commitTimeline();
      } else if (action === 'auto-fill') {
        const media = videoAssets.filter(asset => asset.type === 'video' || asset.type === 'image');
        if (media.length > 0) {
          // Fill only the empty stretches. Existing clips, locked or not, are left alone.
          const existing = [...timelineClips].sort((a, b) => a.startTime - b.startTime);
          const gaps: [number, number][] = [];
          let cursor = 0;
          for (const clip of existing) {
            if (clip.startTime - cursor > 0.3) gaps.push([cursor, clip.startTime]);
            cursor = Math.max(cursor, clip.endTime);
          }
          if (duration - cursor > 0.3) gaps.push([cursor, duration]);
          const newClips: TimelineClip[] = [];
          let idx = 0;
          for (const [from, to] of gaps) {
            let cur = from;
            while (to - cur > 0.3) {
              const asset = media[idx % media.length];
              const end = Math.min(to, cur + Math.min(4, asset.duration || 4));
              newClips.push({
                id: `clip-auto-${Date.now()}-${idx}`,
                assetId: asset.id,
                startTime: Number(cur.toFixed(2)),
                endTime: Number(end.toFixed(2)),
                trimStart: 0,
                trimEnd: Number((end - cur).toFixed(2)),
                locked: false,
                type: asset.type,
              });
              cur = end;
              idx++;
            }
          }
          useMVStore.getState().addGapFillClips(newClips);
          commitTimeline();
        }
      } else if (action === 'clear-clips') {
        useMVStore.getState().setTimelineClips([]);
        commitTimeline();
      }
    } else if (track === 'lyr') {
      if (action === 'add-line') {
        addLyricLineAtTime(playbackNow());
      } else if (action === 'generate-words') {
        const lines = displayLyrics.map(l => ({ ...l, words: ensureLineWords(l) }));
        syncAllLyrics(lines);
        setWordsExpanded(true);
        recordSnapshot('Auto-Generate Words');
      } else if (action === 'align-beats') {
        const bpm = effectiveSongAnalysis?.bpm || 120;
        const beatSec = 60 / bpm;
        const aligned = displayLyrics.map(l => {
          const snappedStart = Math.round(l.startTime / beatSec) * beatSec;
          const dur = Math.max(beatSec, l.endTime - l.startTime);
          return {
            ...l,
            startTime: Number(snappedStart.toFixed(2)),
            endTime: Number((snappedStart + dur).toFixed(2)),
          };
        });
        syncAllLyrics(aligned);
        recordSnapshot('Align Lyrics to Beats');
      } else if (action === 'clear-lyrics') {
        syncAllLyrics([]);
        recordSnapshot('Clear All Lyrics');
      }
    } else if (track === 'aud') {
      if (action === 'reset-volume') {
        setAudioVolume(1);
        setAudioMuted(false);

      }
    }
  };

  const handleToggleMute = () => setAudioMuted(!audioMuted);
  const handleVolumeChange = (vol: number) => {
    setAudioVolume(vol);
    if (vol > 0 && audioMuted) setAudioMuted(false);
  };
  const toggleAllClipAudio = () => {
    const ids = new Set(videoClipsWithAudio.filter(c => !c.locked).map(c => c.id));
    setTimelineClips(timelineClips.map(c => ids.has(c.id) ? { ...c, audioMuted: anyClipAudioEnabled, manuallyEdited: true, editOrigin: 'manual' } : c));
    commitTimeline();
  };

  // Selected Clip Object
  const selectedClip = timelineClips.find(c => c.id === selectedClipId);
  // Selected Lyric Line Object
  const selectedLyric = displayLyrics.find(l => l.id === selectedLyricId);
  // Selected Word Object
  const selectedWord = selectedWordKey && selectedLyric?.words ? selectedLyric.words[selectedWordKey.wordIndex] : null;

  const playheadRef = useRef<HTMLDivElement>(null);
  usePlaybackTimeEffect(time => {
    if (playheadRef.current) playheadRef.current.style.left = `${duration > 0 ? (time / duration) * 100 : 0}%`;
  }, [duration]);
  const magneticTimeline = useMVStore(s => s.magneticTimeline);
  const overlaySnapTimes = useCallback(() => {
    const mv = useMVStore.getState();
    return [playbackNow(), 0, ...mv.timelineClips.flatMap(c => [c.startTime, c.endTime]),
      ...(useStore.getState().lyricsSettings?.lines || []).map(l => l.startTime)];
  }, []);

  return (
    <div 
      className="flex flex-col h-full bg-[#0a0c0f] text-[#f0f3f6] select-none"
      onPointerMove={handleGlobalPointerMove}
      onPointerUp={handleGlobalPointerUp}
    >
      {/* ========================================================================= */}
      {/* TOP TOOLBAR */}
      {/* ========================================================================= */}
      <div className="h-10 border-b border-[#232933] flex items-center px-2 sm:px-3 justify-between gap-2 bg-[#0e1115] text-xs shrink-0 min-w-0 overflow-x-auto no-scrollbar overscroll-x-contain">
        <div className="flex shrink-0 min-w-0 items-center gap-1.5 sm:gap-2.5">
          {/* Play / Pause button */}
          <button
            onClick={() => setIsPlaying(!isPlaying)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-accent hover:bg-accent/80 text-black text-[10px] font-mono font-bold uppercase tracking-wider transition-all cursor-pointer shadow-sm active:scale-95 shrink-0"
          >
            {isPlaying ? <Pause size={11} strokeWidth={2.5} /> : <Play size={11} strokeWidth={2.5} className="ml-0.5" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          {/* Title */}
          <span className="hidden sm:flex font-mono text-[11px] font-bold uppercase tracking-widest items-center gap-1.5 text-accent">
            <Film size={12} />
            Timeline
          </span>

          {/* Global Undo / Redo */}
          <div className="hidden sm:flex items-center gap-1 pl-2 border-l border-[#232933]">
            <button
              onClick={(e) => { e.stopPropagation(); undo(); }}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
              className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] disabled:opacity-30 text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer transition-all active:scale-95"
            >
              <Undo2 size={11} />
              <span>Undo</span>
            </button>

            <button
              onClick={(e) => { e.stopPropagation(); redo(); }}
              disabled={!canRedo}
              title="Redo (Ctrl+Y / Cmd+Shift+Z)"
              className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] disabled:opacity-30 text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer transition-all active:scale-95"
            >
              <Redo2 size={11} />
              <span>Redo</span>
            </button>
          </div>

          {/* Playhead paste is accessible by button as well as Ctrl+V / Cmd+V. */}
          <button type="button" disabled={!copiedTimelineClip}
            onClick={() => { pasteTimelineClip(playbackNow()); commitTimeline(); }}
            title="Paste copied clip at playhead (Ctrl+V / Cmd+V)"
            className="shrink-0 rounded border border-[#303846] bg-[#161b22] px-2 py-1 text-[10px] font-mono font-semibold text-[#d1dae4] disabled:opacity-30 hover:border-accent/60">
            Paste
          </button>

          <button type="button"
            onClick={() => { useMVStore.getState().addOverlayItem(defaultTextOverlay(Number(playbackNow().toFixed(2)))); recordSnapshot('Add title'); }}
            title="Add a title at the playhead (T)"
            className="shrink-0 rounded border border-[#303846] bg-[#161b22] px-2 py-1 text-[11px] font-semibold text-[#d1dae4] hover:border-[#c792ea] flex items-center gap-1">
            <Type size={11} /> Text
          </button>
          <button type="button" aria-pressed={magneticTimeline}
            onClick={() => useMVStore.getState().setMagneticTimeline(!magneticTimeline)}
            title="Magnetic main track: deleting or trimming a clip closes the gap. Shift+Delete always closes the gap."
            className={`shrink-0 rounded border px-2 py-1 text-[11px] font-semibold flex items-center gap-1 ${magneticTimeline ? 'border-accent/50 bg-[#161b22] text-accent' : 'border-[#303846] bg-[#12161c] text-[#8a93a1] hover:text-[#f0f3f6]'}`}>
            <Layers size={11} /> Ripple
          </button>

          {/* Magnetic Snapping Toggle */}
          <div className="flex items-center pl-2 border-l border-[#232933]">
            <button
              onClick={() => setSnappingEnabled(!snappingEnabled)}
              title="Toggle Magnetic Snapping (S)"
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold flex items-center gap-1 transition-all cursor-pointer ${
                snappingEnabled 
                  ? 'bg-[#161b22] text-accent border border-accent/40 shadow-sm' 
                  : 'bg-[#12161c] text-[#7e8999] hover:text-[#f0f3f6] border border-[#232933]'
              }`}
            >
              <Magnet size={11} />
              <span>Snap: {snappingEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>

          {/* Selected Video Clip Quick Actions */}
          {selectedClip && (
            <div className="flex items-center gap-1 pl-2.5 border-l border-[#232933]">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleLockClip(selectedClip.id);
                  commitTimeline();
                }}
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold flex items-center gap-1 transition-colors cursor-pointer border ${
                  selectedClip.locked ? 'bg-amber-500 text-black border-amber-400' : 'bg-[#161b22] border-[#232933] text-[#7e8999] hover:text-[#f0f3f6]'
                }`}
              >
                {selectedClip.locked ? <Lock size={10} /> : <Unlock size={10} />}
                <span>{selectedClip.locked ? 'Locked' : 'Lock'}</span>
              </button>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  splitTimelineClip(selectedClip.id, playbackNow());
                  commitTimeline();
                }}
                disabled={currentTime <= selectedClip.startTime || currentTime >= selectedClip.endTime || selectedClip.locked}
                className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 disabled:opacity-30 cursor-pointer"
              >
                <Scissors size={10} />
                <span>Split</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  copyTimelineClip(selectedClip.id);
                }}
                title="Copy selected clip (Ctrl+C / Cmd+C)"
                className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
              >
                <Copy size={10} /><span>Copy</span>
              </button>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  duplicateTimelineClip(selectedClip.id);
                  commitTimeline();
                }}
                title="Duplicate selected clip (Ctrl+D / Cmd+D)"
                className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
              >
                <Copy size={10} />
                <span>Dup</span>
              </button>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  removeTimelineClip(selectedClip.id);
                  commitTimeline();
                }}
                className="px-2 py-0.5 rounded bg-red-950/40 hover:bg-red-900/60 text-red-300 border border-red-800/40 text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 size={10} />
                <span>Delete</span>
              </button>
            </div>
          )}

          {/* Selected Lyric Line Quick Actions in Header */}
          {selectedLyric && !selectedClip && (
            <div className="flex items-center gap-1 pl-2.5 border-l border-[#232933]">
              <span className="text-[10px] text-accent font-bold font-mono">LYRIC:</span>
              <button
                onClick={() => setWordsExpanded(!wordsExpanded)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold flex items-center gap-1 transition-all cursor-pointer ${
                  wordsExpanded ? 'bg-accent text-black' : 'bg-[#161b22] text-[#7e8999] hover:text-[#f0f3f6] border border-[#232933]'
                }`}
              >
                <Layers size={10} />
                <span>{wordsExpanded ? 'Words ▲' : 'Words ▼'}</span>
              </button>

              <button
                onClick={() => splitLyricLine(selectedLyric.id, playbackNow())}
                disabled={currentTime <= selectedLyric.startTime + 0.2 || currentTime >= selectedLyric.endTime - 0.2}
                className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 disabled:opacity-30 cursor-pointer"
              >
                <Scissors size={10} />
                <span>Split</span>
              </button>

              <button
                onClick={() => duplicateLyricLine(selectedLyric.id)}
                className="px-2 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
              >
                <Copy size={10} />
                <span>Dup</span>
              </button>

              <button
                onClick={() => deleteLyricLine(selectedLyric.id)}
                className="px-2 py-0.5 rounded bg-red-950/40 hover:bg-red-900/60 text-red-300 border border-red-800/40 text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 size={10} />
                <span>Delete</span>
              </button>
            </div>
          )}
        </div>

        {/* Zoom Controls & Slider */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            aria-label="Clear all timeline clips"
            title="Clear all timeline clips"
            disabled={timelineClips.length === 0}
            onClick={() => setConfirmClearClips(true)}
            className="p-1 rounded border border-red-900/50 bg-red-950/30 text-red-400 hover:bg-red-900/40 disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <Trash2 size={13} />
          </button>
          {/* Zoom Out */}
          <button
            onClick={() => setZoom(z => Math.max(1, z / 1.25))}
            className="p-1 rounded bg-[#12161c] hover:bg-[#161b22] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut size={11} />
          </button>

          {/* Zoom Slider */}
          <input
            type="range"
            min="1"
            max="60"
            step="0.2"
            value={zoom}
            onChange={(e) => setZoom(parseFloat(e.target.value))}
            className="w-10 sm:w-16 h-1 bg-[#232933] rounded appearance-none cursor-pointer accent-accent"
            title="Zoom timeline scale"
          />

          {/* Zoom In */}
          <button
            onClick={() => setZoom(z => Math.min(60, z * 1.25))}
            className="p-1 rounded bg-[#12161c] hover:bg-[#161b22] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn size={11} />
          </button>

          {/* Zoom Badge */}
          <div className="flex items-center px-1.5 py-0.5 rounded bg-[#12161c] border border-[#232933] text-[10px] text-[#7e8999] font-mono">
            <span className="text-accent font-bold">{zoom.toFixed(1)}x</span>
          </div>

          {/* Fit Timeline Button */}
          <button
            onClick={() => setZoom(1)}
            title="Fit Entire Timeline to Window"
            className="px-2 py-0.5 rounded bg-[#12161c] hover:bg-[#161b22] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
          >
            <Maximize2 size={10} />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* Mobile lyric inspector: readable text stays available even when
          time-scaled lyric blocks are narrower than a word. */}
      {displayLyrics.length > 0 && (
        <div className="sm:hidden flex shrink-0 items-center gap-2 border-b border-[#28303c] bg-[#121923] px-2 py-2 min-w-0">
          <Type size={14} className="shrink-0 text-accent" />
          <button type="button" className="min-w-0 flex-1 text-left"
            onClick={() => {
              const target = selectedLyric ?? displayLyrics.find(line => currentTime >= line.startTime && currentTime < line.endTime)
                ?? displayLyrics.find(line => line.startTime >= currentTime);
              if (target) setSelectedLyricId(target.id);
            }}
            aria-label="Select current lyric">
            <span className="block truncate text-[12px] font-semibold text-[#f0f3f6]">
              {(selectedLyric ?? displayLyrics.find(line => currentTime >= line.startTime && currentTime < line.endTime)
                ?? displayLyrics.find(line => line.startTime >= currentTime))?.text || 'Select a lyric'}
            </span>
            <span className="text-[10px] text-[#92a2b5]">Tap to select · timeline zoom {zoom.toFixed(1)}x</span>
          </button>
          <button type="button"
            className="shrink-0 rounded-md border border-[#35475b] bg-[#1d2a3a] p-2 text-accent"
            aria-label="Edit current lyric"
            onClick={() => {
              const target = selectedLyric ?? displayLyrics.find(line => currentTime >= line.startTime && currentTime < line.endTime)
                ?? displayLyrics.find(line => line.startTime >= currentTime);
              if (!target) return;
              const text = window.prompt('Edit lyric line:', target.text);
              if (text !== null && text.trim() && text.trim() !== target.text) {
                updateLyricLineText(target.id, text.trim());
                recordSnapshot('Edit Lyric Text');
              }
            }}>
            <Edit3 size={14}/>
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TIMELINE MAIN CONTAINER (Track Headers + Scrollable Tracks) */}
      {/* ========================================================================= */}
      <div data-mv-track-scroll className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:thin] [scrollbar-color:#34414e_transparent]">
      <div className={`flex relative bg-[#0a0c0f] ${wordsExpanded ? 'min-h-[max(100%,284px)] sm:min-h-[max(100%,268px)]' : 'min-h-[max(100%,252px)] sm:min-h-[max(100%,236px)]'}`}>
        
        {/* ========================================================================= */}
        {/* LEFT FIXED TRACK HEADERS */}
        {/* ========================================================================= */}
        <div className="w-28 bg-[#0e1115] border-r border-[#232933] flex flex-col shrink-0 z-30 shadow-lg">
          {/* Header Spacer (matches ruler height) */}
          <div className="h-9 border-b border-[#232933] bg-[#12161c] flex items-end px-2 pb-1 text-[11px] text-[#8a93a1] font-semibold">
            <span>Song</span>
          </div>

          {/* Overlay Track Header */}
          <div className="h-9 border-b border-[#232933] px-1.5 flex items-center justify-between bg-[#12161c]/40">
            <span className="text-[11px] font-semibold text-[#f0f3f6] flex items-center gap-1">
              <Layers size={11} className="text-[#c792ea]" /> Overlay
            </span>
            <button type="button" title="Add a title at the playhead (T)" aria-label="Add title"
              onClick={() => { useMVStore.getState().addOverlayItem(defaultTextOverlay(Number(playbackNow().toFixed(2)))); recordSnapshot('Add title'); }}
              className="rounded border border-[#232933] bg-[#161b22] p-1 text-[#8a93a1] hover:text-[#f0f3f6]">
              <Plus size={11} />
            </button>
          </div>

          {/* VIS Track Header */}
          <div className="h-16 border-b border-[#232933] p-1.5 flex flex-col justify-between relative group/vis-header bg-[#12161c]/40">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-bold text-[#f0f3f6] flex items-center gap-1">
                <Film size={11} className="text-accent" /> VIS
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setVisTrackVisible(!visTrackVisible)}
                  aria-pressed={visTrackVisible} title={visTrackVisible ? 'Hide video track' : 'Show video track'}
                  className="text-[#7e8999] hover:text-[#f0f3f6] p-0.5 cursor-pointer"
                >
                  {visTrackVisible ? <Eye size={11} /> : <EyeOff size={11} className="text-[#7e8999]/40" />}
                </button>
                <button type="button" onClick={toggleAllClipAudio} disabled={!videoClipsWithAudio.some(c => !c.locked)}
                  aria-label={anyClipAudioEnabled ? 'Mute video clips' : 'Unmute video clips'}
                  title={anyClipAudioEnabled ? 'Mute unlocked video clips' : 'Unmute unlocked video clips'}
                  className={`p-0.5 cursor-pointer disabled:opacity-30 ${anyClipAudioEnabled ? 'text-accent' : 'text-[#7e8999]'}`}>
                  {anyClipAudioEnabled ? <Volume2 size={11} /> : <VolumeX size={11} />}
                </button>
                <button
                  onClick={() => setVisTrackLocked(!visTrackLocked)}
                  title={visTrackLocked ? 'Unlock track' : 'Lock track'}
                  className={`p-0.5 cursor-pointer ${visTrackLocked ? 'text-amber-400' : 'text-[#7e8999] hover:text-[#f0f3f6]'}`}
                >
                  {visTrackLocked ? <Lock size={11} /> : <Unlock size={11} />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <button
                onClick={() => handleTrackAction('vis', 'add-visualizer')}
                className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#161b22] hover:bg-[#1f2631] border border-[#232933] text-[#7e8999] hover:text-[#f0f3f6] flex items-center gap-0.5 cursor-pointer"
                title="Add scene clip"
              >
                <Plus size={9} /> Media
              </button>
              <button
                onClick={event => openTrackMenu('vis',event.currentTarget)} aria-expanded={activeTrackMenu?.track === 'vis'} aria-haspopup="dialog"
                className="text-[#7e8999] hover:text-[#f0f3f6] p-0.5 cursor-pointer"
                title="Track options"
              >
                <MoreVertical size={11} />
              </button>
            </div>

            {activeTrackMenu?.track === 'vis' && (
              <TrackHeaderMenu
                trackType="vis"
                anchor={activeTrackMenu.anchor}
                onClose={() => setActiveTrackMenu(null)}
                onAction={(act) => handleTrackAction('vis', act)}
              />
            )}
          </div>

          {/* LYR Track Header */}
          <div className="h-14 sm:h-10 border-b border-[#232933] p-1.5 flex flex-col justify-between relative group/lyr-header bg-[#12161c]/30">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-bold text-[#f0f3f6] flex items-center gap-1">
                <Type size={11} className="text-accent" /> LYR
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setLyrTrackVisible(!lyrTrackVisible)}
                  aria-pressed={lyrTrackVisible} title={lyrTrackVisible ? 'Hide lyrics track' : 'Show lyrics track'}
                  className="text-[#7e8999] hover:text-[#f0f3f6] p-0.5 cursor-pointer"
                >
                  {lyrTrackVisible ? <Eye size={11} /> : <EyeOff size={11} className="text-[#7e8999]/40" />}
                </button>
                <button
                  onClick={() => setWordsExpanded(!wordsExpanded)}
                  title={wordsExpanded ? 'Collapse word layer' : 'Expand word layer'}
                  className={`px-1 py-0.5 rounded text-[10px] font-mono font-bold flex items-center gap-0.5 cursor-pointer ${
                    wordsExpanded ? 'bg-[#161b22] text-accent border border-accent/40' : 'bg-[#12161c] text-[#7e8999] hover:text-[#f0f3f6] border border-[#232933]'
                  }`}
                >
                  {wordsExpanded ? <ChevronDown size={9} /> : <ChevronRight size={9} />}
                  <span>W</span>
                </button>
                <button
                  onClick={event => openTrackMenu('lyr',event.currentTarget)} aria-expanded={activeTrackMenu?.track === 'lyr'} aria-haspopup="dialog"
                  className="text-[#7e8999] hover:text-[#f0f3f6] p-0.5 cursor-pointer"
                  title="Lyrics track options"
                >
                  <MoreVertical size={11} />
                </button>
              </div>
            </div>

            {activeTrackMenu?.track === 'lyr' && (
              <TrackHeaderMenu
                trackType="lyr"
                anchor={activeTrackMenu.anchor}
                onClose={() => setActiveTrackMenu(null)}
                onAction={(act) => handleTrackAction('lyr', act)}
              />
            )}
          </div>

          {/* Sub-Header: WORD Timeline Layer (when expanded) */}
          {wordsExpanded && (
            <div className="h-8 border-b border-[#232933] px-1.5 flex items-center justify-between bg-[#12161c]/50">
              <span className="font-mono text-[10px] font-bold text-amber-400 flex items-center gap-0.5 pl-2">
                └ WORD
              </span>
              <span className="text-[10px] font-mono text-[#7e8999]">
                Sync
              </span>
            </div>
          )}

          {/* AUD Track Header */}
          <div className="h-12 border-b border-[#232933] p-1.5 flex flex-col justify-between relative group/aud-header bg-[#12161c]/30">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-bold text-[#f0f3f6] flex items-center gap-1">
                <Music size={11} className="text-accent" /> AUD
              </span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={event => {
                  const wasOpen=!!soundtrackSpeedMenu;
                  closeTimelinePopups();
                  if(!wasOpen)setSoundtrackSpeedMenu(timelinePopupAnchor(event.currentTarget));
                }} title="Soundtrack playback speed" aria-label="Edit soundtrack speed"
                  className="px-1 rounded border border-emerald-800/60 text-[10px] font-mono text-emerald-300 hover:bg-emerald-900/30">
                  {soundtrackSpeed.toFixed(2)}×
                </button>
                <button
                  onClick={handleToggleMute}
                  title={audioMuted ? 'Unmute soundtrack' : 'Mute soundtrack'}
                  aria-label={audioMuted ? 'Unmute soundtrack' : 'Mute soundtrack'}
                  className={`p-0.5 cursor-pointer ${audioMuted ? 'text-red-400' : 'text-accent'}`}
                >
                  {audioMuted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                </button>
                <button type="button" onClick={() => setShowWaveform(!showWaveform)}
                  title={showWaveform ? 'Hide soundtrack waveform' : 'Show soundtrack waveform'}
                  aria-label={showWaveform ? 'Hide soundtrack waveform' : 'Show soundtrack waveform'}
                  className="p-0.5 text-[#7e8999] hover:text-white cursor-pointer">
                  {showWaveform ? <Eye size={11} /> : <EyeOff size={11} />}
                </button>
                <button
                  onClick={event => {const wasOpen=!!volumeAnchor;closeTimelinePopups();if(!wasOpen)setVolumeAnchor(timelinePopupAnchor(event.currentTarget));}} aria-expanded={!!volumeAnchor} aria-haspopup="dialog"
                  className="text-[#7e8999] hover:text-[#f0f3f6] p-0.5 cursor-pointer"
                  title="Volume level"
                >
                  <MoreVertical size={11} />
                </button>
              </div>
            </div>

            {/* Volume slider popover */}
            {volumeAnchor && (
              <TimelinePopover anchor={volumeAnchor} title="Soundtrack volume" onClose={()=>setVolumeAnchor(null)} width={220}>
              <div className="p-3 flex items-center gap-2">
                <Volume2 size={12} className="text-accent" />
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={audioMuted ? 0 : audioVolume}
                  onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                  className="w-20 h-1 bg-[#232933] rounded accent-accent cursor-pointer"
                />
                <span className="text-[10px] font-mono text-[#f0f3f6] font-bold w-6">{Math.round(audioVolume * 100)}%</span>
              </div>
              </TimelinePopover>
            )}
          </div>
        </div>

        {/* ========================================================================= */}
        {/* SCROLLABLE TRACK LANES & TIME RULER */}
        {/* ========================================================================= */}
        <div 
          ref={scrollWrapperRef}
          className="flex-1 min-w-0 relative overflow-x-auto overflow-y-hidden [scrollbar-width:thin] [scrollbar-color:#34414e_transparent]"
          onClick={(e) => {
            // The VIS lane handles its own selection and marquee gestures.
            if ((e.target as HTMLElement).closest('[data-mv-vis-lane]')) return;
            useMVStore.getState().setSelectedOverlayId(null);
            setSelectedClipIds([]);
            setSelectedClipId(null);
            setSelectedLyricId(null);
            setSelectedWordKey(null);
          }}
        >
          <div 
            ref={containerRef}
            className="h-full relative min-w-full"
            style={{ width: `${100 * zoom}%` }}
          >
            {/* ===================================================================== */}
            {/* TIME RULER & SCRUBBER */}
            {/* ===================================================================== */}
            <div 
              onPointerDown={handleRulerPointerDown}
              onPointerMove={handleRulerPointerMove}
              onPointerUp={finishRulerScrub}
              onPointerCancel={finishRulerScrub}
              onLostPointerCapture={() => {
                scrubbingRef.current = false;
                setIsScrubbing(false);
                if (scrubFrameRef.current !== null) cancelAnimationFrame(scrubFrameRef.current);
                scrubFrameRef.current = null;
              }}
              className="h-9 bg-[#0e1115] border-b border-[#232933] relative text-[10px] font-mono text-[#8a93a1] cursor-ew-resize select-none"
            >
              {/* Dynamic Ruler Ticks & Section Markers */}
              {Array.from({ length: Math.max(13, Math.round(12 * zoom)) + 1 }, (_, i) => (duration / Math.max(12, Math.round(12 * zoom))) * i).map((tick, idx) => (
                <div 
                  key={idx}
                  className="absolute bottom-0 flex flex-col items-center -translate-x-1/2 pointer-events-none"
                  style={{ left: `${(tick / duration) * 100}%` }}
                >
                  <span className="text-[10px] font-mono opacity-80">{formatTime(tick)}</span>
                  <div className="w-[1px] h-1.5 bg-[#232933]" />
                </div>
              ))}

              {/* Song Section Badges on Ruler (Intro, Verse, Chorus, Drop, etc.) */}
              {effectiveSongAnalysis?.sections?.map((sec, i) => (
                <div
                  key={i}
                  title={`${sec.title} · ${formatTime(sec.startTime)} to ${formatTime(sec.endTime)}`}
                  className={`absolute top-0 h-3.5 overflow-hidden border-l border-[#f2b84b]/70 pl-1 text-[10px] font-sans font-semibold leading-[14px] text-[#f2b84b] whitespace-nowrap pointer-events-none ${i % 2 ? 'bg-[#f2b84b]/10' : 'bg-[#f2b84b]/20'}`}
                  style={{ left: `${(sec.startTime / duration) * 100}%`, width: `${(Math.max(0, sec.endTime - sec.startTime) / duration) * 100}%` }}
                >
                  {sec.title}
                </div>
              ))}
            </div>

            {/* ===================================================================== */}
            {/* TRACK LANES */}
            {/* ===================================================================== */}
            <div className="flex flex-col">
              <OverlayLane duration={duration} containerRef={containerRef} snapTimes={snappingEnabled ? overlaySnapTimes : undefined} />

              {/* ----------------------------------------------------------------- */}
              {/* TRACK 1: VISUAL (VIS) */}
              {/* ----------------------------------------------------------------- */}
              <div 
                ref={trackRef}
                data-mv-vis-lane
                onPointerDown={handleMarqueePointerDown}
                onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
                onDrop={handleDropOnVisTrack}
                className={`h-16 relative border-b border-[#232933] bg-[#0a0c0f] group/vis ${visTrackVisible ? '' : 'opacity-35'}`}
              >
                {/* Empty Drop Hint */}
                {timelineClips.length === 0 && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-[#7e8999]/40 text-[10px] font-mono tracking-widest uppercase">
                    Drag media clips here from library or click + Media
                  </div>
                )}

                {/* Highlighted time span while mouse-drag selecting clips. */}
                {marqueeRange && (
                  <div aria-hidden="true" className="absolute top-0 bottom-0 z-30 border border-emerald-400/80 bg-emerald-400/15 pointer-events-none"
                    style={{
                      left: `${(Math.min(marqueeRange.start, marqueeRange.end) / duration) * 100}%`,
                      width: `${(Math.abs(marqueeRange.end - marqueeRange.start) / duration) * 100}%`
                    }} />
                )}
                {/* Render Visual Clips */}
                {timelineClips.map((clip) => {
                  const asset = videoAssets.find(v => v.id === clip.assetId);
                  const left = (clip.startTime / duration) * 100;
                  const width = Math.max(0.2, ((clip.endTime - clip.startTime) / duration) * 100);
                  const isSelected = selectedClipIds.includes(clip.id) || clip.id === selectedClipId;
                  const isVinyl = clip.type === 'vinyl-lyrics' || clip.assetId === 'vinyl-lyrics';
                  const isVisualizer = clip.type === 'visualizer' || clip.assetId === 'visualizer';
                  const isImage = clip.type === 'image';

                  let clipBg = 'bg-[#161b22] border-[#2e3746] hover:border-[#404d60]';
                  if (clip.locked) {
                    clipBg = 'bg-amber-950/40 border-amber-600/50';
                  } else if (isVinyl) {
                    clipBg = 'bg-indigo-950/50 border-indigo-500/40 hover:border-indigo-400';
                  } else if (isVisualizer) {
                    clipBg = 'bg-emerald-950/50 border-emerald-500/40 hover:border-emerald-400';
                  } else if (isImage) {
                    clipBg = 'bg-amber-950/40 border-amber-500/40 hover:border-amber-400';
                  }

                  let clipLabel = asset ? asset.name : 'Media Clip';
                  if (isVinyl) clipLabel = 'Vinyl Lyrics Scene';
                  if (isVisualizer) clipLabel = 'Audio Visualizer Scene';

                  return (
                    <div 
                      key={clip.id}
                      data-mv-clip-id={clip.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        // Pointer-down owns selection, including Shift/Ctrl toggling.
                        // Retain a keyboard-only selection path for accessibility.
                        if (e.detail === 0) {
                          setSelectedClipIds([clip.id]);
                          setSelectedClipId(clip.id);
                          setSelectedLyricId(null);
                          setSelectedWordKey(null);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedClipIds([clip.id]);
                        setSelectedClipId(clip.id);
                        setSelectedLyricId(null);
                        setSelectedWordKey(null);
                        closeTimelinePopups();
                        setSpeedMenu({ id: clip.id, anchor:{x:e.clientX,y:e.clientY} });
                      }}
                      onPointerDown={(e) => handleClipPointerDown(e, clip, 'clip-body')}
                      className={`absolute top-1 bottom-1 rounded border flex items-center overflow-hidden transition-colors select-none ${
                        clip.locked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
                      } ${
                        isSelected 
                          ? 'ring-1 border-accent z-20 shadow-[0_0_10px_rgba(0,230,118,0.2)] bg-[#1a212b]' 
                          : clipBg
                      }`}
                      style={{ 
                        left: `${left}%`, 
                        width: `${width}%`,
                      }}
                    >
                      {(clip.type === 'video' || asset?.type === 'video') && <button type="button"
                        title={clip.audioMuted===false?'Mute clip audio':'Unmute clip audio'} aria-label={clip.audioMuted===false?'Mute clip audio':'Unmute clip audio'}
                        disabled={clip.locked} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();updateTimelineClip(clip.id,{audioMuted:clip.audioMuted===false});commitTimeline();}}
                        className="absolute bottom-0.5 right-1 z-[25] rounded bg-[#0a0d12]/90 p-0.5 text-slate-300 hover:text-accent disabled:opacity-40">
                        {clipAudioGain(clip)>0?<Volume2 size={11} className="text-emerald-300"/>:<VolumeX size={11}/>}
                      </button>}
                      {/* Left Resize Trim Handle */}
                      {!clip.locked && (
                        <div 
                          onPointerDown={(e) => handleClipPointerDown(e, clip, 'clip-left')}
                          className="absolute left-0 top-0 bottom-0 w-2.5 bg-accent/30 hover:bg-accent z-30 cursor-ew-resize opacity-0 group-hover/vis:opacity-100 transition-opacity"
                          title="Drag to trim start"
                        />
                      )}

                      {/* Thumbnail */}
                      {asset && asset.thumbnail && !isVinyl && !isVisualizer && (
                        <img src={asset.thumbnail} alt="" className="h-full opacity-60 object-cover pointer-events-none" />
                      )}

                      <div className="absolute inset-0 bg-gradient-to-r from-black/60 via-transparent to-black/60 pointer-events-none" />

                      {/* Label & Type Icon */}
                      <div className="absolute left-2 right-2 flex items-center justify-between pointer-events-none z-10 text-[10px] font-mono text-[#f0f3f6] truncate">
                        <span className="truncate flex items-center gap-1 font-bold">
                          {isVinyl ? (
                            <span className="text-purple-300">💿</span>
                          ) : isVisualizer ? (
                            <span className="text-accent">📊</span>
                          ) : isImage ? (
                            <ImageIcon size={9} className="text-amber-300" />
                          ) : (
                            <Film size={9} className="text-accent" />
                          )}
                          {clipLabel}
                        </span>
                        {Math.abs(getClipSpeed(clip) - 1) > 0.001 && (
                          <span className="shrink-0 ml-1 rounded bg-emerald-950/80 px-1 text-emerald-300">{getClipSpeed(clip).toFixed(2)}×</span>
                        )}
                        
                        {clip.locked && <Lock size={10} className="text-amber-400 shrink-0" />}
                      </div>

                      {/* Right Resize Trim Handle */}
                      {!clip.locked && (
                        <div 
                          onPointerDown={(e) => handleClipPointerDown(e, clip, 'clip-right')}
                          className="absolute right-0 top-0 bottom-0 w-2.5 bg-accent/30 hover:bg-accent z-30 cursor-ew-resize opacity-0 group-hover/vis:opacity-100 transition-opacity"
                          title="Drag to trim end"
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              {/* ----------------------------------------------------------------- */}
              {/* TRACK 2: LYRICS (LYR) — REAL EDITABLE OBJECT BLOCKS */}
              {/* ----------------------------------------------------------------- */}
              <div className={`h-14 sm:h-10 relative border-b border-[#232933] bg-[#0c0e12] group/lyr ${lyrTrackVisible ? '' : 'opacity-35'}`}>
                {displayLyrics.length === 0 && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-[#7e8999]/40 text-[10px] font-mono tracking-widest uppercase">
                    No lyrics lines · Click + in Lyrics tab or track menu
                  </div>
                )}

                {displayLyrics.map((line) => {
                  const left = (line.startTime / duration) * 100;
                  const width = Math.max(0.3, ((line.endTime - line.startTime) / duration) * 100);
                  const isCurrent = currentTime >= line.startTime && currentTime <= line.endTime;
                  const isSelected = line.id === selectedLyricId;

                  return (
                    <div 
                      key={line.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedLyricId(line.id);
                        setSelectedClipId(null);
                        setSelectedWordKey(null);
                      }}
                      onPointerDown={(e) => handleLyricPointerDown(e, line, 'lyric-body')}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        const newText = prompt('Edit lyric line:', line.text);
                        if (newText && newText.trim()) {
                          updateLyricLineText(line.id, newText.trim());
                        }
                      }}
                      className={`absolute top-1 bottom-1 rounded border px-2 flex items-center justify-between overflow-hidden transition-all cursor-grab active:cursor-grabbing select-none ${
                        isSelected
                          ? 'bg-[#1a212b] border-accent ring-1 ring-accent z-20 shadow-[0_0_10px_rgba(0,230,118,0.25)] text-[#f0f3f6]'
                          : isCurrent 
                            ? 'bg-[#161b22] border-accent/60 text-accent z-10 shadow-sm' 
                            : 'bg-[#12161c] border-[#232933] hover:border-[#384252] text-[#7e8999] hover:text-[#f0f3f6]'
                      }`}
                      style={{ left: `${left}%`, width: `${width}%` }}
                    >
                      {/* Left Trim Handle */}
                      <div 
                        onPointerDown={(e) => handleLyricPointerDown(e, line, 'lyric-left')}
                        className="absolute left-0 top-0 bottom-0 w-2 bg-accent/40 hover:bg-accent z-30 cursor-ew-resize opacity-0 group-hover/lyr:opacity-100 transition-opacity"
                        title="Drag to trim lyric start"
                      />

                      {/* Text label */}
                      <span className="text-[11px] sm:text-[10px] leading-snug font-mono font-semibold line-clamp-2 sm:truncate pointer-events-none break-words">
                        {line.text}
                      </span>

                      {/* Right Trim Handle */}
                      <div 
                        onPointerDown={(e) => handleLyricPointerDown(e, line, 'lyric-right')}
                        className="absolute right-0 top-0 bottom-0 w-2 bg-purple-300/40 hover:bg-yellow-400 z-30 cursor-ew-resize opacity-0 group-hover/lyr:opacity-100 transition-opacity"
                        title="Drag to trim lyric end"
                      />
                    </div>
                  );
                })}
              </div>

              {/* ----------------------------------------------------------------- */}
              {/* SUB-TRACK: WORD TIMELINE LAYER (WHEN EXPANDED) */}
              {/* ----------------------------------------------------------------- */}
              {wordsExpanded && (
                <div className="h-8 relative border-b border-white/10 bg-amber-950/20 group/word">
                  {displayLyrics.map((line) => {
                    const words = ensureLineWords(line);
                    return words.map((w, wordIdx) => {
                      const left = (w.start / duration) * 100;
                      const width = Math.max(0.15, ((w.end - w.start) / duration) * 100);
                      const isWordActive = currentTime >= w.start && currentTime <= w.end;
                      const isWordSelected = selectedWordKey?.lineId === line.id && selectedWordKey?.wordIndex === wordIdx;

                      return (
                        <div
                          key={`${line.id}-${wordIdx}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedWordKey({ lineId: line.id, wordIndex: wordIdx });
                            setSelectedLyricId(line.id);
                            setSelectedClipId(null);
                          }}
                          onPointerDown={(e) => handleWordPointerDown(e, line.id, wordIdx, w, 'word-body')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            const newWord = prompt('Edit word:', w.word);
                            if (newWord && newWord.trim()) {
                              updateWordText(line.id, wordIdx, newWord.trim());
                            }
                          }}
                          className={`absolute top-0.5 bottom-0.5 rounded border px-1 flex items-center justify-center overflow-hidden transition-all cursor-grab active:cursor-grabbing select-none ${
                            isWordSelected
                              ? 'bg-amber-500 border-white text-black font-extrabold z-30 ring-1 ring-amber-300 shadow-[0_0_8px_rgba(245,158,11,0.8)]'
                              : isWordActive
                                ? 'bg-amber-600/90 border-amber-300 text-white font-bold z-20'
                                : 'bg-amber-900/40 border-amber-500/30 hover:bg-amber-900/60 text-amber-200'
                          }`}
                          style={{ left: `${left}%`, width: `${width}%` }}
                        >
                          {/* Left Trim Handle */}
                          <div 
                            onPointerDown={(e) => handleWordPointerDown(e, line.id, wordIdx, w, 'word-left')}
                            className="absolute left-0 top-0 bottom-0 w-1.5 bg-amber-200/40 hover:bg-white z-30 cursor-ew-resize opacity-0 group-hover/word:opacity-100"
                          />

                          <span className="text-[10px] font-sans truncate pointer-events-none">
                            {w.word}
                          </span>

                          {/* Right Trim Handle */}
                          <div 
                            onPointerDown={(e) => handleWordPointerDown(e, line.id, wordIdx, w, 'word-right')}
                            className="absolute right-0 top-0 bottom-0 w-1.5 bg-amber-200/40 hover:bg-white z-30 cursor-ew-resize opacity-0 group-hover/word:opacity-100"
                          />
                        </div>
                      );
                    });
                  })}
                </div>
              )}

              {/* ----------------------------------------------------------------- */}
              {/* TRACK 3: AUDIO (AUD) WITH WAVEFORM & BEAT GRID */}
              {/* ----------------------------------------------------------------- */}
              <div className="h-12 relative bg-emerald-950/20 border-b border-white/10"
                onContextMenu={event => { event.preventDefault(); event.stopPropagation(); closeTimelinePopups(); setSoundtrackSpeedMenu({ x: event.clientX, y: event.clientY }); }}>
                {/* Waveform Visualization */}
                <div className={`absolute inset-y-1 left-0 flex items-center pointer-events-none ${audioMuted ? 'opacity-25' : 'opacity-70'} ${showWaveform ? '' : 'hidden'}`}
                  style={{ width: `${Math.min(100, (rawAudioDuration / soundtrackSpeed / duration) * 100)}%` }}>
                  {waveformPeaks && waveformPeaks.length > 0 ? (
                    <WaveformCanvas peaks={waveformPeaks} />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-emerald-600/40 text-[10px] font-mono uppercase tracking-widest">
                      Audio Waveform Track
                    </div>
                  )}
                </div>
                <span className="absolute left-2 top-0.5 rounded bg-[#0d231b]/90 px-1 text-[10px] font-mono font-semibold text-emerald-300 pointer-events-none">
                  {audioMuted ? 'Muted' : 'Audio'} · {soundtrackSpeed.toFixed(2)}×
                </span>

                {/* Subtle Beat Grid Ticks Overlay */}
                {effectiveSongAnalysis?.bpm && (
                  <div className="absolute inset-0 pointer-events-none opacity-20 flex">
                    {Array.from({ length: Math.floor((rawAudioDuration / soundtrackSpeed) / (60 / effectiveSongAnalysis.bpm)) }).map((_, i) => (
                      <div
                        key={i}
                        className={`absolute top-0 bottom-0 w-[1px] ${i % 4 === 0 ? 'bg-emerald-300 opacity-60' : 'bg-emerald-500 opacity-30'}`}
                        style={{ left: `${((i * (60 / effectiveSongAnalysis.bpm)) / duration) * 100}%` }}
                      />
                    ))}
                  </div>
                )}
              </div>

            </div>

            {/* ===================================================================== */}
            {/* MAGNETIC SNAP GUIDE (Green laser vertical line) */}
            {/* ===================================================================== */}
            {activeSnapGuide && (
              <div 
                className="absolute top-0 bottom-0 w-0.5 bg-emerald-400 z-50 pointer-events-none shadow-[0_0_10px_#10b981]"
                style={{ left: `${(activeSnapGuide.time / duration) * 100}%` }}
              >
                <div className="absolute top-7 -translate-x-1/2 px-1.5 py-0.5 bg-emerald-900/90 text-emerald-200 border border-emerald-400 text-[10px] font-mono font-bold rounded shadow-lg whitespace-nowrap">
                  {activeSnapGuide.label}
                </div>
              </div>
            )}

            {/* ===================================================================== */}
            {/* PLAYHEAD */}
            {/* ===================================================================== */}
            <div 
              ref={playheadRef}
              className="absolute top-0 bottom-0 w-0.5 bg-red-500 z-50 pointer-events-none shadow-[0_0_8px_rgba(239,68,68,0.8)]"
            >
              <div className="absolute -top-1 -translate-x-1/2 w-3 h-3 rotate-45 bg-red-500 shadow-md" />
            </div>

          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* Contextual toolbar is portaled into the preview, outside timeline geometry. */}
      {/* ========================================================================= */}
      </div>
      {(selectedWord || selectedLyric || selectedClip || selectedClipIds.length>1) && (
      <FloatingContextBar hidden={!!activeTrackMenu || !!volumeAnchor || !!soundtrackSpeedMenu || confirmClearClips}
        onClose={()=>{closeTimelinePopups();setSelectedWordKey(null);setSelectedLyricId(null);setSelectedClipId(null);setSelectedClipIds([]);}}>
        {selectedClipIds.length > 1 && <div role="status" className="flex shrink-0 items-center gap-2 px-2 text-[10px] text-emerald-200 whitespace-nowrap">
          {selectedClipIds.length} selected
          <button type="button" onClick={()=>{setSelectedClipIds([]);setSelectedClipId(null);}} className="rounded border border-emerald-500/40 px-2 py-0.5">Clear</button>
        </div>}
      {selectedWord && selectedWordKey && (
        <div className="min-w-0 max-w-full flex items-center">
          <WordContextBar
            word={selectedWord}
            lineId={selectedWordKey.lineId}
            wordIndex={selectedWordKey.wordIndex}
            activeColor={activeColor}
            onEditWordText={(text) => updateWordText(selectedWordKey.lineId, selectedWordKey.wordIndex, text)}
            onInsertWordBefore={(text) => insertWord(selectedWordKey.lineId, selectedWordKey.wordIndex - 1, text)}
            onInsertWordAfter={(text) => insertWord(selectedWordKey.lineId, selectedWordKey.wordIndex, text)}
            onDeleteWord={() => {
              deleteWord(selectedWordKey.lineId, selectedWordKey.wordIndex);
              setSelectedWordKey(null);
            }}
            onClose={() => setSelectedWordKey(null)}
          />
        </div>
      )}

      {selectedLyric && !selectedWord && !selectedClip && (
        <div className="min-w-0 max-w-full flex items-center">
          <LyricContextBar
            line={selectedLyric}
            currentTime={currentTime}
            activeColor={activeColor}
            isWordsExpanded={wordsExpanded}
            onToggleExpandWords={() => setWordsExpanded(!wordsExpanded)}
            onSplit={() => splitLyricLine(selectedLyric.id, playbackNow())}
            onDuplicate={() => duplicateLyricLine(selectedLyric.id)}
            onMergeNext={() => mergeLyricWithNext(selectedLyric.id)}
            onDelete={() => {
              deleteLyricLine(selectedLyric.id);
              setSelectedLyricId(null);
            }}
            onEditText={(text) => updateLyricLineText(selectedLyric.id, text)}
            onClose={() => setSelectedLyricId(null)}
          />
        </div>
      )}

      {selectedClip && !selectedLyric && !selectedWord && (
        <div className="min-w-0 max-w-full flex items-center">
          <ClipContextBar
            clip={selectedClip}
            currentTime={currentTime}
            activeColor={activeColor}
            onSplit={() => {
              splitTimelineClip(selectedClip.id, playbackNow());
              commitTimeline();
            }}
            onDuplicate={() => {
              duplicateTimelineClip(selectedClip.id);
              commitTimeline();
            }}
            onCopy={() => { copyTimelineClip(selectedClip.id); }}
            onPaste={() => { pasteTimelineClip(playbackNow()); commitTimeline(); }}
            canPaste={!!copiedTimelineClip}
            onToggleLock={() => {
              toggleLockClip(selectedClip.id);
              commitTimeline();
            }}
            onToggleAutoManaged={() => {
              setClipAutoManaged(selectedClip.id, selectedClip.editOrigin !== 'auto' || !!selectedClip.manuallyEdited);
              commitTimeline();
            }}
            onDelete={() => {
              removeTimelineClip(selectedClip.id);
              setSelectedClipId(null);
              commitTimeline();
            }}
            onToggleAudio={videoClipsWithAudio.some(c => c.id === selectedClip.id) ? () => {
              updateTimelineClip(selectedClip.id, { audioMuted: selectedClip.audioMuted === false });
              commitTimeline();
            } : undefined}
            onAudioVolume={value => { updateTimelineClip(selectedClip.id, { audioVolume: value }); }}
            onAudioCommit={commitTimeline}
            onUpdateEffect={(fx) => {
              updateTimelineClip(selectedClip.id, { effect: fx });
              commitTimeline();
            }}
            onUpdateTransition={(tr) => {
              updateTimelineClip(selectedClip.id, { transition: tr });
              commitTimeline();
            }}
            onClose={() => setSelectedClipId(null)}
            onOpenSpeed={(event) => {
              const wasOpen=speedMenu?.id===selectedClip.id;
              closeTimelinePopups();
              if(!wasOpen)setSpeedMenu({id:selectedClip.id,anchor:timelinePopupAnchor(event.currentTarget)});
            }}
          />
        </div>
      )}
      </FloatingContextBar>)}
      {speedMenu && (() => {
        const speedClip = timelineClips.find(c => c.id === speedMenu.id);
        return speedClip ? <ClipSpeedPopover
          clip={speedClip} anchor={speedMenu.anchor}
          onChange={value => setClipSpeed(speedClip.id, value).error}
          onCommit={commitTimeline}
          onClose={() => setSpeedMenu(null)}
        /> : null;
      })()}
      {soundtrackSpeedMenu && <ClipSpeedPopover
        clip={{ id: 'mv-soundtrack', assetId: 'mv-soundtrack', startTime: 0,
          endTime: rawAudioDuration / soundtrackSpeed, trimStart: 0, trimEnd: rawAudioDuration,
          speed: soundtrackSpeed, type: 'video' }}
        anchor={soundtrackSpeedMenu}
        label="SOUNDTRACK SPEED"
        hint="Changes master-song speed and pitch. Video and lyric timestamps stay where they are."
        onChange={value => { setSoundtrackSpeed(value); return undefined; }}
        onCommit={commitTimeline}
        onClose={() => setSoundtrackSpeedMenu(null)}
      />}
      <Dialog.Root open={confirmClearClips} onOpenChange={open=>{if(!open)closeClearClips();}}>
        <Dialog.Portal container={typeof document !== 'undefined' ? document.fullscreenElement || document.body : undefined}>
          <Dialog.Overlay className="fixed inset-0 z-[10000] bg-black/65"/>
          <Dialog.Content role="alertdialog" className="fixed left-1/2 top-1/2 z-[10001] w-[calc(100%-24px)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[#394252] bg-[#10151d] p-4 shadow-xl outline-none"
            onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()}>
            <Dialog.Title className="text-base font-bold text-white">Clear all MV timeline clips?</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-[#aab5c4]">Remove all {timelineClips.length} clips from the MV timeline? Your uploaded media and lyrics will remain available.</Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={closeClearClips} autoFocus
                className="rounded border border-[#394252] px-4 py-2 text-sm text-white hover:bg-[#26303c]">Cancel</button>
              <button type="button" onClick={() => {
                recordSnapshot();
                setTimelineClips([]);
                setSelectedClipId(null);
                commitTimeline();
                closeClearClips();
              }} className="rounded bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500">
                Clear all clips
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
