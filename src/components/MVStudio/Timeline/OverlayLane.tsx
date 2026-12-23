import React, { memo, useMemo, useRef, useState } from 'react';
import { Type, Image as ImageIcon, Film, Lock } from 'lucide-react';
import { useMVStore } from '../../../store/useMVStore';
import { globalHistory } from '../../../lib/globalHistory';
import { defaultMediaOverlay, type MVOverlayItem } from '../../../lib/mvOverlays';

type Drag = { id: string; mode: 'move' | 'left' | 'right'; startX: number; start: number; end: number; trim: number; moved: boolean };

/** Overlay track: titles, pictures and picture-in-picture video above the main track. */
export const OverlayLane = memo(function OverlayLane({ duration, containerRef, snapTimes }: {
  duration: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Times the edges of a dragged item stick to (clip cuts, lyric starts, playhead). */
  snapTimes?: () => number[];
}) {
  const items = useMVStore(s => s.overlayItems) || [];
  const selectedId = useMVStore(s => s.selectedOverlayId);
  const select = useMVStore(s => s.setSelectedOverlayId);
  const update = useMVStore(s => s.updateOverlayItem);
  const add = useMVStore(s => s.addOverlayItem);
  const assets = useMVStore(s => s.videoAssets);
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<{ id: string; start: number; end: number; trim: number } | null>(null);
  const [dropping, setDropping] = useState(false);

  const shown = useMemo(() => items.map(item => draft && draft.id === item.id
    ? { ...item, startTime: draft.start, endTime: draft.end, trimStart: draft.trim } : item), [items, draft]);
  // Stack overlapping items on separate rows so every one stays reachable.
  const rows = useMemo(() => {
    const ends: number[] = [];
    const map = new Map<string, number>();
    for (const item of [...shown].sort((a, b) => a.startTime - b.startTime)) {
      let row = ends.findIndex(end => end <= item.startTime + 0.001);
      if (row < 0) { row = ends.length; ends.push(0); }
      ends[row] = item.endTime;
      map.set(item.id, row);
    }
    return { map, count: Math.max(1, ends.length) };
  }, [shown]);

  const secondsPerPixel = () => {
    const width = containerRef.current?.getBoundingClientRect().width || 1;
    return duration / width;
  };
  const snap = (time: number, enabled: boolean) => {
    if (!enabled || !snapTimes) return time;
    const tolerance = secondsPerPixel() * 7;
    let best = time, distance = tolerance;
    for (const target of snapTimes()) {
      const d = Math.abs(target - time);
      if (d < distance) { distance = d; best = target; }
    }
    return best;
  };

  const onPointerDown = (event: React.PointerEvent, item: MVOverlayItem, mode: Drag['mode']) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    select(item.id);
    if (item.locked) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    drag.current = { id: item.id, mode, startX: event.clientX, start: item.startTime, end: item.endTime, trim: item.trimStart ?? 0, moved: false };
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const session = drag.current;
    if (!session) return;
    const dx = event.clientX - session.startX;
    if (!session.moved && Math.abs(dx) < 3) return;
    session.moved = true;
    const delta = dx * secondsPerPixel();
    const length = session.end - session.start;
    const snapping = !event.altKey;
    if (session.mode === 'move') {
      let start = Math.max(0, Math.min(Math.max(0, duration - length), session.start + delta));
      const snappedStart = snap(start, snapping);
      const snappedEnd = snap(start + length, snapping) - length;
      start = snappedStart !== start ? snappedStart : snappedEnd;
      setDraft({ id: session.id, start: Math.max(0, start), end: Math.max(0, start) + length, trim: session.trim });
    } else if (session.mode === 'left') {
      const start = Math.max(0, Math.min(session.end - 0.2, snap(session.start + delta, snapping)));
      setDraft({ id: session.id, start, end: session.end, trim: Math.max(0, session.trim + (start - session.start)) });
    } else {
      const end = Math.max(session.start + 0.2, Math.min(duration, snap(session.end + delta, snapping)));
      setDraft({ id: session.id, start: session.start, end, trim: session.trim });
    }
  };
  const onPointerUp = () => {
    const session = drag.current;
    drag.current = null;
    if (session?.moved && draft) {
      update(session.id, { startTime: draft.start, endTime: draft.end, trimStart: draft.trim });
      globalHistory.recordSnapshot('Edit overlay');
    }
    setDraft(null);
  };

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setDropping(false);
    const assetId = event.dataTransfer.getData('application/joelizer-asset-id') || event.dataTransfer.getData('text/plain');
    const asset = assets.find(a => a.id === assetId);
    const rect = containerRef.current?.getBoundingClientRect();
    if (!asset || !rect || (asset.type !== 'video' && asset.type !== 'image')) return;
    const time = Math.max(0, Math.min(duration, (event.clientX - rect.left) / rect.width * duration));
    add(defaultMediaOverlay(asset.type, asset.id, Number(time.toFixed(2)), Math.min(5, asset.duration || 5)));
    globalHistory.recordSnapshot('Add overlay');
  };

  const rowHeight = 30 / rows.count;
  return (
    <div data-mv-overlay-lane
      onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; if (!dropping) setDropping(true); }}
      onDragLeave={() => setDropping(false)}
      onDrop={onDrop}
      onClick={event => { event.stopPropagation(); select(null); }}
      className={`relative h-9 border-b border-[#232933] ${dropping ? 'bg-[#c792ea]/15' : 'bg-[#0c0e13]'}`}>
      {items.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center px-3 text-[11px] text-[#8a93a1]">
          Titles and picture-in-picture go here. Add text, or drop a clip from the library.
        </div>
      )}
      {shown.map(item => {
        const asset = assets.find(a => a.id === item.assetId);
        const selected = item.id === selectedId;
        const Icon = item.kind === 'text' ? Type : item.kind === 'image' ? ImageIcon : Film;
        const label = item.kind === 'text' ? (item.text || 'Text').replace(/\n/g, ' ') : (asset?.name || 'Overlay');
        return (
          <div key={item.id} data-mv-overlay-id={item.id} role="button" tabIndex={0}
            aria-label={`${item.kind === 'text' ? 'Title' : 'Overlay'} ${label}, ${item.startTime.toFixed(1)} to ${item.endTime.toFixed(1)} seconds`}
            onClick={event => event.stopPropagation()}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(item.id); } }}
            onPointerDown={event => onPointerDown(event, item, 'move')}
            onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
            className={`group/ov absolute flex items-center gap-1 overflow-hidden rounded-[4px] border px-1.5 text-[11px] font-medium select-none touch-none ${
              item.locked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'} ${
              selected ? 'z-20 border-white bg-[#c792ea] text-[#16111c]'
                : item.kind === 'text' ? 'border-[#c792ea]/60 bg-[#c792ea]/25 text-[#ead9f7] hover:border-[#c792ea]'
                : 'border-[#6ea8fe]/60 bg-[#6ea8fe]/25 text-[#dbe8ff] hover:border-[#6ea8fe]'}`}
            style={{
              left: `${(item.startTime / duration) * 100}%`,
              width: `${Math.max(0.3, ((item.endTime - item.startTime) / duration) * 100)}%`,
              top: 3 + (rows.map.get(item.id) ?? 0) * rowHeight, height: Math.max(10, rowHeight - 2)
            }}>
            {!item.locked && <span onPointerDown={event => onPointerDown(event, item, 'left')}
              className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-white/0 group-hover/ov:bg-white/40" />}
            <Icon size={11} className="shrink-0" />
            <span className="truncate">{label}</span>
            {item.locked && <Lock size={10} className="ml-auto shrink-0" />}
            {!item.locked && <span onPointerDown={event => onPointerDown(event, item, 'right')}
              className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-white/0 group-hover/ov:bg-white/40" />}
          </div>
        );
      })}
    </div>
  );
});
