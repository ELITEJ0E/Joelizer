import { create } from 'zustand';
import { useMVStore } from './useMVStore';
import type { ExportResolutionType } from '../types/projectJson';
import { getStreamableAudioUrl } from '../lib/utils';
import { 
  saveAudioToStorage, 
  loadAudioFromStorage, 
  clearAudioFromStorage,
  updateStoredAudioMetadata,
  saveLyricsToStorage, 
  loadLyricsFromStorage 
} from '../lib/storage';

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:5' | '3:4' | '4:3';

export interface VisualizerSettings {
  enabled?: boolean;
  style: 'bars' | 'joelify-bars' | 'joelify-beat' | 'joelify-bottom' | 'spectrum-eq' | 'waveform' | 'radial' | 'particles' | 'kaleidoscope' | 'orb';
  color: string;
  colorMode?: 'fixed' | 'rainbow';
  sensitivity: number;
  smoothing: number;
  segments?: number; // for kaleidoscope, e.g. 6 to 12
  hitResponse: number; // intensity of bass-driven pulse
  glitchIntensity: number; // intensity of chromatic aberration/glitch
  shakeIntensity: number; // intensity of beat-synced shake
  showGrain: boolean; // toggle grain overlay
  showScanlines: boolean; // toggle scanlines overlay
  scale?: number; // visualizer size scale multiplier (default 1.0)
  thickness?: number; // stroke and particle thickness multiplier
  expansion?: number; // outward beat-reactive reach for radial / orb / kaleidoscope
  adaptiveLevel?: boolean; // automatically compensates loud masters without modifying audio
}

export interface BackgroundSettings {
  type: 'color' | 'gradient' | 'image' | 'video';
  value: string;
  blurAlbumArt: boolean;
  blur?: number; // 0 to 30px blur (default 0)
  dim?: number; // 0 to 1 dark overlay opacity (default 0 for cinematic, 0.4 for default)
  brightness?: number; // default 1.0
  contrast?: number; // default 1.0
  saturation?: number; // default 1.0
  vignette?: boolean; // default false
  fit?: 'cover' | 'contain';
}

export interface LyricLine {
  id: string;
  text: string;
  secondaryText?: string; // Optional bilingual translation / second language line
  startTime: number; // in seconds
  endTime: number; // in seconds; ignored while endTimeAuto is enabled
  endTimeAuto?: boolean; // no fixed end: hold until next lyric or song end
  words?: { word: string; start?: number; end?: number; startTime?: number; endTime?: number }[];
}

export interface LyricsSettings {
  lines: LyricLine[];
  font: string;
  color: string;
  backgroundColor?: string;
  animationStyle: 'fade' | 'karaoke' | 'none';
  fadeInDuration?: number; // 0 to 2s, default 0.4s
  fadeOutDuration?: number; // 0 to 2s, default 0.4s
  fadeEasing?: 'linear' | 'smooth' | 'ease';
  position?: 'bottom' | 'center' | 'top';
  showBackgroundBox?: boolean;
  visibleLineCount?: 1 | 2 | 5;
  bilingualEnabled?: boolean;
}

export interface LogoSettings {
  image: string | null;
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  opacity: number;
  size: number; // 0 to 1 scale relative to canvas
}

export interface Layer {
  id: string;
  type: 'background' | 'visualizer' | 'lyrics' | 'logo';
  name: string;
  visible: boolean;
}

export interface Track {
  id: string;
  name: string;
  artist: string;
  url: string;
  duration: number; // in seconds
  albumArt?: string;
  isUserUploaded?: boolean;
  lyrics?: string;
  tags?: string;
  sunoId?: string;
}

export const DEFAULT_SUNO_TRACK: Track = {
  id: 'suno-neon-skies',
  name: 'Neon Skies',
  artist: 'Studio Demo',
  url: '/api/suno-audio/7ee8da7e-0310-4dec-ab00-f8d45f1b2156.m4a',
  duration: 133.6,
  albumArt: 'https://cdn2.suno.ai/image_large_7ee8da7e-0310-4dec-ab00-f8d45f1b2156.jpeg',
  isUserUploaded: false,
  sunoId: '7ee8da7e-0310-4dec-ab00-f8d45f1b2156',
  tags: 'Late-2000s synth-pop, bright electronic plucks, 90 BPM',
  lyrics: `[Verse 1]\nEvery light\nStarts to glow\nWhen the world\nMoves too slow\nLittle sparks\nIn the air\nLike somebody\nLeft them there\n\n[Chorus]\nNeon skies\nTake me home\nWhere the stars\nNever know\nHow to fall\nHow to fade\nThey just shine\nAnyway`
};

interface ProjectState {
  name: string;
  aspectRatio: AspectRatio;
  layers: Layer[];
  visualizerSettings: VisualizerSettings;
  backgroundSettings: BackgroundSettings;
  lyricsSettings: LyricsSettings;
  logoSettings: LogoSettings;
  
  tracks: Track[];
  currentTrackIndex: number;
  audioFile: File | Blob | null;
  audioDuration: number;
  audioUrl: string | null;
  albumArt: string | null;
  
  selectedLayerId: string | null;
  currentTime: number;
  isPlaying: boolean;
  isLooping: boolean;
  lrcPlaybackRate: number;
  
  exportResolutionOverride: ExportResolutionType | null;
  activeTab: 'lrc' | 'lyrics' | 'mv-studio' | 'audio-lab' | 'youtube-audio' | 'daw';

  selectedStudioLineId: string | null;
  studioZoom: number;
  studioScrollOffset: number;
  studioLyricsScrollTop: number;

  exportRangeStart: number;
  exportRangeEnd: number | null;
  waveformPeaks: number[];
  
  // Actions
  setName: (name: string) => void;
  setAspectRatio: (ratio: AspectRatio) => void;
  setActiveTab: (tab: 'lrc' | 'lyrics' | 'mv-studio' | 'audio-lab' | 'youtube-audio' | 'daw') => void;
  setSelectedStudioLineId: (id: string | null | ((prev: string | null) => string | null)) => void;
  setStudioZoom: (zoom: number | ((prev: number) => number)) => void;
  setStudioScrollOffset: (offset: number | ((prev: number) => number)) => void;
  setStudioLyricsScrollTop: (top: number) => void;
  setExportResolutionOverride: (override: ExportResolutionType | null) => void;
  setAudio: (
    file: File | Blob | null,
    url: string,
    duration: number,
    albumArt: string | null,
    meta?: { name?: string; artist?: string; lyrics?: string; tags?: string; sunoId?: string }
  ) => void;
  setAlbumArt: (albumArt: string | null) => void;
  updateCurrentTrackCover: (newCoverUrl: string) => void;
  updateTrackMetadata: (index: number, updates: { name?: string; artist?: string }) => void;
  setSelectedLayerId: (id: string | null) => void;
  
  updateVisualizerSettings: (settings: Partial<VisualizerSettings>) => void;
  updateBackgroundSettings: (settings: Partial<BackgroundSettings>) => void;
  updateLyricsSettings: (settings: Partial<LyricsSettings>) => void;
  updateLogoSettings: (settings: Partial<LogoSettings>) => void;
  updateLayerVisibility: (id: string, visible: boolean) => void;
  reorderLayers: (startIndex: number, endIndex: number) => void;
  resetVisualizerSettings: () => void;
  
  setCurrentTime: (time: number) => void;
  setAudioDuration: (duration: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsLooping: (looping: boolean) => void;
  setLrcPlaybackRate: (rate: number) => void;

  setExportRange: (start: number, end: number) => void;
  resetExportRange: () => void;
  setWaveformPeaks: (peaks: number[]) => void;
  
  nextTrack: () => void;
  previousTrack: () => void;
  selectTrack: (index: number) => void;
  removeTrack: (index: number) => void;
  
  initFromStorage: () => Promise<void>;
}

const defaultLayers: Layer[] = [
  { id: 'bg', type: 'background', name: 'Background', visible: true },
  { id: 'vis', type: 'visualizer', name: 'Visualizer', visible: true },
  { id: 'lyr', type: 'lyrics', name: 'Lyrics', visible: true },
  { id: 'logo', type: 'logo', name: 'Logo', visible: true },
];

const defaultVisualizerSettings: VisualizerSettings = {
  enabled: true,
  style: 'joelify-beat',
  color: '#00e676',
  colorMode: 'fixed',
  sensitivity: 0.95,
  smoothing: 0.65,
  segments: 8,
  hitResponse: 0.15,
  glitchIntensity: 0,
  shakeIntensity: 0,
  showGrain: false,
  showScanlines: false,
  scale: 1.0,
  thickness: 1.0,
  expansion: 1.0,
  adaptiveLevel: true,
};

// Initial state starts with stored lyrics if available
const initialLyrics = loadLyricsFromStorage() || [];

export const useStore = create<ProjectState>((set, get) => ({
  name: '',
  aspectRatio: '16:9',
  layers: defaultLayers,
  selectedLayerId: 'vis',
  
  visualizerSettings: defaultVisualizerSettings,
  
  backgroundSettings: {
    type: 'color',
    value: '#111111',
    blurAlbumArt: false,
    blur: 0,
    dim: 0,
    brightness: 1,
    contrast: 1,
    saturation: 1,
    vignette: false,
    fit: 'cover',
  },
  
  lyricsSettings: {
    lines: initialLyrics,
    font: 'Outfit',
    color: '#ffffff',
    backgroundColor: 'transparent',
    animationStyle: 'fade',
    fadeInDuration: 0.4,
    fadeOutDuration: 0.4,
    fadeEasing: 'smooth',
    position: 'center',
    showBackgroundBox: false,
    visibleLineCount: 2,
    bilingualEnabled: false,
  },
  
  logoSettings: {
    image: null,
    position: 'bottom-right',
    opacity: 0.8,
    size: 0.15,
  },
  
  tracks: [],
  currentTrackIndex: 0,
  audioFile: null,
  audioDuration: 0,
  audioUrl: null,
  albumArt: null,
  
  currentTime: 0,
  isPlaying: false,
  isLooping: false,
  lrcPlaybackRate: 1,
  exportResolutionOverride: null,
  activeTab: 'lrc',

  selectedStudioLineId: null,
  studioZoom: 2.0,
  studioScrollOffset: 0,
  studioLyricsScrollTop: 0,
  
  exportRangeStart: 0,
  exportRangeEnd: null,
  waveformPeaks: [],
  
  setName: (name) => set({ name }),
  setAspectRatio: (aspectRatio) => set({ aspectRatio }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setSelectedStudioLineId: (selectedStudioLineId) => set((state) => ({
    selectedStudioLineId: typeof selectedStudioLineId === 'function' ? (selectedStudioLineId as Function)(state.selectedStudioLineId) : selectedStudioLineId
  })),
  setStudioZoom: (studioZoom) => set((state) => ({
    studioZoom: typeof studioZoom === 'function' ? (studioZoom as Function)(state.studioZoom) : studioZoom
  })),
  setStudioScrollOffset: (studioScrollOffset) => set((state) => ({
    studioScrollOffset: typeof studioScrollOffset === 'function' ? (studioScrollOffset as Function)(state.studioScrollOffset) : studioScrollOffset
  })),
  setStudioLyricsScrollTop: (studioLyricsScrollTop) => set({ studioLyricsScrollTop: Math.max(0, studioLyricsScrollTop) }),
  setExportResolutionOverride: (exportResolutionOverride) => set({ exportResolutionOverride }),
  setAudio: (file, url, duration, albumArt, meta) => {
    const streamableUrl = getStreamableAudioUrl(url);
    const fileName = meta?.name || (file as File)?.name || 'Audio Track';
    const artist = meta?.artist || (file ? 'Uploaded Audio' : 'Online Track');
    if (file) {
      saveAudioToStorage(file, typeof fileName === 'string' ? fileName : 'Saved Track', duration, artist);
    }

    set((state) => {
      // Check if track with same URL or Suno ID already exists
      const existingIndex = state.tracks.findIndex(t => 
        t.url === streamableUrl || 
        t.url === url || 
        (meta?.sunoId && t.sunoId === meta.sunoId)
      );
      let updatedTracks = [...state.tracks];
      let activeIndex = 0;

      if (existingIndex !== -1) {
        activeIndex = existingIndex;
        updatedTracks[existingIndex] = {
          ...updatedTracks[existingIndex],
          name: meta?.name || updatedTracks[existingIndex].name,
          artist: meta?.artist || updatedTracks[existingIndex].artist,
          url: streamableUrl,
          albumArt: albumArt || updatedTracks[existingIndex].albumArt,
          lyrics: meta?.lyrics || updatedTracks[existingIndex].lyrics,
          tags: meta?.tags || updatedTracks[existingIndex].tags,
        };
      } else {
        const newTrack: Track = {
          id: meta?.sunoId ? `suno-${meta.sunoId}` : `track-${Date.now()}`,
          name: typeof fileName === 'string' ? fileName.replace(/\.[^/.]+$/, "") : 'Audio Track',
          artist: artist,
          url: streamableUrl,
          duration: duration,
          albumArt: albumArt || 'https://images.unsplash.com/photo-1614613535308-eb5fbd3d2c17?q=80&w=200&auto=format&fit=crop',
          isUserUploaded: !!file,
          lyrics: meta?.lyrics,
          tags: meta?.tags,
          sunoId: meta?.sunoId
        };
        updatedTracks = [newTrack, ...state.tracks];
        activeIndex = 0;
      }

      const activeTrack = updatedTracks[activeIndex];
      const finalAlbumArt = albumArt || activeTrack?.albumArt || null;

      return {
        tracks: updatedTracks,
        currentTrackIndex: activeIndex,
        audioFile: file,
        audioUrl: streamableUrl,
        audioDuration: duration,
        albumArt: finalAlbumArt,
        currentTime: 0,
        isPlaying: false,
        exportRangeStart: 0,
        exportRangeEnd: duration,
        waveformPeaks: []
      };
    });
  },
  updateTrackMetadata: (index, updates) => set((state) => {
    const current = state.tracks[index];
    if (!current) return state;
    const name = updates.name !== undefined ? updates.name.trim() : current.name;
    const artist = updates.artist !== undefined ? updates.artist.trim() : current.artist;
    const next = {
      ...current,
      name: name || current.name,
      artist: artist || current.artist
    };
    // IndexedDB retains one locally uploaded audio file. Persist its
    // metadata when editing that file, without changing the playback URL.
    if (next.isUserUploaded && index === state.currentTrackIndex &&
        state.audioUrl === next.url && state.audioFile) {
      void updateStoredAudioMetadata(next.name, next.artist);
    }
    const tracks = state.tracks.map((track, i) => i === index ? next : track);
    return { tracks };
  }),
  setAlbumArt: (albumArt) => set({ albumArt }),
  updateCurrentTrackCover: (newCoverUrl) => set((state) => {
    const currentTrack = state.tracks[state.currentTrackIndex];
    const updatedTracks = state.tracks.map((t, i) =>
      i === state.currentTrackIndex ? { ...t, albumArt: newCoverUrl } : t
    );

    // Sync with Suno generated track if applicable
    if (currentTrack) {
      const mvStore = useMVStore.getState();
      const genTrack = mvStore.generatedTracks.find(gt => gt.audioUrl === currentTrack.url || gt.id === currentTrack.id);
      if (genTrack) {
        useMVStore.setState((mvState) => ({
          generatedTracks: mvState.generatedTracks.map(gt =>
            gt.id === genTrack.id ? { ...gt, coverUrl: newCoverUrl } : gt
          )
        }));
      }
    }

    return {
      tracks: updatedTracks,
      albumArt: newCoverUrl
    };
  }),
  setSelectedLayerId: (selectedLayerId) => set({ selectedLayerId }),
  
  updateVisualizerSettings: (updates) => set((state) => ({ visualizerSettings: { ...state.visualizerSettings, ...updates } })),
  updateBackgroundSettings: (updates) => set((state) => ({ backgroundSettings: { ...state.backgroundSettings, ...updates } })),
  updateLyricsSettings: (updates) => {
    if (updates.lines) {
      saveLyricsToStorage(updates.lines);
    }
    set((state) => ({ lyricsSettings: { ...state.lyricsSettings, ...updates } }));
  },
  updateLogoSettings: (updates) => set((state) => ({ logoSettings: { ...state.logoSettings, ...updates } })),
  
  updateLayerVisibility: (id, visible) => set((state) => ({
    layers: state.layers.map(l => l.id === id ? { ...l, visible } : l)
  })),
  reorderLayers: (startIndex, endIndex) => set((state) => {
    const newLayers = [...state.layers];
    const [removed] = newLayers.splice(startIndex, 1);
    newLayers.splice(endIndex, 0, removed);
    return { layers: newLayers };
  }),
  resetVisualizerSettings: () => set({ visualizerSettings: defaultVisualizerSettings }),
  
  setCurrentTime: (currentTime) => set({ currentTime }),
  setAudioDuration: (audioDuration) => set((state) => ({
    audioDuration,
    // A full-length export range follows the real song length once it is known.
    ...(state.exportRangeEnd !== null && Math.abs(state.exportRangeEnd - (state.audioDuration || 0)) < 0.02
      ? { exportRangeEnd: audioDuration } : {})
  })),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setIsLooping: (isLooping) => set({ isLooping }),
  setLrcPlaybackRate: (rate) => set({ lrcPlaybackRate: Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1 }),

  setExportRange: (start, end) => set((state) => {
    // MV timelines can extend beyond the soundtrack; respect the caller's full range.
    const duration = Math.max(state.audioDuration || 0, end, start + 0.01);
    const clampedStart = Math.max(0, Math.min(start, duration - 0.01));
    const clampedEnd = Math.max(clampedStart + 0.01, Math.min(end, duration));
    return {
      exportRangeStart: clampedStart,
      exportRangeEnd: clampedEnd
    };
  }),
  resetExportRange: () => set((state) => ({
    exportRangeStart: 0,
    exportRangeEnd: state.audioDuration || null
  })),
  setWaveformPeaks: (waveformPeaks) => set({ waveformPeaks }),
  
  nextTrack: () => set((state) => {
    if (state.tracks.length === 0) return { currentTime: 0, isPlaying: true };
    if (state.tracks.length <= 1) {
      return { currentTime: 0, isPlaying: true };
    }
    const nextIndex = (state.currentTrackIndex + 1) % state.tracks.length;
    const nextTrack = state.tracks[nextIndex];
    return {
      currentTrackIndex: nextIndex,
      audioUrl: nextTrack.url,
      audioDuration: nextTrack.duration,
      albumArt: nextTrack.albumArt || null,
      currentTime: 0,
      isPlaying: true,
      audioFile: nextTrack.isUserUploaded ? state.audioFile : null,
      exportRangeStart: 0,
      exportRangeEnd: nextTrack.duration,
      waveformPeaks: []
    };
  }),
  
  previousTrack: () => set((state) => {
    if (state.tracks.length === 0) return { currentTime: 0, isPlaying: true };
    if (state.tracks.length <= 1 || state.currentTime > 3) {
      return { currentTime: 0, isPlaying: true };
    }
    const prevIndex = state.currentTrackIndex === 0 ? state.tracks.length - 1 : state.currentTrackIndex - 1;
    const prevTrack = state.tracks[prevIndex];
    return {
      currentTrackIndex: prevIndex,
      audioUrl: prevTrack.url,
      audioDuration: prevTrack.duration,
      albumArt: prevTrack.albumArt || null,
      currentTime: 0,
      isPlaying: true,
      audioFile: prevTrack.isUserUploaded ? state.audioFile : null,
      exportRangeStart: 0,
      exportRangeEnd: prevTrack.duration,
      waveformPeaks: []
    };
  }),
  
  selectTrack: (index) => set((state) => {
    if (index < 0 || index >= state.tracks.length) return {};
    const track = state.tracks[index];
    const streamableUrl = getStreamableAudioUrl(track.url);
    return {
      currentTrackIndex: index,
      audioUrl: streamableUrl,
      audioDuration: track.duration,
      albumArt: track.albumArt || null,
      currentTime: 0,
      isPlaying: true,
      audioFile: track.isUserUploaded ? state.audioFile : null,
      exportRangeStart: 0,
      exportRangeEnd: track.duration,
      waveformPeaks: []
    };
  }),

  removeTrack: (index) => set((state) => {
    if (index < 0 || index >= state.tracks.length) return state;

    const trackToRemove = state.tracks[index];
    const newTracks = state.tracks.filter((_, i) => i !== index);

    if (trackToRemove.isUserUploaded || trackToRemove.id === 'stored-track' || newTracks.length === 0) {
      clearAudioFromStorage();
    }

    if (newTracks.length === 0) {
      return {
        tracks: [],
        currentTrackIndex: 0,
        audioUrl: null,
        audioFile: null,
        audioDuration: 0,
        albumArt: null,
        currentTime: 0,
        isPlaying: false,
        waveformPeaks: []
      };
    }

    let newCurrentIndex = state.currentTrackIndex;
    let newAudioUrl = state.audioUrl;
    let newAudioFile = state.audioFile;
    let newAudioDuration = state.audioDuration;
    let newAlbumArt = state.albumArt;

    if (index === state.currentTrackIndex) {
      newCurrentIndex = index >= newTracks.length ? newTracks.length - 1 : index;
      const activeTrack = newTracks[newCurrentIndex];
      newAudioUrl = activeTrack.url;
      newAudioFile = activeTrack.isUserUploaded ? state.audioFile : null;
      newAudioDuration = activeTrack.duration;
      newAlbumArt = activeTrack.albumArt || null;
    } else if (index < state.currentTrackIndex) {
      newCurrentIndex = state.currentTrackIndex - 1;
    }

    return {
      tracks: newTracks,
      currentTrackIndex: newCurrentIndex,
      audioUrl: newAudioUrl,
      audioFile: newAudioFile,
      audioDuration: newAudioDuration,
      albumArt: newAlbumArt,
      currentTime: index === state.currentTrackIndex ? 0 : state.currentTime
    };
  }),

  initFromStorage: async () => {
    const savedAudio = await loadAudioFromStorage();
    if (savedAudio && savedAudio.blob) {
      const url = URL.createObjectURL(savedAudio.blob);
      const track: Track = {
        id: 'stored-track',
        name: savedAudio.name.replace(/\.[^/.]+$/, ""),
        artist: savedAudio.artist || 'Uploaded Audio',
        url: url,
        duration: savedAudio.duration,
        albumArt: 'https://images.unsplash.com/photo-1614613535308-eb5fbd3d2c17?q=80&w=200&auto=format&fit=crop',
        isUserUploaded: true
      };
      set((state) => {
        const otherTracks = state.tracks.filter(t => t.id !== 'stored-track');
        return {
          audioFile: savedAudio.blob,
          audioUrl: url,
          audioDuration: savedAudio.duration,
          tracks: [track, ...otherTracks],
          currentTrackIndex: 0,
          albumArt: track.albumArt || null,
          exportRangeStart: 0,
          exportRangeEnd: savedAudio.duration,
          waveformPeaks: []
        };
      });
    }

    const savedLyrics = loadLyricsFromStorage();
    if (savedLyrics && Array.isArray(savedLyrics) && savedLyrics.length > 0) {
      set((state) => ({
        lyricsSettings: {
          ...state.lyricsSettings,
          lines: savedLyrics
        }
      }));
    }
  }
}));

