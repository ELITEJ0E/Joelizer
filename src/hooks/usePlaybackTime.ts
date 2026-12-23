import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/useStore';

/**
 * Timeline time for React rendering. While playing it updates a few times a
 * second (enough for "which lyric is active"), instead of re-rendering large
 * editor panels on every animation frame. While paused it is exact, so
 * scrubbing and stepping stay immediate. Use `usePlaybackTimeEffect` for
 * anything that must move every frame (playhead, timecode).
 */
export function useCoarseTime(intervalMs = 250): number {
  const [time, setTime] = useState(() => useStore.getState().currentTime);
  useEffect(() => {
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = () => { timer = null; last = performance.now(); setTime(useStore.getState().currentTime); };
    const unsubscribe = useStore.subscribe((state, previous) => {
      if (state.currentTime === previous.currentTime && state.isPlaying === previous.isPlaying) return;
      if (!state.isPlaying) {
        if (timer) { clearTimeout(timer); timer = null; }
        last = performance.now();
        setTime(state.currentTime);
        return;
      }
      const wait = intervalMs - (performance.now() - last);
      if (wait <= 0) apply();
      else if (!timer) timer = setTimeout(apply, wait);
    });
    return () => { unsubscribe(); if (timer) clearTimeout(timer); };
  }, [intervalMs]);
  return time;
}

/** Run `effect` on every playback time change without re-rendering the component. */
export function usePlaybackTimeEffect(effect: (time: number) => void, deps: unknown[] = []): void {
  const latest = useRef(effect);
  latest.current = effect;
  useEffect(() => {
    latest.current(useStore.getState().currentTime);
    return useStore.subscribe((state, previous) => {
      if (state.currentTime !== previous.currentTime) latest.current(state.currentTime);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Exact playback time for event handlers. */
export const playbackNow = () => useStore.getState().currentTime;
