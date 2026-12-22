import { clampMVVolume } from '../lib/mvAudioMix';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { saveMVAssetToStorage, removeMVAssetFromStorage, loadMVAssetsFromStorage, clearMVAssetsFromStorage } from '../lib/storage';
import { useStore } from './useStore';
import { globalHistory } from '../lib/globalHistory';
import { getClipSpeed, retimeClips } from '../lib/clipSpeed';
import type { MVClipLook } from '../lib/mvClipLook';
import type { MVTransitionType } from '../lib/mvTransitions';
import type { MVOverlayItem } from '../lib/mvOverlays';
const MV_STORAGE_KEY = 'mv-studio-storage';
let mvProjectDeleteEpoch = 0;
export function invalidateMVAssetHydration(){mvProjectDeleteEpoch++;}

/** Upgrade existing session projects once, before Zustand rehydrates local data. */
function debouncedStorage(target: Storage, delay = 600): Storage {
  const pending = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    for (const [key, value] of pending) {
      try { target.setItem(key, value); } catch (error) { console.warn('[MVStore] Could not save project:', error); }
    }
    pending.clear();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  }
  return {
    get length() { return target.length; },
    key: (index: number) => target.key(index),
    clear: () => { pending.clear(); target.clear(); },
    getItem: (key: string) => pending.has(key) ? pending.get(key)! : target.getItem(key),
    removeItem: (key: string) => { pending.delete(key); target.removeItem(key); },
    setItem: (key: string, value: string) => {
      pending.set(key, value);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, delay);
    }
  } as Storage;
}
let persistentMVStorage: Storage | null = null;
function getPersistentMVStorage(): Storage {
  if (persistentMVStorage) return persistentMVStorage;
  const permanent = window.localStorage;
  try {
    const previous = window.sessionStorage.getItem(MV_STORAGE_KEY);
    if (previous && !permanent.getItem(MV_STORAGE_KEY)) {
      permanent.setItem(MV_STORAGE_KEY, previous);
    }
    // Legacy copy is safe to discard only after permanent storage exists.
    if (previous && permanent.getItem(MV_STORAGE_KEY)) {
      window.sessionStorage.removeItem(MV_STORAGE_KEY);
    }
  } catch (error) {
    console.warn('[MVStore] Could not migrate previous session:', error);
  }
  persistentMVStorage = debouncedStorage(permanent);
  return persistentMVStorage;
}


export interface MediaAsset {
  id: string;
  file?: File;
  url: string; // Object URL or direct HTTP URL
  name: string;
  type: 'video' | 'image' | 'vinyl-lyrics' | 'visualizer';
  duration: number; // in seconds (for images, default e.g. 10s)
  thumbnail: string; // data URL or thumbnail image URL
  isStock?: boolean;
  sourceType?: 'local' | 'url' | 'stock' | 'generated';
  motionScore?: number;
  brightness?: number;
  tags?: string[];
  status: 'pending' | 'analyzing' | 'ready' | 'error';
}

export interface TimelineClip extends MVClipLook {
  id: string;
  assetId: string;
  startTime: number; // Start time on timeline
  endTime: number;   // End time on timeline
  trimStart: number; // Start trim within media asset
  trimEnd: number;   // End trim within media asset
  /** Source seconds played per timeline second; omitted means normal speed. */
  speed?: number;
  audioMuted?: boolean;
  audioVolume?: number;
  locked?: boolean;
  /** Tracks whether this clip was generated or explicitly placed by a user. */
  editOrigin?: 'auto' | 'manual';
  /** Set automatically after a real user edit; protects an auto clip on re-run. */
  manuallyEdited?: boolean;
  /** Only a deliberate per-clip transition change overrides the global Auto Edit transition. */
  transitionManuallyEdited?: boolean;
  fit?: 'cover' | 'contain';
  zoom?: number;
  heightScale?: number;
  offsetX?: number;
  offsetY?: number;
  type?: 'video' | 'image' | 'vinyl-lyrics' | 'visualizer';
  effect?: 'ken-burns-in' | 'ken-burns-out' | 'pan-left' | 'pan-right' | 'pan-up' | 'pan-down' | 'none';
  transition?: MVTransitionType;
  transitionDuration?: number;
}

// A single non-overlapping video lane. All edits pass through these guards so
// pointer drags, keyboard trims and context-menu actions behave identically.
const MIN_CLIP_SECONDS = 0.1;
const roundTime = (time: number) => Math.round(time * 100) / 100;
const placed = (clips: TimelineClip[]) => [...clips].sort((a, b) => a.startTime - b.startTime);

/** Only clips explicitly marked as generated are replaceable. Older
 * projects have no edit history, so protect their clips by default. */
export function isAutoManagedClip(clip: TimelineClip): boolean {
  return !clip.locked && !clip.manuallyEdited && clip.editOrigin === 'auto';
}

/** Insert at the requested time, pushing only the *new* clip forward
 * until it fits. Existing timeline content is never moved or overwritten. */
function findNonOverlappingStart(clips: TimelineClip[], requested: number, duration: number): number {
  let start = Math.max(0, Number.isFinite(requested) ? requested : 0);
  for (const other of placed(clips)) {
    if (start + duration <= other.startTime + 0.0001) break;
    if (start < other.endTime - 0.0001 && start + duration > other.startTime + 0.0001) {
      start = other.endTime;
    }
  }
  return roundTime(start);
}

function cloneTimelineClip(clip: TimelineClip, startTime: number): TimelineClip {
  const duration = Math.max(MIN_CLIP_SECONDS, clip.endTime - clip.startTime);
  return {
    ...clip,
    id: `clip-copy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    startTime: roundTime(startTime),
    endTime: roundTime(startTime + duration),
    editOrigin: 'manual',
    manuallyEdited: true,
    locked: false
  };
}

function sameClipProperties(a: TimelineClip, b: TimelineClip): boolean {
  return Object.keys(b).every(key =>
    a[key as keyof TimelineClip] === b[key as keyof TimelineClip]);
}
function avoidClipCollision(current: TimelineClip, proposed: TimelineClip, others: TimelineClip[]): TimelineClip {
  const neighbors = placed(others.filter(c => c.id !== current.id));
  const duration = current.endTime - current.startTime;
  const moving = proposed.startTime !== current.startTime && proposed.endTime !== current.endTime;
  let start = Math.max(0, Number.isFinite(proposed.startTime) ? proposed.startTime : current.startTime);
  let end = Number.isFinite(proposed.endTime) ? proposed.endTime : current.endTime;
  if (moving) {
    // Find the nearest free interval large enough for the entire clip.
    const requested = start;
    const openings: number[] = [];
    let previousEnd = 0;
    for (const next of neighbors) {
      if (next.startTime - previousEnd >= duration - 1e-6) {
        openings.push(Math.max(previousEnd, Math.min(requested, next.startTime - duration)));
      }
      previousEnd = Math.max(previousEnd, next.endTime);
    }
    openings.push(Math.max(previousEnd, requested));
    start = openings.reduce((best, candidate) =>
      Math.abs(candidate - requested) < Math.abs(best - requested) ? candidate : best, openings[0]);
    end = start + duration;
  } else {
    // Trimming clamps to the immediate neighbor; never overwrites it.
    const left = neighbors.filter(c => c.endTime <= current.startTime + 1e-6).at(-1);
    const right = neighbors.find(c => c.startTime >= current.endTime - 1e-6);
    const leftLimit = left?.endTime ?? 0;
    const rightLimit = right?.startTime ?? Infinity;
    start = Math.max(leftLimit, Math.min(start, current.endTime - MIN_CLIP_SECONDS));
    end = Math.min(rightLimit, Math.max(end, start + MIN_CLIP_SECONDS));
    if (end - start < MIN_CLIP_SECONDS - 1e-6) return current;
  }
  const shiftedIn = start - current.startTime;
  const speed = getClipSpeed(current);
  // Derive source trims from the *clamped* timeline edges, not the raw drag
  // proposal. Otherwise dragging into a neighbor silently loses source frames.
  const newTrimStart = proposed.startTime !== current.startTime
    ? Math.max(0, current.trimStart + shiftedIn * speed) : proposed.trimStart;
  const newTrimEnd = proposed.endTime !== current.endTime
    ? current.trimEnd + (end - current.endTime) * speed : proposed.trimEnd;
  return {
    ...proposed, startTime: roundTime(start), endTime: roundTime(end),
    trimStart: moving ? current.trimStart : roundTime(newTrimStart),
    trimEnd: moving ? current.trimEnd : roundTime(Math.max(newTrimStart + MIN_CLIP_SECONDS * speed, newTrimEnd)),
  };
}

export interface TimelineText {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  words?: { word: string; start: number; end: number }[];
  isEstimated?: boolean;
}

export interface SongAnalysis {
  bpm: number;
  key: string;
  language: string;
  sections: { title: string; startTime: number; endTime: number }[];
}

export type ACEEngine = 'ace-step-local' | 'ace-step-cloud';
export type ACEProvider = 'local' | 'huggingface';

export interface GeneratedTrack {
  id: string;
  title: string;
  prompt: string;
  lyrics?: string;
  duration: number;
  audioUrl: string;
  createdAt: number;
  tags: string[];
  model: string;
  coverUrl: string;
  isLiked?: boolean;
  engine?: ACEEngine;
  provider?: ACEProvider;
  sourceUrl?: string;
  format?: string;
  generationId?: string;
}

export interface MVProjectState {
  // Engine Connection & Selection
  localEngineConnected: boolean;
  selectedAiEngine: ACEEngine;
  setSelectedAiEngine: (engine: ACEEngine) => void;
  
  // Settings & Edit Parameters
  style: string;
  pacing: string;
  beatSync: string;
  captionLineCount: 1 | 2 | 5;
  editSeed: number;
  geminiKey: string;
  useGemini: boolean;

  // Media Library
  videoAssets: MediaAsset[];
  stockFolder: string;
  mediaSourceFilter: 'all' | 'my-clips' | 'stock';
  
  // Analysis & Captions
  songAnalysis: SongAnalysis | null;
  wordTimings: TimelineText[];

  // Timeline
  timelineClips: TimelineClip[];
  selectedClipId: string | null;
  visTrackVisible: boolean;
  lyrTrackVisible: boolean;
  setVisTrackVisible: (visible:boolean)=>void;
  setLyrTrackVisible: (visible:boolean)=>void;
  soundtrackMuted:boolean;
  soundtrackVolume:number;
  showSoundtrackWaveform:boolean;
  setSoundtrackMuted:(muted:boolean)=>void;
  setSoundtrackVolume:(volume:number)=>void;
  setShowSoundtrackWaveform:(visible:boolean)=>void;
  soundtrackSpeed: number;
  setSoundtrackSpeed: (speed: number) => void;
  autoTransitions: boolean;
  defaultTransition: NonNullable<TimelineClip['transition']>;
  transitionDuration: number;
  setAutoTransitions: (enabled: boolean) => void;
  setDefaultTransition: (value: NonNullable<TimelineClip['transition']>) => void;
  setTransitionDuration: (seconds: number) => void;
  
  // AI Music Generation
  aiMusicPrompt: string;
  aiMusicLyrics: string;
  aiMusicDuration: number;
  aiMusicStatus: 'idle' | 'generating' | 'ready' | 'error';
  aiMusicStatusText: string;
  aiMusicResultUrl: string | null;
  aiMusicError: string | null;
  generatedTracks: GeneratedTrack[];

  // Actions
  setLocalEngineConnected: (connected: boolean) => void;
  setAiMusicPrompt: (prompt: string) => void;
  setAiMusicLyrics: (lyrics: string) => void;
  setAiMusicDuration: (duration: number) => void;
  setAiMusicStatus: (status: 'idle' | 'generating' | 'ready' | 'error', text?: string) => void;
  setAiMusicResultUrl: (url: string | null) => void;
  setAiMusicError: (error: string | null) => void;
  addGeneratedTrack: (track: GeneratedTrack) => void;
  toggleLikeGeneratedTrack: (id: string) => void;
  deleteGeneratedTrack: (id: string) => void;
  updateGeneratedTrackCover: (id: string, coverUrl: string) => void;
  setStyle: (style: string) => void;
  setPacing: (pacing: string) => void;
  setBeatSync: (beatSync: string) => void;
  setCaptionLineCount: (count: 1 | 2 | 5) => void;
  setEditSeed: (seed: number) => void;
  setGeminiKey: (key: string) => void;
  setUseGemini: (use: boolean) => void;
  setStockFolder: (folder: string) => void;
  setMediaSourceFilter: (filter: 'all' | 'my-clips' | 'stock') => void;
  setSelectedClipId: (id: string | null) => void;

  addVideoAsset: (asset: MediaAsset) => void;
  updateVideoAsset: (id: string, updates: Partial<MediaAsset>) => void;
  removeVideoAsset: (id: string) => void;
  rehydrateMVAssets: () => Promise<void>;
  clearSavedMVProject: () => Promise<void>;

  setSongAnalysis: (analysis: SongAnalysis | null) => void;
  setWordTimings: (timings: TimelineText[]) => void;

  setTimelineClips: (clips: TimelineClip[]) => void;
  applyAutoEditClips: (clips: TimelineClip[]) => number;
  addGapFillClips: (clips: TimelineClip[]) => number;
  addTimelineClip: (clip: TimelineClip) => void;
  updateTimelineClip: (id: string, updates: Partial<TimelineClip>) => void;
  setClipSpeed: (id: string, speed: number) => { applied: boolean; error?: string };
  toggleLockClip: (id: string) => void;
  setClipAutoManaged: (id: string, enabled: boolean) => void;
  removeTimelineClip: (id: string) => void;
  duplicateTimelineClip: (id: string) => void;
  copiedTimelineClip: TimelineClip | null;
  copyTimelineClip: (id: string) => void;
  pasteTimelineClip: (atTime: number) => void;
  splitTimelineClip: (id: string, splitTime: number) => void;
  /** Remove several clips as one edit. With ripple, later clips close the gap. */
  removeTimelineClips: (ids: string[], ripple?: boolean) => number;
  /** Trim the part of a clip before ('left') or after ('right') the playhead. */
  trimClipAtPlayhead: (id: string, side: 'left' | 'right', time: number, ripple?: boolean) => boolean;
  closeTimelineGaps: () => void;
  /** Main track closes gaps automatically after delete and trim. */
  magneticTimeline: boolean;
  setMagneticTimeline: (enabled: boolean) => void;
  // Overlay track: titles, pictures and picture-in-picture video
  overlayItems: MVOverlayItem[];
  selectedOverlayId: string | null;
  setSelectedOverlayId: (id: string | null) => void;
  addOverlayItem: (item: MVOverlayItem) => void;
  updateOverlayItem: (id: string, updates: Partial<MVOverlayItem>) => void;
  removeOverlayItem: (id: string) => void;
  setOverlayItems: (items: MVOverlayItem[]) => void;
  timelineHistory: TimelineClip[][];
  historyIndex: number;
  commitTimeline: () => void;
  undo: () => void;
  redo: () => void;
}

export const useMVStore = create<MVProjectState>()(persist((set) => ({
  localEngineConnected: false,
  selectedAiEngine: 'ace-step-cloud',
  setSelectedAiEngine: (selectedAiEngine) => set({ selectedAiEngine }),
  style: 'Cinematic',
  pacing: 'Balanced',
  beatSync: 'Strong',
  captionLineCount: 2,
  editSeed: 42,
  geminiKey: '',
  useGemini: false,

  videoAssets: [],
  stockFolder: '',
  mediaSourceFilter: 'all',
  
  songAnalysis: null,
  wordTimings: [],
  timelineClips: [],
  selectedClipId: null,
  visTrackVisible:true, lyrTrackVisible:true,
  setVisTrackVisible:visTrackVisible=>set({visTrackVisible}),
  setLyrTrackVisible:lyrTrackVisible=>set({lyrTrackVisible}),
  soundtrackMuted:false,soundtrackVolume:1,showSoundtrackWaveform:true,
  setSoundtrackMuted:soundtrackMuted=>set({soundtrackMuted}),
  setSoundtrackVolume:value=>set({soundtrackVolume:clampMVVolume(value)}),
  setShowSoundtrackWaveform:showSoundtrackWaveform=>set({showSoundtrackWaveform}),
  soundtrackSpeed: 1,
  setSoundtrackSpeed: (soundtrackSpeed) => set({ soundtrackSpeed: Number.isFinite(soundtrackSpeed)
    ? Math.max(0.1, Math.min(8, Math.round(soundtrackSpeed * 100) / 100)) : 1 }),
  autoTransitions: true,
  defaultTransition: 'crossfade',
  transitionDuration: 0.5,
  setAutoTransitions: (autoTransitions) => set({ autoTransitions }),
  setDefaultTransition: (defaultTransition) => set({ defaultTransition }),
  setTransitionDuration: (seconds) => set({ transitionDuration: Math.max(0.1, Math.min(2, seconds)) }),

  aiMusicPrompt: 'Upbeat electronic synthwave pop track with heavy bass drop and vocoder lead',
  aiMusicLyrics: '',
  aiMusicDuration: 30,
  aiMusicStatus: 'idle',
  aiMusicStatusText: 'READY',
  aiMusicResultUrl: null,
  aiMusicError: null,
  generatedTracks: [
    {
      id: 'demo-track-1',
      title: 'Neon Seoul Nights x Joelizer',
      prompt: 'Dreamy Y2K K-pop synthwave, soft feminine lead vocals, airy layered harmonies, catchy synth lead',
      lyrics: '[Verse]\nMidnight lights in the city rain\nReflections dancing on the window pane\n[Chorus]\nNeon Seoul Nights calling my name\nWe never will be the same',
      duration: 30,
      audioUrl: 'https://cdn.pixabay.com/download/audio/2022/05/27/audio_1808fbf07a.mp3?filename=lofi-study-112191.mp3',
      createdAt: Date.now() - 3600000,
      tags: ['K-Pop', 'Synthwave', 'Vocal'],
      model: 'ACE-Step v1.5',
      coverUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=600&q=80',
      isLiked: true
    },
    {
      id: 'demo-track-2',
      title: 'Cyberpunk Drive',
      prompt: 'High energy 80s synthwave with heavy bass drop, arpeggiator synths, retro drums',
      duration: 30,
      audioUrl: 'https://cdn.pixabay.com/download/audio/2022/03/15/audio_c8c8a73467.mp3?filename=synthwave-80s-110045.mp3',
      createdAt: Date.now() - 7200000,
      tags: ['Synthwave', 'Instrumental'],
      model: 'ACE-Step v1.5',
      coverUrl: 'https://images.unsplash.com/photo-1508700115892-45ecd05ae2ad?auto=format&fit=crop&w=600&q=80',
      isLiked: false
    }
  ],

  setLocalEngineConnected: (connected) => set({ localEngineConnected: connected }),
  setAiMusicPrompt: (aiMusicPrompt) => set({ aiMusicPrompt }),
  setAiMusicLyrics: (aiMusicLyrics) => set({ aiMusicLyrics }),
  setAiMusicDuration: (aiMusicDuration) => set({ aiMusicDuration }),
  setAiMusicStatus: (status, text) => set({
    aiMusicStatus: status,
    aiMusicStatusText: text || (status === 'generating' ? 'GENERATING' : status === 'ready' ? 'READY' : status === 'error' ? 'ERROR' : 'IDLE')
  }),
  setAiMusicResultUrl: (aiMusicResultUrl) => set({ aiMusicResultUrl }),
  setAiMusicError: (aiMusicError) => set({ aiMusicError }),
  addGeneratedTrack: (track) => set((state) => ({ generatedTracks: [track, ...state.generatedTracks] })),
  toggleLikeGeneratedTrack: (id) => set((state) => ({
    generatedTracks: state.generatedTracks.map(t => t.id === id ? { ...t, isLiked: !t.isLiked } : t)
  })),
  deleteGeneratedTrack: (id) => set((state) => ({
    generatedTracks: state.generatedTracks.filter(t => t.id !== id)
  })),
  updateGeneratedTrackCover: (id, coverUrl) => set((state) => {
    const updated = state.generatedTracks.map(t => t.id === id ? { ...t, coverUrl } : t);
    
    // Sync with active track in main store if matching
    const mainState = useStore.getState();
    const currentTrack = mainState.tracks[mainState.currentTrackIndex];
    const targetTrack = state.generatedTracks.find(t => t.id === id);
    if (currentTrack && targetTrack && (currentTrack.url === targetTrack.audioUrl || currentTrack.id === targetTrack.id)) {
      mainState.updateCurrentTrackCover(coverUrl);
    }

    return { generatedTracks: updated };
  }),
  setStyle: (style) => set({ style }),
  setPacing: (pacing) => set({ pacing }),
  setBeatSync: (beatSync) => set({ beatSync }),
  setCaptionLineCount: (captionLineCount) => set({ captionLineCount }),
  setEditSeed: (editSeed) => set({ editSeed }),
  setGeminiKey: (geminiKey) => set({ geminiKey }),
  setUseGemini: (useGemini) => set({ useGemini }),
  setStockFolder: (stockFolder) => set({ stockFolder }),
  setMediaSourceFilter: (mediaSourceFilter) => set({ mediaSourceFilter }),
  copiedTimelineClip: null,
  timelineHistory: [[]],
  historyIndex: 0,
  commitTimeline: () => {
    globalHistory.recordSnapshot('Timeline Edit');
    set((state) => {
      const newHistory = state.timelineHistory.slice(0, state.historyIndex + 1);
      newHistory.push([...state.timelineClips]);
      if (newHistory.length > 50) newHistory.shift();
      return { timelineHistory: newHistory, historyIndex: newHistory.length - 1 };
    });
  },
  undo: () => {
    const undone = globalHistory.undo();
    if (!undone) {
      set((state) => {
        if (state.historyIndex > 0) {
          const newIndex = state.historyIndex - 1;
          return { historyIndex: newIndex, timelineClips: state.timelineHistory[newIndex] };
        }
        return state;
      });
    }
  },
  redo: () => {
    const redone = globalHistory.redo();
    if (!redone) {
      set((state) => {
        if (state.historyIndex < state.timelineHistory.length - 1) {
          const newIndex = state.historyIndex + 1;
          return { historyIndex: newIndex, timelineClips: state.timelineHistory[newIndex] };
        }
        return state;
      });
    }
  },
  setSelectedClipId: (selectedClipId) => set(selectedClipId ? { selectedClipId, selectedOverlayId: null } : { selectedClipId }),

  addVideoAsset: (asset) => {
    saveMVAssetToStorage({
      id: asset.id,
      blob: asset.file,
      url: asset.url,
      name: asset.name,
      type: asset.type,
      duration: asset.duration,
      thumbnail: asset.thumbnail,
      isStock: asset.isStock,
      sourceType: asset.sourceType
    });
    set((s) => ({ videoAssets: [...s.videoAssets, asset] }));
  },
  updateVideoAsset: (id, updates) => set((s) => ({
    videoAssets: s.videoAssets.map((v) => v.id === id ? { ...v, ...updates } : v)
  })),
  removeVideoAsset: (id) => {
    removeMVAssetFromStorage(id);
    set((s) => ({
      videoAssets: s.videoAssets.filter((v) => v.id !== id),
      timelineClips: s.timelineClips.filter((c) => c.assetId !== id),
      overlayItems: s.overlayItems.filter((item) => item.assetId !== id)
    }));
  },
  rehydrateMVAssets: async () => {
    const epoch = mvProjectDeleteEpoch;
    const storedAssets = await loadMVAssetsFromStorage();
    if (epoch !== mvProjectDeleteEpoch) return;
    if (storedAssets && storedAssets.length > 0) {
      const restoredAssets: MediaAsset[] = storedAssets.map(sa => {
        let finalUrl = sa.url;
        if (sa.blob && sa.blob instanceof Blob) {
          finalUrl = URL.createObjectURL(sa.blob);
        }
        return {
          id: sa.id,
          file: sa.blob instanceof File ? sa.blob : undefined,
          url: finalUrl,
          name: sa.name,
          type: sa.type,
          duration: sa.duration,
          thumbnail: sa.thumbnail || finalUrl,
          isStock: sa.isStock,
          sourceType: sa.sourceType || 'local',
          status: 'ready'
        };
      });

      set((s) => {
        const existingIds = new Set(s.videoAssets.map(a => a.id));
        const newUnique = restoredAssets.filter(a => !existingIds.has(a.id));
        return { videoAssets: [...s.videoAssets, ...newUnique] };
      });
    }
  },

  clearSavedMVProject: async () => {
    mvProjectDeleteEpoch++;
    // Clear durable media before wiping the timeline, so errors do not leave
    // the user believing their saved footage has been removed.
    await clearMVAssetsFromStorage();
    const assets = useMVStore.getState().videoAssets;
    for (const asset of assets) {
      if (asset.url.startsWith('blob:')) {
        try { URL.revokeObjectURL(asset.url); } catch {}
      }
    }
    set({
      videoAssets: [],
      timelineClips: [],
      overlayItems: [],
      selectedOverlayId: null,
      selectedClipId: null,
      copiedTimelineClip: null,
      timelineHistory: [[]],
      historyIndex: 0,
      songAnalysis: null,
      wordTimings: [],
      mediaSourceFilter: 'all',
      visTrackVisible:true,lyrTrackVisible:true,soundtrackMuted:false,soundtrackVolume:1,showSoundtrackWaveform:true,
      soundtrackSpeed: 1,
      style: 'Cinematic',
      pacing: 'Balanced',
      beatSync: 'Strong',
      captionLineCount: 2,
      editSeed: 42,
      autoTransitions: true,
      defaultTransition: 'crossfade',
      transitionDuration: 0.5
    });
    globalHistory.resetAfterProjectDeletion();
    if(typeof window!=='undefined')window.dispatchEvent(new Event('mv-workspace-cleared'));
    try { window.sessionStorage.removeItem(MV_STORAGE_KEY); } catch {}
  },

  setSongAnalysis: (songAnalysis) => set({ songAnalysis }),
  setWordTimings: (wordTimings) => set({ wordTimings }),

  setTimelineClips: (timelineClips) => set({ timelineClips: placed(timelineClips).reduce<TimelineClip[]>((result, clip) => {
    const previous = result[result.length - 1];
    const start = Math.max(0, previous ? Math.max(clip.startTime, previous.endTime) : clip.startTime);
    return [...result, { ...clip, startTime: roundTime(start), endTime: roundTime(start + Math.max(MIN_CLIP_SECONDS, clip.endTime - clip.startTime)) }];
  }, []) }),
  // Re-Run Auto Edit: preserve EVERY manually placed, edited or locked clip
  // unchanged. Swap only system-managed clips, with a final collision guard.
  applyAutoEditClips: (clips) => {
    let inserted = 0;
    set(state => {
      const preserved = state.timelineClips.filter(c => !isAutoManagedClip(c));
      const preservedIds = new Set(preserved.map(c => c.id));
      const result = [...preserved];
      for (const clip of placed(clips)) {
        if (preservedIds.has(clip.id) || !Number.isFinite(clip.startTime) ||
            !Number.isFinite(clip.endTime) || clip.endTime - clip.startTime < MIN_CLIP_SECONDS - 0.0001 ||
            clip.startTime < 0) continue;
        if (result.some(other => clip.startTime < other.endTime - 0.0001 &&
          clip.endTime > other.startTime + 0.0001)) continue;
        result.push({ ...clip, editOrigin: 'auto', manuallyEdited: false, transitionManuallyEdited: false });
        inserted++;
      }
      return { timelineClips: placed(result) };
    });
    return inserted;
  },
  // This action never touches pre-existing clips. Reject any generated piece
  // that would overlap an occupied interval or another accepted fill piece.
  addGapFillClips: (clips) => {
    let inserted = 0;
    set(state => {
      const result = [...state.timelineClips];
      const knownIds = new Set(result.map(c => c.id));
      for (const clip of [...clips].sort((a, b) => a.startTime - b.startTime)) {
        if (knownIds.has(clip.id) || !Number.isFinite(clip.startTime) ||
          !Number.isFinite(clip.endTime) || clip.startTime < 0 ||
          clip.endTime - clip.startTime < MIN_CLIP_SECONDS - 0.0001) continue;
        const collides = result.some(existing =>
          clip.startTime < existing.endTime - 0.0001 &&
          clip.endTime > existing.startTime + 0.0001);
        if (collides) continue;
        result.push({ ...clip, editOrigin: 'auto', manuallyEdited: false, transitionManuallyEdited: false });
        knownIds.add(clip.id);
        inserted++;
      }
      return inserted ? { timelineClips: placed(result) } : state;
    });
    return inserted;
  },
  addTimelineClip: (newClip) => set((s) => {
    const clipDur = Math.max(0.5, newClip.endTime - newClip.startTime);
    let start = newClip.startTime;

    // Overlap avoidance: snap start time to after any overlapping clip
    const sorted = [...s.timelineClips].sort((a, b) => a.startTime - b.startTime);
    for (const existing of sorted) {
      if (start < existing.endTime && start + clipDur > existing.startTime) {
        start = existing.endTime;
      }
    }

    const adjustedClip: TimelineClip = {
      ...newClip,
      editOrigin: newClip.editOrigin ?? 'manual',
      manuallyEdited: newClip.manuallyEdited ?? false,
      transitionManuallyEdited: newClip.transitionManuallyEdited ?? (newClip.editOrigin !== 'auto' && newClip.transition !== undefined),
      startTime: Number(start.toFixed(2)),
      endTime: Number((start + clipDur).toFixed(2))
    };

    return {
      timelineClips: [...s.timelineClips, adjustedClip],
      selectedClipId: adjustedClip.id
    };
  }),
  updateTimelineClip: (id, updates) => set((s) => ({
    timelineClips: s.timelineClips.map((c) => {
      if (c.id !== id || c.locked) return c;
      const edited = avoidClipCollision(c, { ...c, ...updates }, s.timelineClips);
      // A click without movement must not turn an auto clip into a manual edit.
      if (sameClipProperties(c, edited)) return c;
      return { ...edited, manuallyEdited: true, editOrigin: 'manual',
        transitionManuallyEdited: c.transitionManuallyEdited || updates.transitionManuallyEdited === true ||
          (updates.transition !== undefined && updates.transition !== c.transition) };
    })
  })),
  setClipSpeed: (id, speed) => {
    let result: { applied: boolean; error?: string } = { applied: false };
    set((state) => {
      const retimed = retimeClips(state.timelineClips, id, speed, MIN_CLIP_SECONDS);
      result = { applied: retimed.applied, error: retimed.error };
      if (!retimed.applied) return state;
      return { timelineClips: retimed.clips.map(c => c.id === id
        ? { ...c, editOrigin: 'manual', manuallyEdited: true } : c) };
    });
    return result;
  },
  setClipAutoManaged: (id, enabled) => set((s) => ({
    timelineClips: s.timelineClips.map(c => c.id === id
      ? { ...c, editOrigin: enabled ? 'auto' : 'manual', manuallyEdited: !enabled }
      : c)
  })),
  toggleLockClip: (id) => set((s) => ({
    timelineClips: s.timelineClips.map((c) => c.id === id
      ? { ...c, locked: !c.locked, editOrigin: 'manual', manuallyEdited: true } : c)
  })),
  removeTimelineClip: (id) => set((s) => ({
    timelineClips: s.timelineClips.filter((c) => c.id !== id),
    selectedClipId: s.selectedClipId === id ? null : s.selectedClipId
  })),
  copyTimelineClip: (id) => set(state => {
    const clip = state.timelineClips.find(c => c.id === id);
    return clip ? { copiedTimelineClip: { ...clip } } : state;
  }),
  pasteTimelineClip: (atTime) => set(state => {
    const source = state.copiedTimelineClip;
    if (!source) return state;
    const duration = Math.max(MIN_CLIP_SECONDS, source.endTime - source.startTime);
    const requested = Math.max(0, atTime);
    const start = findNonOverlappingStart(state.timelineClips, requested, duration);
    const inserted = cloneTimelineClip(source, start);
    return { timelineClips: placed([...state.timelineClips, inserted]), selectedClipId: inserted.id };
  }),
  removeTimelineClips: (ids, ripple) => {
    let removed = 0;
    set(state => {
      const doomed = state.timelineClips.filter(c => ids.includes(c.id) && !c.locked);
      removed = doomed.length;
      if (!removed) return state;
      const gone = new Set(doomed.map(c => c.id));
      const kept = placed(state.timelineClips.filter(c => !gone.has(c.id)));
      const useRipple = ripple ?? state.magneticTimeline;
      if (!useRipple) return { timelineClips: kept, selectedClipId: gone.has(state.selectedClipId ?? '') ? null : state.selectedClipId };
      let previousEnd = 0;
      const closed = kept.map(clip => {
        if (clip.locked) { previousEnd = Math.max(previousEnd, clip.endTime); return clip; }
        const shift = doomed.filter(d => d.endTime <= clip.startTime + 1e-6)
          .reduce((sum, d) => sum + (d.endTime - d.startTime), 0);
        const start = roundTime(Math.max(previousEnd, clip.startTime - shift));
        const moved = start === clip.startTime ? clip
          : { ...clip, startTime: start, endTime: roundTime(start + (clip.endTime - clip.startTime)) };
        previousEnd = moved.endTime;
        return moved;
      });
      return { timelineClips: closed, selectedClipId: gone.has(state.selectedClipId ?? '') ? null : state.selectedClipId };
    });
    return removed;
  },
  trimClipAtPlayhead: (id, side, time, ripple) => {
    let applied = false;
    set(state => {
      const clip = state.timelineClips.find(c => c.id === id);
      if (!clip || clip.locked || time <= clip.startTime + MIN_CLIP_SECONDS || time >= clip.endTime - MIN_CLIP_SECONDS) return state;
      applied = true;
      const speed = getClipSpeed(clip);
      const useRipple = ripple ?? state.magneticTimeline;
      const cut = roundTime(side === 'left' ? time - clip.startTime : clip.endTime - time);
      const trimmed: TimelineClip = side === 'left'
        ? { ...clip, trimStart: roundTime(clip.trimStart + (time - clip.startTime) * speed),
            startTime: useRipple ? clip.startTime : roundTime(time),
            endTime: useRipple ? roundTime(clip.endTime - cut) : clip.endTime,
            editOrigin: 'manual', manuallyEdited: true }
        : { ...clip, endTime: roundTime(time), trimEnd: roundTime(clip.trimStart + (time - clip.startTime) * speed),
            editOrigin: 'manual', manuallyEdited: true };
      let blocked = false;
      const clips = placed(state.timelineClips).map(c => {
        if (c.id === id) return trimmed;
        if (!useRipple || blocked || c.startTime < clip.endTime - 1e-6) return c;
        if (c.locked) { blocked = true; return c; }
        return { ...c, startTime: roundTime(c.startTime - cut), endTime: roundTime(c.endTime - cut) };
      });
      return { timelineClips: clips };
    });
    return applied;
  },
  closeTimelineGaps: () => set(state => {
    let previousEnd = 0;
    return { timelineClips: placed(state.timelineClips).map(clip => {
      if (clip.locked) { previousEnd = Math.max(previousEnd, clip.endTime); return clip; }
      const start = roundTime(previousEnd);
      const moved = clip.startTime <= start + 1e-6 ? clip
        : { ...clip, startTime: start, endTime: roundTime(start + (clip.endTime - clip.startTime)) };
      previousEnd = moved.endTime;
      return moved;
    }) };
  }),
  magneticTimeline: false,
  setMagneticTimeline: (magneticTimeline) => set({ magneticTimeline }),
  overlayItems: [],
  selectedOverlayId: null,
  setSelectedOverlayId: (selectedOverlayId) => set({ selectedOverlayId }),
  addOverlayItem: (item) => set(state => ({ overlayItems: [...state.overlayItems, item], selectedOverlayId: item.id, selectedClipId: null })),
  updateOverlayItem: (id, updates) => set(state => ({
    overlayItems: state.overlayItems.map(item => {
      if (item.id !== id || (item.locked && updates.locked === undefined)) return item;
      const next = { ...item, ...updates };
      next.startTime = Math.max(0, roundTime(next.startTime));
      next.endTime = Math.max(next.startTime + MIN_CLIP_SECONDS, roundTime(next.endTime));
      return next;
    })
  })),
  removeOverlayItem: (id) => set(state => ({
    overlayItems: state.overlayItems.filter(item => item.id !== id),
    selectedOverlayId: state.selectedOverlayId === id ? null : state.selectedOverlayId
  })),
  setOverlayItems: (overlayItems) => set({ overlayItems }),
  duplicateTimelineClip: (id) => set(state => {
    const clip = state.timelineClips.find(c => c.id === id);
    if (!clip) return state;
    const duration = Math.max(MIN_CLIP_SECONDS, clip.endTime - clip.startTime);
    const start = findNonOverlappingStart(state.timelineClips, clip.endTime, duration);
    const duplicated = cloneTimelineClip(clip, start);
    return { timelineClips: placed([...state.timelineClips, duplicated]), selectedClipId: duplicated.id };
  }),
  splitTimelineClip: (id, splitTime) => set((s) => {
    const clipIndex = s.timelineClips.findIndex(c => c.id === id);
    if (clipIndex === -1) return s;
    const clip = s.timelineClips[clipIndex];
    if (clip.locked || splitTime <= clip.startTime + 0.1 || splitTime >= clip.endTime - 0.1) return s;

    const splitOffset = (splitTime - clip.startTime) * getClipSpeed(clip);
    
    const clip1: TimelineClip = {
      ...clip,
      editOrigin: 'manual',
      manuallyEdited: true,
      endTime: splitTime,
      trimEnd: clip.trimStart + splitOffset
    };

    const clip2: TimelineClip = {
      ...clip,
      id: `clip-split-${Date.now()}`,
      editOrigin: 'manual',
      manuallyEdited: true,
      startTime: splitTime,
      trimStart: clip.trimStart + splitOffset,
      locked: false
    };

    const newClips = [...s.timelineClips];
    newClips.splice(clipIndex, 1, clip1, clip2);

    return { timelineClips: newClips };
  })
}), {
  name: 'mv-studio-storage',
  storage: createJSONStorage(getPersistentMVStorage),
  partialize: (state) => ({
    // Files and blobs live in IndexedDB. Persist only HTTP(S) asset metadata
    // here: object URLs expire after the browser is restarted.
    videoAssets: state.videoAssets.filter(asset => /^https?:\/\//.test(asset.url))
      .map(({ file: _file, ...asset }) => asset),
    timelineClips: state.timelineClips,
    overlayItems: state.overlayItems,
    magneticTimeline: state.magneticTimeline,
    soundtrackSpeed: state.soundtrackSpeed,
    visTrackVisible:state.visTrackVisible,lyrTrackVisible:state.lyrTrackVisible,
    soundtrackMuted:state.soundtrackMuted,soundtrackVolume:state.soundtrackVolume,showSoundtrackWaveform:state.showSoundtrackWaveform,
    autoTransitions: state.autoTransitions,
    defaultTransition: state.defaultTransition,
    transitionDuration: state.transitionDuration,
    style: state.style,
    pacing: state.pacing,
    beatSync: state.beatSync,
    captionLineCount: state.captionLineCount,
    editSeed: state.editSeed,
    mediaSourceFilter: state.mediaSourceFilter,
    songAnalysis: state.songAnalysis,
    wordTimings: state.wordTimings,
    aiMusicPrompt: state.aiMusicPrompt,
    selectedAiEngine: state.selectedAiEngine
  })
}));
