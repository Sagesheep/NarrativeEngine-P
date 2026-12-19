import { InjectionQuickControls } from './injections/InjectionQuickControls';
import { normalizeInjections } from '../services/payload/promptInjections';
import { normalizePromptOverrides } from '../services/prompts/promptRegistry';
import { PromptModificationTab } from './prompts/PromptModificationTab';
import { useMemo, useState, useSyncExternalStore } from 'react';
import {
    Archive, BookOpen, Brain, ChevronDown, ChevronRight, Database, FileText,
    FileCode, Image as ImageIcon, MapPin, Pin, ScrollText, SlidersHorizontal, Sparkles, UserCircle, Users, Workflow,
} from './icons/narrativeIcons';
import { useAppStore } from '../store/useAppStore';
import type { ContextScreenId } from '../store/slices/uiSlice';
import { RulesTab } from './context-drawer/RulesTab';
import { LoreTab } from './context-drawer/LoreTab';
import { GlossaryTab } from './context-drawer/GlossaryTab';
import { EnginesTab } from './context-drawer/EnginesTab';
import { ChapterTab } from './context-drawer/ChapterTab';
import { MemoryTab } from './context-drawer/MemoryTab';
import { DirectorModeControl } from './context-drawer/DirectorModeControl';
import { ScreenLightbox } from './ScreenLightbox';
import {
    readRegion, subscribeToRegion, isHeaderStatusEntry,
    type RegisteredChromeEntry,
} from '../services/mods/mounts/mountRegistry';
import { resolveModText } from '../services/mods/mounts/chromeRenderers';
import { buildGallery } from '../services/gallery/galleryIndex';
import { useTranslation } from '../i18n/useTranslation';

type GroupId = 'story' | 'world' | 'play' | 'gallery' | 'injections' | 'prompts' | 'mods';
type NavIcon = typeof ScrollText;

interface NavLeaf {
    id: string;
    label: string;
    icon: NavIcon;
    badge?: number;
    onSelect: () => void;
}

// WO-screen-modernization §A-2 — `rules-mgr` is gone. Rules Manager merged
// into System Context as the [Write | Retrieval] segmented control. The nav
// drawer's screen map and the ContextScreenId type no longer carry it.
const CONTEXT_LEAVES: Record<ContextScreenId, Omit<NavLeaf, 'onSelect'>> = {
    sys: { id: 'sys', label: 'System Context', icon: ScrollText },
    world: { id: 'world', label: 'Lore', icon: Database },
    eng: { id: 'eng', label: 'Engine Tuning', icon: Sparkles },
    chpt: { id: 'chpt', label: 'Chapters', icon: BookOpen },
    mem: { id: 'mem', label: 'Memory', icon: Brain },
    glossary: { id: 'glossary', label: 'Glossary', icon: BookOpen },
    prompts: { id: 'prompts', label: 'Prompt Modification', icon: FileCode },
};

const GROUPS: Array<{ id: GroupId; label: string; icon: NavIcon }> = [
    { id: 'story', label: 'Story', icon: FileText },
    { id: 'world', label: 'World', icon: Database },
    { id: 'play', label: 'Play', icon: Sparkles },
    { id: 'gallery', label: 'Gallery', icon: ImageIcon },
    { id: 'injections', label: 'Injection Modifier', icon: SlidersHorizontal },
    { id: 'prompts', label: 'Prompt Modification', icon: FileCode },
    { id: 'mods', label: 'Mods', icon: Workflow },
];

function useHeaderEntries(): readonly RegisteredChromeEntry[] {
    return useSyncExternalStore(
        (listener) => subscribeToRegion('header.actions', listener),
        () => readRegion('header.actions'),
        () => readRegion('header.actions'),
    );
}

function NavRow({ leaf }: { leaf: NavLeaf }) {
    const Icon = leaf.icon;
    return (
        <button
            type="button"
            onClick={leaf.onSelect}
            className="w-full flex items-center gap-2 px-4 py-2 text-left text-[11px] text-text-dim hover:text-terminal hover:bg-terminal/5 transition-colors"
        >
            <Icon size={14} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{leaf.label}</span>
            {leaf.badge !== undefined && (
                <span className="min-w-[18px] px-1.5 py-0.5 rounded-full bg-terminal/15 text-terminal text-[9px] font-mono text-center">
                    {leaf.badge}
                </span>
            )}
        </button>
    );
}

export function ContextNavigationDrawer() {
    const drawerOpen = useAppStore((s) => s.drawerOpen);
    const toggleDrawer = useAppStore((s) => s.toggleDrawer);
    const contextScreen = useAppStore((s) => s.contextScreen);
    const openContextScreen = useAppStore((s) => s.openContextScreen);
    const closeContextScreen = useAppStore((s) => s.closeContextScreen);
    const chaptersCount = useAppStore((s) => s.chapters.length);
    const npcCount = useAppStore((s) => s.npcLedger.length);
    const placesCount = useAppStore((s) => s.locationLedger.length);
    const glossaryCount = useAppStore((s) => s.context.glossary?.length ?? 0);
    const campaignId = useAppStore((s) => s.activeCampaignId);
    const glossaryDraftName = useAppStore((s) => s.glossaryDraftName);
    const pinnedCount = useAppStore((s) => s.pinnedExcerpts.length);
    const galleryMessages = useAppStore((s) => s.messages);
    const galleryUploads = useAppStore((s) => s.context.galleryUploads);
    const generatedCount = useMemo(
        () => buildGallery(galleryMessages, galleryUploads, 'generated').length,
        [galleryMessages, galleryUploads],
    );
    const uploadedCount = useMemo(
        () => buildGallery(galleryMessages, galleryUploads, 'uploaded').length,
        [galleryMessages, galleryUploads],
    );
    const injectionCount = useAppStore(s => normalizeInjections(s.context.promptInjections).filter(item => item.enabled && item.content.trim() && item.triggers.length).length);
    const promptOverrideCount = useAppStore(s => Object.keys(normalizePromptOverrides(s.context.promptOverrides) ?? {}).length);
    const headerEntries = useHeaderEntries();
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState<Record<GroupId, boolean>>({
        story: true, world: true, play: true, gallery: false, injections: true, prompts: true, mods: false,
    });

    const modEntries = useMemo(
        () => headerEntries.filter((entry) => entry.mod !== undefined && !isHeaderStatusEntry(entry)),
        [headerEntries],
    );
    const modCount = useMemo(() => new Set(modEntries.map((entry) => entry.mod?.id)).size, [modEntries]);
    const modT = t as unknown as (key: string, vars?: Record<string, string | number>) => string;

    const legacyLeaves: Record<GroupId, NavLeaf[]> = {
        story: [
            { ...CONTEXT_LEAVES.sys, onSelect: () => openContextScreen('sys') },
            { ...CONTEXT_LEAVES.chpt, badge: chaptersCount, onSelect: () => openContextScreen('chpt') },
            { ...CONTEXT_LEAVES.mem, onSelect: () => openContextScreen('mem') },
        ],
        world: [
            { id: 'npcs', label: 'NPCs', icon: Users, badge: npcCount, onSelect: () => useAppStore.getState().toggleNPCLedger() },
            { id: 'places', label: 'Locations', icon: MapPin, badge: placesCount, onSelect: () => useAppStore.getState().toggleLocationLedger() },
            { ...CONTEXT_LEAVES.world, onSelect: () => openContextScreen('world') },
            { ...CONTEXT_LEAVES.glossary, badge: glossaryCount, onSelect: () => useAppStore.getState().openGlossary() },
        ],
        play: [
            { id: 'character', label: 'Character', icon: UserCircle, onSelect: () => useAppStore.getState().togglePCPanel() },
            { id: 'pinned', label: 'Pinned', icon: Pin, badge: pinnedCount, onSelect: () => useAppStore.getState().togglePinnedMemories() },
            { ...CONTEXT_LEAVES.eng, onSelect: () => openContextScreen('eng') },
        ],
        // Image Gallery: two sources, two leaves. Counts are live — scene images
        // are derived from message attachments, not stored (galleryIndex.ts).
        gallery: [
            { id: 'gallery-generated', label: 'AI Generated', icon: Sparkles, badge: generatedCount, onSelect: () => useAppStore.getState().openGallery('generated') },
            { id: 'gallery-uploaded', label: 'Uploaded', icon: ImageIcon, badge: uploadedCount, onSelect: () => useAppStore.getState().openGallery('uploaded') },
        ],
        injections: [],
        // Per-campaign replacements for the built-in AI prompts (services/prompts/promptCatalog.ts).
        prompts: [
            { id: 'prompts-edit', label: 'Edit prompts', icon: FileCode, badge: promptOverrideCount, onSelect: () => openContextScreen('prompts') },
        ],
        mods: modEntries.map((entry) => ({
            id: entry.qualifiedId,
            label: resolveModText(entry.mod!.id, entry.entry.label, modT) ?? entry.mod!.name,
            icon: FileText,
            onSelect: () => { Promise.resolve(entry.entry.onSelect(entry.context)).catch(() => undefined); },
        })),
    };

    // WO-screen-modernization §A-2 — `rules-mgr` is no longer a separate
    // screen. RulesTab hosts the [Write | Retrieval] segmented control and
    // embeds RulesManagerTab for the Retrieval mode, so there is one
    // destination instead of two. `RulesTab` takes no `onOpenManager` prop.
    const screenContent = contextScreen === 'prompts'
        ? <PromptModificationTab key={campaignId ?? ''} />
        : contextScreen === 'glossary'
        ? <GlossaryTab key={`${campaignId}:${glossaryDraftName}`} initialName={glossaryDraftName} />
        : contextScreen === 'sys'
        ? <RulesTab />
        : contextScreen === 'world'
            ? <LoreTab />
            : contextScreen === 'eng'
                ? <EnginesTab />
                : contextScreen === 'chpt'
                    ? <ChapterTab />
                    : contextScreen === 'mem'
                        ? <MemoryTab />
                        : null;
    const screenTitle = contextScreen ? CONTEXT_LEAVES[contextScreen].label : '';

    return (
        <>
            {drawerOpen && (
                <aside data-ui="drawer" className="w-72 max-w-[85vw] bg-surface border-r border-border flex flex-col overflow-hidden shrink-0">
                    <div className="px-4 py-3 border-b border-border flex items-center justify-between shrink-0">
                        <h2 className="text-[11px] text-terminal uppercase tracking-[0.25em] font-bold">◆ CONTEXT</h2>
                        <button type="button" onClick={toggleDrawer} className="text-text-dim hover:text-terminal text-xs uppercase tracking-wider" title={t('header.drawer.close')} aria-label={t('header.drawer.close')}>×</button>
                    </div>
                    <nav aria-label="Context navigation" className="flex-1 overflow-y-auto py-2">
                        {GROUPS.map((group) => {
                            const GroupIcon = group.icon;
                            const isExpanded = expanded[group.id];
                            const groupBadge = group.id === 'injections' ? injectionCount : group.id === 'prompts' && promptOverrideCount > 0 ? promptOverrideCount : group.id === 'mods' && modCount > 0 ? modCount : undefined;
                            return (
                                <section key={group.id}>
                                    <button
                                        type="button"
                                        onClick={() => setExpanded((current) => ({ ...current, [group.id]: !current[group.id] }))}
                                        className="w-full flex items-center gap-2 px-3 py-2 text-[10px] text-text-primary uppercase tracking-[0.18em] font-bold hover:text-terminal transition-colors"
                                        aria-expanded={isExpanded}
                                    >
                                        {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                        <GroupIcon size={13} />
                                        <span className="flex-1 text-left">{group.label}</span>
                                        {groupBadge !== undefined && <span className="text-terminal font-mono">{groupBadge}</span>}
                                    </button>
                                    {isExpanded && (group.id === 'injections' ? <InjectionQuickControls /> : <div data-motion="reveal" className="pb-1">{legacyLeaves[group.id].map((leaf) => <NavRow key={leaf.id} leaf={leaf} />)}{group.id === 'story' && <DirectorModeControl />}</div>)}
                                </section>
                            );
                        })}
                        <div className="my-2 border-t border-border" />
                        <NavRow leaf={{ id: 'backups', label: 'Backups', icon: Archive, onSelect: () => useAppStore.getState().toggleBackupModal() }} />
                        <NavRow leaf={{ id: 'blocks', label: 'Blocks', icon: Workflow, onSelect: () => useAppStore.getState().toggleBlockView() }} />
                    </nav>
                </aside>
            )}
            {contextScreen && (
                <ScreenLightbox
                    title={screenTitle}
                    onClose={closeContextScreen}
                    // These are full working surfaces (a ~3,000-token editor, a
                    // chunk manager, card collections), not dialogs. The default
                    // 90vw/90vh left a ring of backdrop the content could have
                    // used — on a 2133x1200 viewport that measured 213x120px of
                    // margin around a screen whose editor still wanted more room.
                    size="full"
                    // WO-screen-modernization §1 + §A-1 — width is per-screen,
                    // assigned by the shape classification.
                    //   - System Context (sys) is `wide`: §A-1 lays it out as an
                    //     asymmetric 2fr/1fr grid (rules editor LEFT fills height;
                    //     Active Scene Note + Diagnostics RIGHT). The grid needs
                    //     the panel width — `form`'s 1024px cap would squeeze
                    //     the editor to ~683px and re-create the narrow-porthole
                    //     complaint. The editor's own column width self-limits.
                    //   - Collection screens (Lore, Chapters, Engine Tuning) are
                    //     `wide` — their contents tile into card grids that fill
                    //     the width.
                    //   - Memory is `form` — a single-column editor.
                    width={
                        contextScreen === 'sys'
                        || contextScreen === 'world'
                        || contextScreen === 'chpt'
                        || contextScreen === 'eng'
                        || contextScreen === 'prompts'
                            ? 'wide'
                            : 'form'
                    }
                >
                    {screenContent}
                </ScreenLightbox>
            )}
        </>
    );
}
