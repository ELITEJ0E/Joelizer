import React, { memo, useEffect, useRef } from 'react';

/** Soundtrack waveform drawn once on a canvas (not one SVG node per peak). */
export const WaveformCanvas = memo(function WaveformCanvas({ peaks, color = '#34d399' }: { peaks: number[]; color?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.min(8192, Math.round(canvas.clientWidth * ratio)));
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;
      const bar = width / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const h = Math.max(1, peaks[i] * height * 0.9);
        ctx.fillRect(i * bar, (height - h) / 2, Math.max(1, bar * 0.8), h);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [peaks, color]);
  return <canvas ref={ref} className="block h-full w-full" aria-hidden="true" />;
});
