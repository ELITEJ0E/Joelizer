import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, ChevronDown, FolderOpen, Loader2, Plus, Save, Copy, Music2 } from 'lucide-react';
import {
  activeMVProjectId, listMVProjects, saveMVProject, newMVProject,
  openMVProject, suggestedMVProjectName, subscribeMVProjects, type MVProjectSummary
} from '../../lib/mvProjects';

const item = 'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-slate-200 outline-none transition-colors hover:bg-[#26313b] focus:bg-[#26313b] disabled:opacity-50';
const action = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-[#34404c] bg-[#161d25] px-2.5 py-2 text-[11px] font-medium text-slate-200 hover:bg-[#222d38] disabled:opacity-50';

export function GlobalProjectSwitcher() {
  const [projects, setProjects] = useState<MVProjectSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(activeMVProjectId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [dialog, setDialog] = useState<'new' | 'copy' | 'save' | null>(null);
  const [name, setName] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const refreshVersion = useRef(0);
  const operationPending = useRef(false);
  const [position, setPosition] = useState({ left: 12, top: 48, maxHeight: 400 });
  const positionMenu = useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(310, window.innerWidth - 24);
    setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)), top: rect.bottom + 8, maxHeight: Math.max(0, window.innerHeight - rect.bottom - 20) });
  }, []);

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    setLoadingProjects(true);
    try {
      const items = await listMVProjects();
      if (version !== refreshVersion.current) return;
      setProjects(items);
      setActiveId(activeMVProjectId());
    } finally {
      if (version === refreshVersion.current) setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    refresh().catch(e => setError(e instanceof Error ? e.message : String(e)));
    const sync = () => refresh().catch(e => setError(e instanceof Error ? e.message : String(e)));
    const unsubscribe = subscribeMVProjects(sync);
    window.addEventListener('focus', sync);
    return () => { unsubscribe(); window.removeEventListener('focus', sync); };
  }, [refresh]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    positionMenu();
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, positionMenu]);

  const active = projects.find(p => p.id === activeId);
  const run = async (fn: () => Promise<unknown>) => {
    if (operationPending.current) return false;
    operationPending.current = true;
    setBusy(true); setError('');
    try { await fn(); await refresh(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
    finally { operationPending.current = false; setBusy(false); }
  };
  const startDialog = (kind: 'new' | 'copy' | 'save') => {
    setError('');
    setMenuOpen(false);
    setName(kind === 'copy' ? (active?.name || suggestedMVProjectName()) + ' copy' : kind === 'save' ? suggestedMVProjectName() : 'Untitled project');
    setDialog(kind);
  };
  const submit = async () => {
    const value = name.trim();
    if (!value || busy) return;
    if (await run(() => dialog === 'new' ? newMVProject(value) : saveMVProject(value, dialog === 'copy'))) setDialog(null);
  };

  return <>
    <div ref={rootRef} className="relative shrink-0">
      <button type="button" disabled={busy} aria-label="Switch project" aria-haspopup="menu"
        aria-expanded={menuOpen} onClick={() => {
          const next = !menuOpen;
          if (next) positionMenu();
          setMenuOpen(next);
          if (next) { setError(''); refresh().catch(e => setError(e instanceof Error ? e.message : String(e))); }
        }}
        className="group flex h-8 max-w-[190px] min-w-[112px] items-center gap-2 rounded-lg border border-[#303b47] bg-[#141b22] px-2.5 text-left text-[11px] text-[#e5ebf1] transition-colors hover:border-emerald-600/60 hover:bg-[#1a252b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">
        {busy ? <Loader2 size={13} className="shrink-0 animate-spin text-emerald-400"/> : <FolderOpen size={13} className="shrink-0 text-emerald-400"/>}
        <span className="min-w-0 flex-1 truncate font-semibold">{active?.name || 'Projects'}</span>
        <ChevronDown size={12} className={`shrink-0 text-slate-400 transition-transform duration-150 ${menuOpen ? 'rotate-180' : ''}`}/>
      </button>
      {menuOpen && createPortal(<div ref={menuRef} role="menu" aria-label="Projects menu" style={position}
        className="fixed z-[21000] overflow-y-auto w-[min(310px,calc(100vw-24px))] origin-top-left rounded-xl border border-[#303b47] bg-[#111820] p-2 text-slate-100 shadow-2xl outline-none animate-in fade-in-0 zoom-in-95 duration-100">
        <div className="flex items-center justify-between px-2 py-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Your projects</span>
          <span className="text-[10px] text-slate-500">{projects.length}</span>
        </div>
        <div className="max-h-[min(48vh,360px)] space-y-0.5 overflow-y-auto overscroll-contain">
          {loadingProjects && <p className="px-2 py-3 text-center text-xs text-slate-400">Loading saved projects…</p>}
          {!loadingProjects && error && <div className="px-2 py-2"><p role="alert" className="break-words text-xs text-red-300">{error}</p><button type="button" className="mt-2 text-xs text-emerald-300 hover:text-emerald-200" onClick={() => {setError('');void refresh().catch(e => setError(e instanceof Error ? e.message : String(e)));}}>Try again</button></div>}
          {!loadingProjects && !error && projects.length === 0 && <p className="px-2 py-4 text-center text-xs text-slate-500">No saved projects in this browser yet.</p>}
          {projects.map(project => <button type="button" role="menuitem" key={project.id}
            disabled={busy || project.id === activeId}
            onClick={() => { void run(() => openMVProject(project.id, true)).then(ok => { if(ok)setMenuOpen(false); }); }}
            className={item}>
            <Music2 size={14} className="shrink-0 text-slate-400"/>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{project.name}</span>
              <span className="mt-0.5 block truncate text-[10px] text-slate-500">{project.song} · {project.clips} clips</span>
            </span>
            {project.id === activeId && <Check size={14} className="shrink-0 text-emerald-400"/>}
          </button>)}
        </div>
        <div className="my-2 h-px bg-[#293440]"/>
        <button type="button" role="menuitem" disabled={busy}
          onClick={() => { if (active) void run(() => saveMVProject(active.name)).then(ok => {if(ok)setMenuOpen(false);}); else startDialog('save'); }} className={item}>
          <Save size={13}/> Save current project
        </button>
        <button type="button" role="menuitem" disabled={busy} onClick={() => startDialog('copy')} className={item}>
          <Copy size={13}/> Save as a copy
        </button>
        <button type="button" role="menuitem" disabled={busy} onClick={() => startDialog('new')} className={item}>
          <Plus size={13}/> New project
        </button>
      </div>, document.body)}
    </div>
    <Dialog.Root open={!!dialog} onOpenChange={open => { if (!open && !busy) setDialog(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[22000] bg-black/60"/>
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[22001] w-[calc(100%-32px)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[#394554] bg-[#111820] p-4 text-slate-100 shadow-2xl outline-none">
          <Dialog.Title className="text-sm font-semibold">{dialog === 'new' ? 'Create a project' : dialog === 'save' ? 'Save project' : 'Save a copy'}</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-slate-400">Your current workspace is saved before switching projects.</Dialog.Description>
          <input autoFocus value={name} maxLength={100} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
            aria-label="Project name" className="mt-3 w-full rounded-md border border-[#34404c] bg-[#0a0f15] px-3 py-2 text-sm outline-none focus:border-emerald-500"/>
          {error && <p role="alert" className="mt-2 text-xs text-red-300 break-words">{error}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Dialog.Close asChild><button disabled={busy} className={action}>Cancel</button></Dialog.Close>
            <button disabled={!name.trim() || busy} onClick={() => void submit()} className={action+' border-emerald-700/60 text-emerald-300'}>
              {busy ? <Loader2 size={13} className="animate-spin"/> : <Check size={13}/>} {dialog === 'new' ? 'Create project' : dialog === 'save' ? 'Save project' : 'Save copy'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
