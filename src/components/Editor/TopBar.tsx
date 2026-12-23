import React, { useEffect, useRef, useState } from 'react';
import { useStore, AspectRatio } from '../../store/useStore';
import { 
  Download, Music, AlignLeft, Disc3, Film, Keyboard, Monitor, SlidersHorizontal, Piano, Youtube
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { StudioButton } from '../ui/StudioButton';
import { AudioSourceModal } from '../Audio/AudioSourceModal';
import { GlobalProjectSwitcher } from './GlobalProjectSwitcher';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';

interface TopBarProps {
  onExport: () => void;
  onOpenAudioModal?: () => void;
  onOpenShortcutsModal?: () => void;
}

export function TopBar({ onExport, onOpenAudioModal, onOpenShortcutsModal }: TopBarProps) {
  const activeTab = useStore(s => s.activeTab);
  const setActiveTab = useStore(s => s.setActiveTab);
  const aspectRatio = useStore(s => s.aspectRatio);
  const setAspectRatio = useStore(s => s.setAspectRatio);
  const activeColor = useStore(s => s.visualizerSettings?.color) || '#00e676';

  const [isAudioModalOpen, setIsAudioModalOpen] = useState(false);
  const studioNavRef = useRef<HTMLElement>(null);

  // Keep the active studio visible without shifting the entire page.
  useEffect(() => {
    const nav = studioNavRef.current;
    const selected = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !selected) return;
    const destination = selected.offsetLeft - nav.offsetLeft - (nav.clientWidth - selected.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, destination), behavior: 'smooth' });
  }, [activeTab]);


  const workspaces = [
    {
      id: 'lrc' as const,
      label: 'LRC Studio',
      title: 'LRC Studio — Lyrics & Word-Level Timestamping',
      icon: AlignLeft
    },
    {
      id: 'lyrics' as const,
      label: 'Lyrics Video',
      title: 'Lyrics Video — Typography & Visualizer Canvas',
      icon: Disc3
    },
    {
      id: 'mv-studio' as const,
      label: 'MV Studio',
      title: 'MV Studio — Cinematic Multi-Track Video Timeline',
      icon: Film
    },
    {
      id: 'daw' as const,
      label: 'Music Studio',
      title: 'Music Studio — Multitrack DAW, instruments, samples and mixing',
      icon: Piano
    },
    {
      id: 'audio-lab' as const,
      label: 'Audio Lab',
      title: 'Audio Lab — Mastering, A/B Comparison & Provenance',
      icon: SlidersHorizontal
    },
    {
      id: 'youtube-audio' as const,
      label: 'YouTube Audio',
      title: 'YouTube Audio — Extract authorized media to MP3 or WAV',
      icon: Youtube
    }
  ];

  return (
    <header
      id="top-application-bar"
      aria-label="Application Top Bar"
      className="min-h-12 w-full min-w-0 bg-[#0b0d10] border-b border-[#232933] flex items-center justify-between gap-1 px-1.5 sm:gap-2 sm:px-3 z-30 shrink-0 select-none text-[#f0f3f6] overflow-hidden"
    >
      {/* LEFT: Branding + Studio Switcher Tabs */}
      <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
        {/* Joelizer Wordmark */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Audio Waveform Emblem */}
          <div className="w-5 h-5 rounded bg-[#161a20] border border-[#262c37] flex items-center justify-center p-0.5">
            <svg viewBox="0 0 24 24" className="w-full h-full" style={{ color: activeColor }} fill="currentColor">
              <rect x="2" y="10" width="2" height="4" rx="1" />
              <rect x="6" y="6" width="2" height="12" rx="1" />
              <rect x="10" y="3" width="2" height="18" rx="1" />
              <rect x="14" y="7" width="2" height="10" rx="1" />
              <rect x="18" y="11" width="2" height="2" rx="1" />
            </svg>
          </div>

          <div className="hidden md:flex items-baseline gap-1">
            <span className="font-display font-bold text-xs tracking-wider text-[#f0f3f6]">
              JOELIZER
            </span>
            <span 
              className="text-[9px] font-mono font-semibold tracking-widest hidden md:inline"
              style={{ color: activeColor }}
            >
              PRO
            </span>
          </div>
        </div>

        <GlobalProjectSwitcher />

        <div className="h-4 w-[1px] bg-[#232933] hidden xs:block" />

        {/* Swipeable mobile navigation: desktop tabs remain unchanged. */}
        <nav
          ref={studioNavRef}
          aria-label="Studio Navigation"
          className="flex flex-1 min-w-0 items-center overflow-x-auto overscroll-x-contain touch-pan-x no-scrollbar bg-[#12161c] border border-[#232933] rounded-lg p-0.5 gap-0.5 scroll-smooth snap-x snap-proximity"
        >
          {workspaces.map(ws => {
            const isActive = activeTab === ws.id;
            const Icon = ws.icon;

            return (
              <StudioButton
                variant="tab"
                size="compact"
                active={isActive}
                key={ws.id}
                id={`topbar-tab-${ws.id}`}
                type="button"
                onClick={() => setActiveTab(ws.id)}
                title={ws.title}
                aria-current={isActive ? "page" : undefined}
                className="shrink-0 whitespace-nowrap snap-center px-2 sm:px-3"
              >
                <Icon
                  size={13}
                  className="transition-colors shrink-0"
                  style={isActive ? { color: activeColor } : undefined}
                  strokeWidth={isActive ? 2.2 : 1.8}
                />
                <span className="font-medium tracking-wide">
                  {ws.label}
                </span>
              </StudioButton>
            );
          })}
        </nav>
      </div>

      {/* RIGHT: Aspect Ratio, Audio Modal Trigger, Shortcuts, and Export */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 min-w-0">
        {/* Aspect Ratio Selector Dropdown */}
        <div className="flex items-center">
          <Select value={aspectRatio} onValueChange={(val: AspectRatio) => setAspectRatio(val)}>
            <SelectTrigger
              id="topbar-aspect-ratio-select"
              className="h-8 min-w-0 max-w-[75px] sm:max-w-none rounded-lg border border-[#323b49] bg-[#171e26] px-2 sm:px-2.5 text-[11px] font-mono font-semibold text-[#e4e8ed] hover:border-[#4a5768] hover:bg-[#222c38] flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              title="Change Canvas Aspect Ratio"
            >
              <Monitor size={12} style={{ color: activeColor }} />
              <span className="sm:hidden">{aspectRatio}</span>
              <span className="hidden sm:inline"><SelectValue placeholder="Ratio" /></span>
            </SelectTrigger>
            <SelectContent className="bg-[#12161c] border-[#232933] text-[#f0f3f6] text-[11px] font-mono z-50">
              <SelectItem value="16:9">16:9 (Landscape)</SelectItem>
              <SelectItem value="9:16">9:16 (Shorts/TikTok)</SelectItem>
              <SelectItem value="1:1">1:1 (Square)</SelectItem>
              <SelectItem value="4:5">4:5 (Portrait)</SelectItem>
              <SelectItem value="3:4">3:4 (Vertical)</SelectItem>
              <SelectItem value="4:3">4:3 (Standard)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Audio Manager Button */}
        <StudioButton
          variant="secondary"
          size="compact"
          id="topbar-audio-btn"
          type="button"
          onClick={() => {
            if (onOpenAudioModal) onOpenAudioModal();
            else setIsAudioModalOpen(true);
          }}
          className="px-2 sm:px-2.5"
          title="Open Audio & Track Library"
        >
          <Music size={12} style={{ color: activeColor }} />
          <span className="hidden sm:inline">Audio</span>
        </StudioButton>

        {/* Shortcuts Button */}
        {onOpenShortcutsModal && (
          <StudioButton
            variant="secondary"
            size="compact"
            id="topbar-shortcuts-btn"
            type="button"
            onClick={onOpenShortcutsModal}
            className="hidden sm:inline-flex px-2"
            title="Keyboard Shortcuts [?]"
          >
            <Keyboard size={12} />
            <span className="hidden md:inline font-mono">?</span>
          </StudioButton>
        )}

        {/* Primary Export Button */}
        <StudioButton
          variant="primary"
          size="compact"
          id="topbar-export-btn"
          type="button"
          onClick={onExport}
          className="px-1.5 sm:px-3.5"
          title="Export Video / Audio Production"
        >
          <Download size={12} strokeWidth={2.5} />
          <span className="hidden min-[380px]:inline">Export</span>
        </StudioButton>
      </div>

      <AudioSourceModal
        isOpen={isAudioModalOpen}
        onClose={() => setIsAudioModalOpen(false)}
      />
    </header>
  );
}
