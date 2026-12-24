/** Reusable scheduled profiles. One-shot work belongs in Chat profiles or Tasks. */
import type { ProfileDraft } from './profile-deployment';

export interface AgentTemplate extends ProfileDraft {
  id: string;
  emoji: string;
  role: string;
  description: string;
  useCases: string[];
  personality: string;
  tools: string[];
  skills: string[];
  heartbeatInterval: string;
  autonomyLevel: number;
  tags: string[];
}

export const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    id: 'morning-briefer', name: 'Daily Briefing', emoji: '🌅', role: 'Daily planning',
    description: 'Review saved tasks and calendar events, then write one concise briefing note.',
    useCases: ['Plan the day from actual tasks and calendar records', 'Identify overdue work without changing the records'],
    personality: 'Concise, organized, and factual. Clearly distinguish missing data from completed work.',
    mission: 'Review my pending tasks and upcoming calendar events. Highlight overdue work, deadlines, and the next actions. Use only records returned by the tools. Create one concise briefing note; if records are unavailable, say so clearly.',
    tools: ['list_tasks', 'list_calendar_events', 'create_note'], skills: [],
    heartbeatInterval: '0 9 * * *', autonomyLevel: 2, tags: ['daily', 'tasks', 'calendar'],
  },
  {
    id: 'news-scanner', name: 'Saved Source Monitor', emoji: '🔎', role: 'Source research',
    description: 'Review bookmarked web sources and record changes with source links.',
    useCases: ['Follow up to five saved web sources', 'Compare new facts with previous research memories'],
    personality: 'Methodical and source-led. Never invent sources, subjects, or findings.',
    mission: 'Review up to five URLs from my saved bookmarks. Fetch relevant pages, compare findings with stored research memories, and create a concise note containing source links and new facts. Store useful new facts as memories. If there are no saved sources, report that setup is needed instead of inventing a subject.',
    tools: ['list_bookmarks', 'fetch_web_page', 'search_memories', 'create_memory', 'create_note'], skills: [],
    heartbeatInterval: '0 10 * * 1-5', autonomyLevel: 2, tags: ['research', 'bookmarks', 'sources'],
  },
  {
    id: 'weekly-review', name: 'Weekly Review', emoji: '🗓️', role: 'Progress review',
    description: 'Summarize recorded progress and open tasks in a weekly review note.',
    useCases: ['Review unfinished work each week', 'Turn saved memories and task records into a practical next-step list'],
    personality: 'Practical, concise, and evidence-led. Do not claim progress without a supporting record.',
    mission: 'Review my task records and relevant saved memories for the past week. Summarize recorded progress, unfinished work, and blockers. Create one weekly review note with suggested next actions. Clearly identify missing records and do not change task status or invent completed work.',
    tools: ['list_tasks', 'search_memories', 'create_note'], skills: [],
    heartbeatInterval: '0 17 * * 5', autonomyLevel: 2, tags: ['weekly', 'tasks', 'review'],
  },
];
