/**
 * Centralized localStorage key registry.
 * Prevents typos and makes it easy to find all persisted state.
 */
export const STORAGE_KEYS = {
  THEME: 'theme',
  SETUP_COMPLETE: 'ownpilot-setup-complete',
  BRIEFING_MODEL: 'briefing-model-preference',
  DESKTOP_NOTIFICATIONS: 'ownpilot-desktop-notifications',
  DEBUG_DRAWER: 'ownpilot-debug-drawer',
  MINI_CHAT_OPEN: 'ownpilot-mini-chat-open',
  SIDEBAR_PINNED: 'ownpilot-sidebar-pinned', // string[] of pinned route paths (e.g. ['/', '/dashboard', '/customize'])
  SIDEBAR_COLLAPSED: 'ownpilot-sidebar-collapsed',
  SIDEBAR_GROUP_COLLAPSE: 'ownpilot-sidebar-group-state',
  WORKFLOW_TOOLS_COLLAPSED: 'ownpilot-workflow-tools-collapsed',
  NAV_GROUPS: 'ownpilot_nav_groups', // legacy key — kept for migration compat, replaced by SIDEBAR_PINNED
  GROUP_COLLAPSE: 'ownpilot-customize-group-state', // Record<string, boolean> — group open/closed state in CustomizePage
  HEADER_ITEMS: 'ownpilot-header-items', // HeaderItemConfig[] — pinned items/groups in header bar
  LAYOUT_CONFIG: 'ownpilot-layout-config', // LayoutConfig — header/sidebar display preferences
  STATS_PANEL_TAB: 'ownpilot-stats-panel-tab', // 'stats' | 'chat' — active tab in StatsPanel
  CHAT_PROVIDER: 'ownpilot-chat-provider', // last-selected provider ID (persists across page reloads)
  CHAT_MODEL: 'ownpilot-chat-model', // last-selected model ID (persists across page reloads)
  CHAT_SESSION_ID: 'ownpilot-chat-session-id', // active conversation ID (persists across page reloads)
  AUTO_COMPACT_DISABLED: 'ownpilot-auto-compact-disabled', // '1' when the user opted out of the auto-compact banner
} as const;
