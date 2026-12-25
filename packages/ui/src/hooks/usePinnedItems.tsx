/**
 * usePinnedItems — maps pin/unpin actions to sidebar section add/remove.
 *
 * Since V7, individual nav items are sidebar sections (e.g. '/', '/dashboard').
 * "Pinning" an item = adding it as a section to LayoutConfig.
 * "Unpinning" = removing that section.
 * Reordering preserves saved data-section options and non-route controls.
 *
 * If a nav item's path matches a data section route (e.g. '/workflows' → 'workflows'),
 * the data section ID is used instead to avoid duplicates.
 */
import { useLayoutConfig } from './useLayoutConfig';
import { SIDEBAR_DATA_SECTIONS, isNavItemSection } from '../constants/sidebar-sections';
import {
  DEFAULT_SIDEBAR_SECTIONS,
  SECTION_DEFAULT_STYLES,
  type SidebarSectionConfig,
} from '../types/layout-config';

/** Map nav item path → data section ID if the route matches (e.g. '/workflows' → 'workflows') */
const ROUTE_TO_DATA_SECTION = new Map<string, string>(
  Object.entries(SIDEBAR_DATA_SECTIONS).map(([id, def]) => [def.route, id])
);

/** Resolve a nav item path to the correct section ID (data section if exists, path otherwise) */
function resolveToSectionId(path: string): string {
  return ROUTE_TO_DATA_SECTION.get(path) ?? path;
}

/**
 * Nav path a sidebar section stands for: the path itself for nav item sections,
 * the registry route for data sections (e.g. 'extensions' → '/skills'), else null.
 */
function sectionToPath(sectionId: string): string | null {
  if (isNavItemSection(sectionId)) return sectionId;
  return Object.hasOwn(SIDEBAR_DATA_SECTIONS, sectionId)
    ? SIDEBAR_DATA_SECTIONS[sectionId]!.route
    : null;
}

export function usePinnedItems() {
  const { getSidebarSections, setConfig } = useLayoutConfig();

  const sections = [...getSidebarSections()].sort((a, b) => a.order - b.order);
  // "Pinned" items = nav item path sections + data sections that were added via pin.
  // A path can be represented by both (default config has '/claws' and 'claws'), so dedupe.
  const pinnedItems = [
    ...new Set(sections.map((s) => sectionToPath(s.id)).filter((p): p is string => p !== null)),
  ];

  return {
    pinnedItems,
    setPinnedItems: (updater: string[] | ((prev: string[]) => string[])) => {
      setConfig((prev) => {
        const currentSections = [...(prev.sidebar.sections ?? DEFAULT_SIDEBAR_SECTIONS)].sort(
          (a, b) => a.order - b.order
        );
        const current = [
          ...new Set(
            currentSections.map((s) => sectionToPath(s.id)).filter((p): p is string => p !== null)
          ),
        ];
        const next = [...new Set(typeof updater === 'function' ? updater(current) : updater)];
        // Retain every saved data-section option, including legacy duplicate representations.
        const orderedPins: SidebarSectionConfig[] = next.flatMap((path) => {
          const existing = currentSections.filter((s) => sectionToPath(s.id) === path);
          if (existing.length) return existing;
          const id = resolveToSectionId(path);
          return [{ id, order: 0, style: SECTION_DEFAULT_STYLES[id] ?? 'accordion' }];
        });
        let pinIndex = 0;
        const ordered = currentSections
          .filter((s) => {
            const path = sectionToPath(s.id);
            return path === null || next.includes(path);
          })
          .map((s) => (sectionToPath(s.id) === null ? s : orderedPins[pinIndex++]!));
        ordered.push(...orderedPins.slice(pinIndex));
        return {
          ...prev,
          sidebar: { ...prev.sidebar, sections: ordered.map((s, order) => ({ ...s, order })) },
        };
      });
    },
  };
}
