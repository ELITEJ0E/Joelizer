import React, { useState } from 'react';
import { Scissors, Copy, Trash2, Snowflake, FlipHorizontal2, FlipVertical2, RotateCcw, Lock, Unlock,
  AlignLeft, AlignCenter, AlignRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useMVStore, type TimelineClip } from '../../store/useMVStore';
import { globalHistory } from '../../lib/globalHistory';
import { playbackNow, useCoarseTime } from '../../hooks/usePlaybackTime';
import { MV_TRANSITIONS, type MVTransitionType } from '../../lib/mvTransitions';
import { MV_ANIMATIONS, type MVAnimation } from '../../lib/mvAnimation';
import { MV_FILTER_PRESETS, CLIP_LOOK_KEYS, clipFilterString, type MVFilterPreset } from '../../lib/mvClipLook';
import { MV_BLEND_MODES, newOverlayId, type MVBlendMode, type MVOverlayItem } from '../../lib/mvOverlays';
import { getEffectiveMVTransition } from '../../lib/mvTransitionSettings';
import { freezeFrameAtPlayhead } from '../../lib/mvFreezeFrame';
import { getClipSpeed } from '../../lib/clipSpeed';
import { FONT_OPTIONS } from '../../lib/curatedFonts';
import { formatTime } from '../../lib/utils';

const record = (label: string) => globalHistory.recordSnapshot(label);
const field = 'h-8 w-full rounded-md border border-[#323843] bg-[#23272f] px-2 text-[12px] text-[#eceff3] outline-none focus-visible:border-accent';

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="border-b border-[#323843] px-3 py-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-[12px] font-semibold text-[#eceff3]">{title}</h3>
        {action}
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}
function Slider({ label, value, min, max, step, onChange, onCommit, format, disabled }: {
  label: string; value: number; min: number; max: number; step: number; disabled?: boolean;
  onChange: (value: number) => void; onCommit: () => void; format?: (value: number) => string;
}) {
  const id = `insp-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="grid grid-cols-[76px_1fr_44px] items-center gap-2">
      <label htmlFor={id} className="text-[12px] text-[#aeb6c2]">{label}</label>
      <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        onChange={event => onChange(Number(event.target.value))}
        onPointerUp={onCommit} onKeyUp={onCommit}
        className="h-1 w-full cursor-pointer appearance-none rounded bg-[#323843] accent-accent disabled:opacity-40" />
      <span className="text-right font-mono text-[11px] tabular-nums text-[#aeb6c2]">{format ? format(value) : value.toFixed(2)}</span>
    </div>
  );
}
function Picker<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: { id: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  const id = `insp-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="grid grid-cols-[76px_1fr] items-center gap-2">
      <label htmlFor={id} className="text-[12px] text-[#aeb6c2]">{label}</label>
      <select id={id} value={value} disabled={disabled} onChange={event => onChange(event.target.value as T)} className={field}>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </div>
  );
}
function Tool({ label, title, onClick, disabled, danger, children }: {
  label: string; title?: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title || label}
      className={`flex h-8 items-center justify-center gap-1.5 rounded-md border px-2 text-[12px] font-medium disabled:opacity-35 ${
        danger ? 'border-[#ff6b6b]/40 text-[#ff6b6b] hover:bg-[#ff6b6b]/10' : 'border-[#323843] bg-[#23272f] text-[#eceff3] hover:border-[#8a93a1]'}`}>
      {children}<span>{label}</span>
    </button>
  );
}
const percent = (value: number) => `${Math.round(value * 100)}%`;

function ClipInspector({ clip }: { clip: TimelineClip }) {
  const update = useMVStore(s => s.updateTimelineClip);
  const commit = useMVStore(s => s.commitTimeline);
  const asset = useMVStore(s => s.videoAssets.find(a => a.id === clip.assetId));
  const auto = useMVStore(s => s.autoTransitions);
  const defaultTransition = useMVStore(s => s.defaultTransition);
  const defaultDuration = useMVStore(s => s.transitionDuration);
  const time = useCoarseTime();
  const [notice, setNotice] = useState('');
  const kind = clip.type ?? asset?.type ?? 'video';
  const isMedia = kind === 'video' || kind === 'image';
  const locked = !!clip.locked;
  const transition = getEffectiveMVTransition(clip, auto, defaultTransition, defaultDuration);
  const inside = time > clip.startTime + 0.1 && time < clip.endTime - 0.1;
  const set = (changes: Partial<TimelineClip>) => update(clip.id, changes);
  const hasLook = CLIP_LOOK_KEYS.some(key => clip[key] !== undefined) && (!!clipFilterString(clip, 1000) ||
    (clip.opacity ?? 1) !== 1 || !!clip.rotation || clip.flipX || clip.flipY);
  const applyToAll = () => {
    const state = useMVStore.getState();
    useMVStore.setState({ timelineClips: state.timelineClips.map(c => c.locked ? c : {
      ...c, transition: transition.type, transitionDuration: transition.duration, transitionManuallyEdited: true }) });
    commit();
    setNotice('Applied to every unlocked clip.');
  };
  return (
    <>
      <div className="border-b border-[#323843] px-3 py-3">
        <p className="truncate text-[13px] font-semibold text-[#eceff3]" title={asset?.name}>
          {kind === 'vinyl-lyrics' ? 'Vinyl lyrics scene' : kind === 'visualizer' ? 'Visualizer scene' : asset?.name || 'Clip'}
        </p>
        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#8a93a1]">
          {formatTime(clip.startTime)} to {formatTime(clip.endTime)} · {(clip.endTime - clip.startTime).toFixed(2)}s
          {Math.abs(getClipSpeed(clip) - 1) > 0.001 ? ` · ${getClipSpeed(clip).toFixed(2)}×` : ''}
        </p>
        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
          <Tool label="Split" title="Split at playhead (Ctrl/Cmd+B)" disabled={locked || !inside}
            onClick={() => { useMVStore.getState().splitTimelineClip(clip.id, playbackNow()); commit(); }}><Scissors size={13} /></Tool>
          <Tool label="Freeze" title="Hold the frame under the playhead for 2 seconds" disabled={locked || !inside || kind !== 'video'}
            onClick={async () => {
              setNotice('Capturing frame…');
              const result = await freezeFrameAtPlayhead(clip.id, playbackNow());
              if (result.ok) commit();
              setNotice(result.ok ? 'Freeze frame added.' : result.error || '');
            }}><Snowflake size={13} /></Tool>
          <Tool label="Trim start" title="Remove everything before the playhead (Q)" disabled={locked || !inside}
            onClick={() => { if (useMVStore.getState().trimClipAtPlayhead(clip.id, 'left', playbackNow())) commit(); }}><ChevronsLeft size={13} /></Tool>
          <Tool label="Trim end" title="Remove everything after the playhead (W)" disabled={locked || !inside}
            onClick={() => { if (useMVStore.getState().trimClipAtPlayhead(clip.id, 'right', playbackNow())) commit(); }}><ChevronsRight size={13} /></Tool>
          <Tool label="Duplicate" title="Duplicate (Ctrl/Cmd+D)"
            onClick={() => { useMVStore.getState().duplicateTimelineClip(clip.id); commit(); }}><Copy size={13} /></Tool>
          <Tool label="Delete" danger disabled={locked} title="Delete (Delete). Shift+Delete also closes the gap."
            onClick={() => { useMVStore.getState().removeTimelineClips([clip.id]); commit(); }}><Trash2 size={13} /></Tool>
        </div>
        {notice && <p role="status" className="mt-2 text-[12px] text-[#aeb6c2]">{notice}</p>}
        {locked && <p className="mt-2 text-[12px] text-[#f2b84b]">This clip is locked. Unlock it on the timeline to edit.</p>}
      </div>

      {isMedia && (
        <Section title="Transition in" action={
          <button type="button" onClick={applyToAll} disabled={locked}
            className="text-[12px] text-accent hover:underline disabled:opacity-40">Apply to all</button>}>
          <Picker<MVTransitionType> label="Style" value={transition.type} options={MV_TRANSITIONS} disabled={locked}
            onChange={value => { set({ transition: value, transitionDuration: transition.duration, transitionManuallyEdited: true }); commit(); }} />
          <Slider label="Length" value={transition.duration} min={0.1} max={2} step={0.05} disabled={locked || transition.type === 'cut'}
            format={value => `${value.toFixed(2)}s`}
            onChange={value => set({ transition: transition.type, transitionDuration: value, transitionManuallyEdited: true })} onCommit={commit} />
          <p className="text-[11px] leading-snug text-[#8a93a1]">Plays as this clip arrives, so the cut stays on the beat.</p>
        </Section>
      )}

      {isMedia && (
        <Section title="Animation">
          <Picker<MVAnimation> label="In" value={clip.animIn || 'none'} options={MV_ANIMATIONS} disabled={locked}
            onChange={value => { set({ animIn: value }); commit(); }} />
          <Picker<MVAnimation> label="Out" value={clip.animOut || 'none'} options={MV_ANIMATIONS} disabled={locked}
            onChange={value => { set({ animOut: value }); commit(); }} />
          <Slider label="Length" value={clip.animDuration ?? 0.5} min={0.1} max={2} step={0.05} disabled={locked}
            format={value => `${value.toFixed(2)}s`} onChange={value => set({ animDuration: value })} onCommit={commit} />
          <Picker label="Motion" value={clip.effect || 'none'} disabled={locked}
            options={[{ id: 'none', label: 'None' }, { id: 'ken-burns-in', label: 'Slow zoom in' }, { id: 'ken-burns-out', label: 'Slow zoom out' },
              { id: 'pan-left', label: 'Pan left' }, { id: 'pan-right', label: 'Pan right' }, { id: 'pan-up', label: 'Pan up' }, { id: 'pan-down', label: 'Pan down' }]}
            onChange={value => { set({ effect: value as TimelineClip['effect'] }); commit(); }} />
        </Section>
      )}

      {isMedia && (
        <Section title="Look" action={hasLook ? (
          <button type="button" disabled={locked} className="flex items-center gap-1 text-[12px] text-[#aeb6c2] hover:text-white"
            onClick={() => { set({ brightness: 1, contrast: 1, saturation: 1, blur: 0, filterPreset: 'none', filterStrength: 1,
              opacity: 1, rotation: 0, flipX: false, flipY: false }); commit(); }}>
            <RotateCcw size={11} /> Reset</button>) : undefined}>
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Filter">
            {MV_FILTER_PRESETS.map(preset => {
              const active = (clip.filterPreset || 'none') === preset.id;
              return (
                <button key={preset.id} type="button" role="radio" aria-checked={active} disabled={locked}
                  onClick={() => { set({ filterPreset: preset.id as MVFilterPreset, filterStrength: clip.filterStrength ?? 1 }); commit(); }}
                  className={`overflow-hidden rounded-md border text-[11px] disabled:opacity-40 ${active ? 'border-accent text-[#eceff3]' : 'border-[#323843] text-[#aeb6c2] hover:border-[#8a93a1]'}`}>
                  <span className="block h-7 w-full bg-cover bg-center"
                    style={{ backgroundImage: asset?.thumbnail ? `url("${asset.thumbnail}")` : 'linear-gradient(120deg,#6ea8fe,#f2b84b,#ff6b6b)',
                      filter: clipFilterString({ filterPreset: preset.id }, 300) || undefined }} />
                  <span className="block py-0.5">{preset.label}</span>
                </button>
              );
            })}
          </div>
          {(clip.filterPreset || 'none') !== 'none' && (
            <Slider label="Strength" value={clip.filterStrength ?? 1} min={0} max={1} step={0.01} disabled={locked}
              format={percent} onChange={value => set({ filterStrength: value })} onCommit={commit} />
          )}
          <Slider label="Brightness" value={clip.brightness ?? 1} min={0.3} max={1.7} step={0.01} disabled={locked}
            format={percent} onChange={value => set({ brightness: value })} onCommit={commit} />
          <Slider label="Contrast" value={clip.contrast ?? 1} min={0.3} max={1.7} step={0.01} disabled={locked}
            format={percent} onChange={value => set({ contrast: value })} onCommit={commit} />
          <Slider label="Saturation" value={clip.saturation ?? 1} min={0} max={2} step={0.01} disabled={locked}
            format={percent} onChange={value => set({ saturation: value })} onCommit={commit} />
          <Slider label="Blur" value={clip.blur ?? 0} min={0} max={0.03} step={0.0005} disabled={locked}
            format={value => `${Math.round(value / 0.03 * 100)}%`} onChange={value => set({ blur: value })} onCommit={commit} />
          <Slider label="Opacity" value={clip.opacity ?? 1} min={0} max={1} step={0.01} disabled={locked}
            format={percent} onChange={value => set({ opacity: value })} onCommit={commit} />
          <Slider label="Rotation" value={clip.rotation ?? 0} min={-180} max={180} step={1} disabled={locked}
            format={value => `${Math.round(value)}°`} onChange={value => set({ rotation: value })} onCommit={commit} />
          <div className="grid grid-cols-2 gap-1.5">
            <Tool label="Flip" title="Flip horizontally" disabled={locked} onClick={() => { set({ flipX: !clip.flipX }); commit(); }}><FlipHorizontal2 size={13} /></Tool>
            <Tool label="Flip" title="Flip vertically" disabled={locked} onClick={() => { set({ flipY: !clip.flipY }); commit(); }}><FlipVertical2 size={13} /></Tool>
          </div>
        </Section>
      )}

      {kind === 'video' && (
        <Section title="Sound">
          <label className="flex items-center gap-2 text-[12px] text-[#aeb6c2]">
            <input type="checkbox" className="accent-accent" checked={clip.audioMuted === false} disabled={locked}
              onChange={event => { set({ audioMuted: !event.target.checked }); commit(); }} />
            Play this clip's own sound
          </label>
          <Slider label="Volume" value={clip.audioVolume ?? 1} min={0} max={1} step={0.01} disabled={locked || clip.audioMuted !== false}
            format={percent} onChange={value => set({ audioVolume: value })} onCommit={commit} />
        </Section>
      )}
      {!isMedia && <p className="px-3 py-3 text-[12px] text-[#8a93a1]">Style this scene in Design and in Lyrics.</p>}
    </>
  );
}

function OverlayInspector({ item }: { item: MVOverlayItem }) {
  const update = useMVStore(s => s.updateOverlayItem);
  const asset = useMVStore(s => s.videoAssets.find(a => a.id === item.assetId));
  const set = (changes: Partial<MVOverlayItem>) => update(item.id, changes);
  const commit = () => record('Edit overlay');
  const locked = !!item.locked;
  const isText = item.kind === 'text';
  return (
    <>
      <div className="border-b border-[#323843] px-3 py-3">
        <p className="truncate text-[13px] font-semibold text-[#eceff3]">{isText ? 'Title' : asset?.name || 'Overlay'}</p>
        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#8a93a1]">
          {formatTime(item.startTime)} to {formatTime(item.endTime)} · {(item.endTime - item.startTime).toFixed(2)}s
        </p>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          <Tool label="Copy" title="Duplicate" onClick={() => {
            const length = item.endTime - item.startTime;
            useMVStore.getState().addOverlayItem({ ...item, id: newOverlayId(), locked: false, startTime: item.endTime, endTime: item.endTime + length });
            commit();
          }}><Copy size={13} /></Tool>
          <Tool label={locked ? 'Unlock' : 'Lock'} onClick={() => { update(item.id, { locked: !locked }); commit(); }}>
            {locked ? <Unlock size={13} /> : <Lock size={13} />}</Tool>
          <Tool label="Delete" danger disabled={locked} onClick={() => { useMVStore.getState().removeOverlayItem(item.id); commit(); }}><Trash2 size={13} /></Tool>
        </div>
      </div>
      {isText && (
        <Section title="Text">
          <textarea aria-label="Title text" rows={2} value={item.text || ''} disabled={locked}
            onChange={event => set({ text: event.target.value })} onBlur={commit}
            className={`${field} h-auto resize-y py-1.5 leading-snug`} />
          <Picker label="Font" value={item.fontFamily || 'Montserrat'} disabled={locked}
            options={FONT_OPTIONS.map(family => ({ id: family, label: family }))}
            onChange={value => { set({ fontFamily: value }); commit(); }} />
          <Picker label="Weight" value={item.fontWeight || '800'} disabled={locked}
            options={[{ id: '500', label: 'Medium' }, { id: '700', label: 'Bold' }, { id: '800', label: 'Extra bold' }, { id: '900', label: 'Black' }]}
            onChange={value => { set({ fontWeight: value }); commit(); }} />
          <Slider label="Size" value={item.fontSize ?? 0.09} min={0.02} max={0.3} step={0.002} disabled={locked}
            format={value => `${Math.round(value * 100)}`} onChange={value => set({ fontSize: value })} onCommit={commit} />
          <div className="grid grid-cols-[76px_1fr] items-center gap-2">
            <span className="text-[12px] text-[#aeb6c2]">Colours</span>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1 text-[11px] text-[#8a93a1]">Fill
                <input type="color" value={item.color || '#ffffff'} disabled={locked} onChange={event => set({ color: event.target.value })} onBlur={commit} className="h-6 w-7 cursor-pointer rounded border border-[#323843] bg-transparent" /></label>
              <label className="flex items-center gap-1 text-[11px] text-[#8a93a1]">Outline
                <input type="color" value={item.strokeColor || '#000000'} disabled={locked} onChange={event => set({ strokeColor: event.target.value })} onBlur={commit} className="h-6 w-7 cursor-pointer rounded border border-[#323843] bg-transparent" /></label>
            </div>
          </div>
          <Slider label="Outline" value={item.strokeWidth ?? 0} min={0} max={0.25} step={0.005} disabled={locked}
            format={value => `${Math.round(value * 100)}`} onChange={value => set({ strokeWidth: value })} onCommit={commit} />
          <div className="flex items-center justify-between">
            <div className="flex gap-3">
              <label className="flex items-center gap-1.5 text-[12px] text-[#aeb6c2]">
                <input type="checkbox" className="accent-accent" checked={!!item.shadow} disabled={locked} onChange={event => { set({ shadow: event.target.checked }); commit(); }} /> Shadow</label>
              <label className="flex items-center gap-1.5 text-[12px] text-[#aeb6c2]">
                <input type="checkbox" className="accent-accent" checked={!!item.background} disabled={locked}
                  onChange={event => { set({ background: event.target.checked ? 'rgba(0,0,0,0.6)' : undefined }); commit(); }} /> Box</label>
            </div>
            <div className="flex overflow-hidden rounded-md border border-[#323843]" role="radiogroup" aria-label="Alignment">
              {([['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]] as const).map(([align, Icon]) => (
                <button key={align} type="button" role="radio" aria-checked={(item.align || 'center') === align} aria-label={`Align ${align}`} disabled={locked}
                  onClick={() => { set({ align }); commit(); }}
                  className={`p-1.5 ${(item.align || 'center') === align ? 'bg-[#323843] text-white' : 'text-[#8a93a1] hover:text-white'}`}><Icon size={13} /></button>
              ))}
            </div>
          </div>
        </Section>
      )}
      <Section title="Position" action={
        <button type="button" disabled={locked} className="text-[12px] text-[#aeb6c2] hover:text-white"
          onClick={() => { set({ x: 0.5, y: 0.5, rotation: 0 }); commit(); }}>Centre</button>}>
        <p className="text-[11px] text-[#8a93a1]">Drag it on the preview, or set exact values here.</p>
        <Slider label="Across" value={item.x} min={0} max={1} step={0.005} disabled={locked} format={percent} onChange={value => set({ x: value })} onCommit={commit} />
        <Slider label="Down" value={item.y} min={0} max={1} step={0.005} disabled={locked} format={percent} onChange={value => set({ y: value })} onCommit={commit} />
        <Slider label="Size" value={item.scale} min={0.05} max={3} step={0.01} disabled={locked} format={percent} onChange={value => set({ scale: value })} onCommit={commit} />
        <Slider label="Rotation" value={item.rotation} min={-180} max={180} step={1} disabled={locked} format={value => `${Math.round(value)}°`} onChange={value => set({ rotation: value })} onCommit={commit} />
        <Slider label="Opacity" value={item.opacity} min={0} max={1} step={0.01} disabled={locked} format={percent} onChange={value => set({ opacity: value })} onCommit={commit} />
        <Picker<MVBlendMode> label="Blend" value={item.blend || 'normal'} options={MV_BLEND_MODES} disabled={locked}
          onChange={value => { set({ blend: value }); commit(); }} />
      </Section>
      <Section title="Animation">
        <Picker<MVAnimation> label="In" value={item.animIn || 'none'} options={MV_ANIMATIONS} disabled={locked} onChange={value => { set({ animIn: value }); commit(); }} />
        <Picker<MVAnimation> label="Out" value={item.animOut || 'none'} options={MV_ANIMATIONS} disabled={locked} onChange={value => { set({ animOut: value }); commit(); }} />
        <Slider label="Length" value={item.animDuration ?? 0.4} min={0.1} max={2} step={0.05} disabled={locked}
          format={value => `${value.toFixed(2)}s`} onChange={value => set({ animDuration: value })} onCommit={commit} />
      </Section>
    </>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play or pause'], ['← →', 'Step one frame'], ['Shift ← →', 'Step one second'],
  ['Ctrl/Cmd B', 'Split at playhead'], ['Q / W', 'Trim before / after playhead'],
  ['Delete', 'Delete selection'], ['Shift Delete', 'Delete and close the gap'],
  ['T', 'Add a title'], ['[ ]', 'Set clip start / end at playhead'], ['Ctrl/Cmd Z', 'Undo']
];

/** Settings for whatever is selected on the timeline. */
export function MVInspector() {
  const clip = useMVStore(s => s.timelineClips.find(c => c.id === s.selectedClipId));
  const overlay = useMVStore(s => (s.overlayItems || []).find(item => item.id === s.selectedOverlayId));
  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#191c22] text-[#eceff3]">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {overlay ? <OverlayInspector item={overlay} /> : clip ? <ClipInspector clip={clip} /> : (
          <div className="px-3 py-4">
            <p className="text-[13px] font-semibold">Nothing selected</p>
            <p className="mt-1 text-[12px] leading-snug text-[#aeb6c2]">Select a clip or a title on the timeline to change its transition, animation, look and sound.</p>
            <dl className="mt-4 space-y-1.5">
              {SHORTCUTS.map(([keys, action]) => (
                <div key={keys} className="flex items-center justify-between gap-3 text-[12px]">
                  <dt className="text-[#aeb6c2]">{action}</dt>
                  <dd className="shrink-0 rounded border border-[#323843] bg-[#23272f] px-1.5 py-0.5 font-mono text-[11px] text-[#eceff3]">{keys}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
