import React, { useRef } from 'react';
import { useMVStore } from '../../store/useMVStore';
import { useCoarseTime } from '../../hooks/usePlaybackTime';
import { globalHistory } from '../../lib/globalHistory';
import { overlayBounds } from '../../lib/mvOverlays';

/** On-canvas box for the selected overlay item: drag to move, drag the corner to resize. */
export function OverlayStageHandle({ stageWidth, stageHeight }: { stageWidth: number; stageHeight: number }) {
  const selectedId = useMVStore(s => s.selectedOverlayId);
  const item = useMVStore(s => s.overlayItems?.find(candidate => candidate.id === selectedId));
  const update = useMVStore(s => s.updateOverlayItem);
  const time = useCoarseTime();
  const gesture = useRef<{ x: number; y: number; ix: number; iy: number; scale: number; mode: 'move' | 'scale'; cx: number; cy: number; d0: number } | null>(null);
  if (!item || time < item.startTime || time >= item.endTime || stageWidth <= 0 || stageHeight <= 0) return null;

  const box = overlayBounds(item, stageWidth, stageHeight);
  const start = (event: React.PointerEvent, mode: 'move' | 'scale') => {
    if (item.locked) return;
    event.preventDefault(); event.stopPropagation();
    const parent = (event.currentTarget as HTMLElement).closest('[data-overlay-stage]')!.getBoundingClientRect();
    const cx = parent.left + item.x * parent.width, cy = parent.top + item.y * parent.height;
    gesture.current = { x: event.clientX, y: event.clientY, ix: item.x, iy: item.y, scale: item.scale, mode, cx, cy,
      d0: Math.max(8, Math.hypot(event.clientX - cx, event.clientY - cy)) };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };
  const move = (event: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    if (g.mode === 'move') {
      let x = g.ix + (event.clientX - g.x) / stageWidth, y = g.iy + (event.clientY - g.y) / stageHeight;
      // Stick to the centre lines unless Alt is held.
      if (!event.altKey) { if (Math.abs(x - 0.5) < 0.012) x = 0.5; if (Math.abs(y - 0.5) < 0.012) y = 0.5; }
      update(item.id, { x: Math.max(-0.2, Math.min(1.2, x)), y: Math.max(-0.2, Math.min(1.2, y)) });
    } else {
      const d = Math.hypot(event.clientX - g.cx, event.clientY - g.cy);
      update(item.id, { scale: Math.max(0.05, Math.min(6, g.scale * d / g.d0)) });
    }
  };
  const end = () => { if (gesture.current) { gesture.current = null; globalHistory.recordSnapshot('Move overlay'); } };

  return (
    <div data-overlay-stage className="pointer-events-none absolute inset-0 z-[35]">
      {(item.x === 0.5 || item.y === 0.5) && gesture.current && (
        <>
          {item.x === 0.5 && <div className="absolute inset-y-0 left-1/2 w-px bg-[#c792ea]" />}
          {item.y === 0.5 && <div className="absolute inset-x-0 top-1/2 h-px bg-[#c792ea]" />}
        </>
      )}
      <div
        role="group" aria-label="Selected overlay. Drag to move."
        onPointerDown={event => start(event, 'move')} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
        className={`pointer-events-auto absolute touch-none border-[1.5px] border-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)] ${item.locked ? 'cursor-not-allowed' : 'cursor-move'}`}
        style={{
          left: `${item.x * 100}%`, top: `${item.y * 100}%`,
          width: Math.max(24, box.w * stageWidth + 10), height: Math.max(18, box.h * stageHeight + 8),
          transform: `translate(-50%, -50%) rotate(${item.rotation || 0}deg)`
        }}>
        {!item.locked && (
          <span
            onPointerDown={event => start(event, 'scale')} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
            title="Drag to resize"
            className="absolute -bottom-2 -right-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-[#16111c] bg-white" />
        )}
      </div>
    </div>
  );
}
