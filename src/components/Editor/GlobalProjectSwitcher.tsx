import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, ChevronDown, FolderOpen, Loader2, Plus, Save, Copy, Music2, Trash2 } from 'lucide-react';
import {
  activeMVProjectId, listMVProjects, saveMVProject, newMVProject,
  openMVProject, suggestedMVProjectName, subscribeMVProjects, deleteMVProject, hasMVWorkspace, type MVProjectSummary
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
  const [dialog, setDialog] = useState<'new' | 'copy' | 'save' | 'open' | 'delete' | null>(null);
  const [target, setTarget] = useState<MVProjectSummary | null>(null);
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
    setTarget(null);
    setMenuOpen(false);
    setName(kind === 'copy' ? (active?.name || suggestedMVProjectName()) + ' copy' : kind === 'save' ? suggestedMVProjectName() : 'Untitled project');
    setDialog(kind);
  };
  const chooseProject = (project: MVProjectSummary) => {
    if (busy || project.id === activeId) return;
    // An unnamed workspace can include recovered media or stale blob URLs.
    // Do not silently create a duplicate snapshot or block opening the target.
    if (!activeId && hasMVWorkspace()) {
      setError(''); setTarget(project); setMenuOpen(false); setDialog('open');
      return;
    }
    void run(() => openMVProject(project.id, !!activeId)).then(ok => {
      setMenuOpen(false);
      if (!ok) { setTarget(project); setDialog('open'); }
    });
  };
  const askDelete = (project: MVProjectSummary) => {
    setError(''); setTarget(project); setMenuOpen(false); setDialog('delete');
  };
  const submit = async (saveCurrent = true) => {
    if (busy || !dialog) return;
    const value = name.trim();
    let operation: () => Promise<unknown>;
    if (dialog === 'open' && target) operation = () => openMVProject(target.id, saveCurrent);
    else if (dialog === 'delete' && target) operation = () => deleteMVProject(target.id);
    else if (dialog === 'new' && value) operation = () => newMVProject(value, saveCurrent);
    else if ((dialog === 'save' || dialog === 'copy') && value) operation = () => saveMVProject(value, dialog === 'copy');
    else return;
    if (await run(operation)) { setDialog(null); setTarget(null); }
  };
  const switching = dialog === 'open' || dialog === 'new';
  const confirmSave = switching && (hasMVWorkspace() || !!activeId);
  const needsName = dialog === 'new' || dialog === 'copy' || dialog === 'save';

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
        {!active && <p className="px-2 pb-2 text-[10px] text-slate-400">No project selected · Working draft</p>}
        <div className="max-h-[min(48vh,360px)] space-y-0.5 overflow-y-auto overscroll-contain">
          {loadingProjects && <p className="px-2 py-3 text-center text-xs text-slate-400">Loading saved projects…</p>}
          {!loadingProjects && error && <div className="px-2 py-2"><p role="alert" className="break-words text-xs text-red-300">{error}</p><button type="button" className="mt-2 text-xs text-emerald-300 hover:text-emerald-200" onClick={() => {setError('');void refresh().catch(e => setError(e instanceof Error ? e.message : String(e)));}}>Try again</button></div>}
          {!loadingProjects && !error && projects.length === 0 && <p className="px-2 py-4 text-center text-xs text-slate-500">No saved projects in this browser yet.</p>}
          {projects.map(project => <div key={project.id} className="flex items-center gap-1 rounded-md hover:bg-[#26313b]">
          <button type="button" role="menuitem"
            disabled={busy || project.id === activeId}
            onClick={() => chooseProject(project)}
            title={project.name+' · Saved '+new Date(project.updatedAt).toLocaleString()}
            className={item+' min-w-0 flex-1'}>
            <Music2 size={14} className="shrink-0 text-slate-400"/>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{project.name}</span>
              <span className="mt-0.5 block truncate text-[10px] text-slate-500">{project.song} · {project.clips} clips</span>
            </span>
            {project.id === activeId && <Check size={14} className="shrink-0 text-emerald-400"/>}
          </button>
          <button type="button" role="menuitem" disabled={busy} aria-label={'Delete '+project.name}
            title={'Delete '+project.name+' · '+new Date(project.updatedAt).toLocaleString()}
            onClick={() => askDelete(project)} className="mr-1 shrink-0 rounded p-2 text-slate-400 hover:bg-red-950/60 hover:text-red-300 focus-visible:outline-2 focus-visible:outline-red-400 disabled:opacity-40">
            <Trash2 size={14}/>
          </button></div>)}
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
          <Dialog.Title className="text-sm font-semibold">{dialog === 'delete' ? 'Delete project?' : dialog === 'open' ? 'Open saved project?' : dialog === 'new' ? 'Create a project' : dialog === 'save' ? 'Save project' : 'Save a copy'}</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-slate-400">
            {dialog === 'delete' ? 'Delete "'+target?.name+'"? This removes its saved snapshot. Your open workspace is not cleared.' :
              dialog === 'open' ? 'Open "'+target?.name+'"? Save your current workspace first, or open without saving its changes.' :
              dialog === 'new' ? 'Create a fresh project. You can save the current draft first or start without saving it.' : 'Choose a name for this saved workspace.'}
          </Dialog.Description>
          {needsName && <input autoFocus value={name} maxLength={100} disabled={busy} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
            aria-label="Project name" className="mt-3 w-full rounded-md border border-[#34404c] bg-[#0a0f15] px-3 py-2 text-sm outline-none focus:border-emerald-500"/>}
          {error && <p role="alert" className="mt-2 text-xs text-red-300 break-words">{error}</p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild><button type="button" disabled={busy} className={action}>Cancel</button></Dialog.Close>
            {confirmSave && <button type="button" disabled={busy || (needsName && !name.trim())} onClick={() => void submit(false)} className={action+' text-amber-300'}>
              {dialog === 'open' ? 'Open without saving' : 'Create without saving'}
            </button>}
            <button type="button" disabled={busy || (needsName && !name.trim())} onClick={() => void submit()} className={action+(dialog==='delete'?' border-red-700/60 text-red-300':' border-emerald-700/60 text-emerald-300')}>
              {busy ? <Loader2 size={13} className="animate-spin"/> : dialog==='delete'?<Trash2 size={13}/>:<Check size={13}/>}
              {dialog === 'delete' ? 'Delete project' : dialog === 'open' ? 'Save & open' : dialog === 'new' ? (confirmSave?'Save & create':'Create project') : dialog === 'save' ? 'Save project' : 'Save copy'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
