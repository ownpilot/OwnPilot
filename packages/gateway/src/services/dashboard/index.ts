/**
 * Dashboard Service
 *
 * Aggregates data from all repositories for the daily briefing
 * and generates AI-powered summaries using LLM.
 *
 * Implementation split:
 * - dashboard-types.ts:    All interfaces for briefing data model
 * - dashboard-briefing.ts: AI generation, cache, prompt, parsing
 * - dashboard.ts:          DashboardService class (this file)
 */

import {
  TasksRepository,
  CalendarRepository,
  HabitsRepository,
  CostsRepository,
  NotesRepository,
  type Task,
  type CalendarEvent,
  type Goal,
  type GoalStep,
  type Trigger,
  type TriggerHistory,
  type Note,
  type Plan,
} from '../../db/repositories/index.js';
import { type CustomTableSchema } from '../../db/repositories/custom/data.js';
import {
  getMemoryService,
  getGoalService,
  getTriggerService,
  getDatabaseService,
  getPlanService,
  type IDatabaseService,
  type ServiceMemoryEntry,
} from '@ownpilot/core/services';
import { getLog } from '../log.js';

// Re-export types and briefing utilities for backward compatibility
export type {
  TasksSummary,
  CalendarSummary,
  GoalsSummary,
  TriggersSummary,
  MemoriesSummary,
  HabitProgressItem,
  HabitProgress,
  HabitsSummary,
  NotesSummary,
  CostSummaryData,
  CostsSummary,
  CustomTableSummaryItem,
  CustomDataSummary,
  PlansSummary,
  DailyBriefingData,
  AIBriefing,
  BriefingResponse,
} from './types.js';
export {
  calculateDataHash,
  briefingCache,
  generateFallbackBriefing,
  parseAIResponse,
  buildBriefingPrompt,
} from './briefing.js';

import type {
  DailyBriefingData,
  AIBriefing,
  HabitProgress,
  HabitProgressItem,
  CostSummaryData,
  CustomDataSummary,
  CustomTableSummaryItem,
  AgenticSummary,
} from './types.js';
import { generateAIBriefing, generateAIBriefingStreaming, briefingCache } from './briefing.js';

const log = getLog('DashboardService');

// ============================================================================
// Dashboard Service
// ============================================================================

export class DashboardService {
  private userId: string;

  constructor(userId = 'default') {
    this.userId = userId;
  }

  /**
   * Aggregate all data for the daily briefing
   */
  async aggregateDailyData(): Promise<DailyBriefingData> {
    const tasksRepo = new TasksRepository(this.userId);
    const calendarRepo = new CalendarRepository(this.userId);
    const goalService = getGoalService();
    const triggerService = getTriggerService();
    const memoryService = getMemoryService();
    const habitsRepo = new HabitsRepository(this.userId);
    const costsRepo = new CostsRepository();
    const notesRepo = new NotesRepository(this.userId);
    const customDataService = getDatabaseService();
    const planService = getPlanService();

    // LOCAL-day basis — task dueDate values are user-local 'YYYY-MM-DD'
    // strings (round 18: the UTC-derived date misfiled yesterday-local tasks
    // as dueToday and dropped today-local tasks after local midnight).
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;

    // Each section is wrapped so a single data source failure doesn't crash the entire briefing

    // Tasks
    let pendingTasks: Task[] = [];
    let dueTodayTasks: Task[] = [];
    let overdueTasks: Task[] = [];
    let taskTotal = 0;
    try {
      // Previous LOCAL calendar day — `now - 24h` is not that across a DST
      // change (25h day: yesterday = today; after a 23h day: two days ago).
      const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const yesterday = `${yesterdayDate.getFullYear()}-${String(
        yesterdayDate.getMonth() + 1
      ).padStart(2, '0')}-${String(yesterdayDate.getDate()).padStart(2, '0')}`;
      [pendingTasks, dueTodayTasks, overdueTasks, taskTotal] = await Promise.all([
        tasksRepo.list({ status: ['pending', 'in_progress'], limit: 50 }),
        tasksRepo.list({
          status: ['pending', 'in_progress'],
          dueAfter: today,
          dueBefore: today,
          limit: 50,
        }),
        tasksRepo.list({ status: ['pending', 'in_progress'], dueBefore: yesterday, limit: 50 }),
        // The list above is capped at 50 rows; the count must not be.
        tasksRepo.count({ status: ['pending', 'in_progress'] }),
      ]);
    } catch (err) {
      log.error('[DashboardService] Failed to load tasks:', err);
    }

    // Calendar
    let todayEvents: CalendarEvent[] = [];
    let upcomingEvents: CalendarEvent[] = [];
    try {
      [todayEvents, upcomingEvents] = await Promise.all([
        calendarRepo.getToday(),
        calendarRepo.getUpcoming(7),
      ]);
    } catch (err) {
      log.error('[DashboardService] Failed to load calendar:', err);
    }

    // Goals
    let activeGoals: Goal[] = [];
    let nextActions: Array<GoalStep & { goalTitle: string }> = [];
    let goalStats = { activeCount: 0, averageProgress: 0, overdueCount: 0 };
    try {
      let repoStats: Awaited<ReturnType<typeof goalService.getStats>>;
      [activeGoals, nextActions, repoStats] = await Promise.all([
        goalService.getActive(this.userId, 10),
        goalService.getNextActions(this.userId, 5),
        goalService.getStats(this.userId),
      ]);
      // Stats come from the repository over ALL active goals (overdue = due
      // strictly before the local today). Recomputing them from the top-10
      // list undercounted, and `g.dueDate < today` was always false at
      // runtime — the TIMESTAMP column arrives as a Date, not a string.
      goalStats = {
        activeCount: repoStats.byStatus.active,
        averageProgress: repoStats.averageProgress,
        overdueCount: repoStats.overdueCount,
      };
    } catch (err) {
      log.error('[DashboardService] Failed to load goals:', err);
    }

    // Triggers
    let allTriggers: Trigger[] = [];
    let triggerHistory: TriggerHistory[] = [];
    try {
      const [triggers, historyResult] = await Promise.all([
        triggerService.listTriggers(this.userId),
        triggerService.getRecentHistory(this.userId, { limit: 10 }),
      ]);
      allTriggers = triggers;
      triggerHistory = historyResult.history;
    } catch (err) {
      log.error('[DashboardService] Failed to load triggers:', err);
    }
    const enabledTriggers = allTriggers.filter((t) => t.enabled);
    // "Scheduled today" = nextFire falls within the LOCAL day window (instant
    // comparison). Comparing nextFire's UTC day-string against the local-day
    // `today` (a leftover from before `today` was localized in round 18)
    // misclassified every trigger in the first |offset| hours of the local day.
    const triggerDayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // Next local midnight (not start + 24h, which is off by an hour on DST days).
    const triggerDayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const scheduledToday = enabledTriggers.filter((t) => {
      if (!t.nextFire) return false;
      const fireTime = new Date(t.nextFire).getTime();
      return fireTime >= triggerDayStart.getTime() && fireTime < triggerDayEnd.getTime();
    });

    // Memories
    let recentMemories: ServiceMemoryEntry[] = [];
    let importantMemories: ServiceMemoryEntry[] = [];
    let memoryStats: { total: number; recentCount: number } = { total: 0, recentCount: 0 };
    try {
      [recentMemories, importantMemories, memoryStats] = await Promise.all([
        memoryService.getRecentMemories(this.userId, 10),
        memoryService.getImportantMemories(this.userId, { threshold: 0.7, limit: 5 }),
        memoryService.getStats(this.userId),
      ]);
    } catch (err) {
      log.error('[DashboardService] Failed to load memories:', err);
    }

    // Habits
    let todayHabits: HabitProgress = { completed: 0, total: 0, habits: [] };
    try {
      todayHabits = await this.getHabitProgress(habitsRepo);
    } catch (err) {
      log.error('[DashboardService] Failed to load habits:', err);
    }
    const streaksAtRisk = todayHabits.habits.filter(
      (h: HabitProgressItem) => !h.completedToday && h.streakCurrent > 0
    );

    // Notes
    let pinnedNotes: Note[] = [];
    let recentNotes: Note[] = [];
    try {
      [pinnedNotes, recentNotes] = await Promise.all([
        notesRepo.getPinned(),
        notesRepo.getRecent(5),
      ]);
    } catch (err) {
      log.error('[DashboardService] Failed to load notes:', err);
    }

    // Costs
    let dailyCosts: CostSummaryData = { totalTokens: 0, totalCost: 0, totalCalls: 0 };
    let monthlyCosts: CostSummaryData = { totalTokens: 0, totalCost: 0, totalCalls: 0 };
    try {
      [dailyCosts, monthlyCosts] = await Promise.all([
        this.getDailyCosts(costsRepo),
        this.getMonthlyCosts(costsRepo),
      ]);
    } catch (err) {
      log.error('[DashboardService] Failed to load costs:', err);
    }

    // Custom Data
    let customDataSummary: CustomDataSummary = { tables: [], totalRecords: 0 };
    try {
      const customTables = await customDataService.listTables();
      customDataSummary = await this.getCustomDataSummary(customDataService, customTables);
    } catch (err) {
      log.error('[DashboardService] Failed to load custom data:', err);
    }

    // Plans
    let allPlans: Plan[] = [];
    try {
      allPlans = await planService.listPlans(this.userId, { limit: 50 });
    } catch (err) {
      log.error('[DashboardService] Failed to load plans:', err);
    }
    const runningPlans = allPlans.filter((p) => p.status === 'running');
    const pendingApprovalPlans = allPlans.filter((p) => p.status === 'pending');

    // Agentic Executions
    let agenticSummary: AgenticSummary = {
      totalExecutions: 0,
      activeExecutions: 0,
      todayExecutions: 0,
      todayCostUsd: 0,
      successRate: 0,
      lastExecutionStatus: null,
      lastExecutionSummary: null,
    };
    try {
      const { AgenticOrchestrator } = await import('@ownpilot/core/agentic');
      const orchestrator = new AgenticOrchestrator();
      const [stats, executions] = await Promise.all([
        orchestrator.getStats(),
        orchestrator.listExecutions(5, 0),
      ]);
      const now = new Date();
      const today =
        String(now.getFullYear()).padStart(4, '0') +
        '-' +
        String(now.getMonth() + 1).padStart(2, '0') +
        '-' +
        String(now.getDate()).padStart(2, '0');
      const todayExecs = executions.filter((e) => {
        const d = e.startedAt;
        const local =
          String(d.getFullYear()).padStart(4, '0') +
          '-' +
          String(d.getMonth() + 1).padStart(2, '0') +
          '-' +
          String(d.getDate()).padStart(2, '0');
        return local === today;
      });
      agenticSummary = {
        totalExecutions: stats.totalExecutions,
        activeExecutions: stats.activeExecutions,
        todayExecutions: todayExecs.length,
        todayCostUsd: todayExecs.reduce((sum, e) => sum + e.totalCostUsd, 0),
        successRate: stats.successRate,
        lastExecutionStatus: executions[0]?.status ?? null,
        lastExecutionSummary: executions[0]?.summary ?? null,
      };
    } catch (err) {
      log.error('[DashboardService] Failed to load agentic data:', err);
    }

    return {
      tasks: {
        pending: pendingTasks.slice(0, 10),
        dueToday: dueTodayTasks,
        overdue: overdueTasks,
        counts: {
          pending: taskTotal,
          dueToday: dueTodayTasks.length,
          overdue: overdueTasks.length,
          total: taskTotal,
        },
      },
      calendar: {
        todayEvents,
        upcomingEvents,
        counts: { today: todayEvents.length, upcoming: upcomingEvents.length },
      },
      goals: { active: activeGoals, nextActions, stats: goalStats },
      triggers: {
        scheduledToday,
        recentHistory: triggerHistory,
        counts: { enabled: enabledTriggers.length, scheduledToday: scheduledToday.length },
      },
      memories: {
        recent: recentMemories,
        important: importantMemories,
        stats: { total: memoryStats.total, recentCount: memoryStats.recentCount },
      },
      habits: { todayProgress: todayHabits, streaksAtRisk },
      notes: { pinned: pinnedNotes, recent: recentNotes },
      costs: { daily: dailyCosts, monthly: monthlyCosts },
      customData: customDataSummary,
      plans: { running: runningPlans, pendingApproval: pendingApprovalPlans },
      agentic: agenticSummary,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Generate AI briefing from aggregated data
   */
  async generateAIBriefing(
    data: DailyBriefingData,
    options?: { forceRefresh?: boolean; provider?: string; model?: string }
  ): Promise<AIBriefing> {
    return generateAIBriefing(this.userId, data, options);
  }

  /**
   * Generate AI briefing with streaming support
   */
  async generateAIBriefingStreaming(
    data: DailyBriefingData,
    options: { provider: string; model?: string },
    onChunk: (chunk: string) => Promise<void>
  ): Promise<AIBriefing> {
    return generateAIBriefingStreaming(this.userId, data, options, onChunk);
  }

  private async getHabitProgress(repo: HabitsRepository): Promise<HabitProgress> {
    const progress = await repo.getTodayProgress();
    return {
      completed: progress.completed,
      total: progress.total,
      habits: progress.habits.map((h) => ({
        id: h.id,
        name: h.name,
        completedToday: h.completedToday,
        streakCurrent: h.streakCurrent,
      })),
    };
  }

  private async getDailyCosts(repo: CostsRepository): Promise<CostSummaryData> {
    const dailyCosts = await repo.getDailyCosts(1);
    const today = dailyCosts[0];
    return {
      totalTokens: today?.totalTokens ?? 0,
      totalCost: today?.totalCost ?? 0,
      totalCalls: today?.totalCalls ?? 0,
    };
  }

  private async getMonthlyCosts(repo: CostsRepository): Promise<CostSummaryData> {
    const monthlyCosts = await repo.getDailyCosts(30);
    return monthlyCosts.reduce(
      (acc, day) => ({
        totalTokens: acc.totalTokens + day.totalTokens,
        totalCost: acc.totalCost + day.totalCost,
        totalCalls: acc.totalCalls + day.totalCalls,
      }),
      { totalTokens: 0, totalCost: 0, totalCalls: 0 }
    );
  }

  private async getCustomDataSummary(
    service: IDatabaseService,
    tables: CustomTableSchema[]
  ): Promise<CustomDataSummary> {
    const allStats = await Promise.all(tables.map((t) => service.getTableStats(t.id)));
    let totalRecords = 0;
    const tableSummaries: CustomTableSummaryItem[] = tables.map((t, i) => {
      const recordCount = allStats[i]?.recordCount ?? 0;
      totalRecords += recordCount;
      return { id: t.id, name: t.displayName, recordCount };
    });
    return { tables: tableSummaries, totalRecords };
  }

  invalidateCache(): void {
    briefingCache.invalidate(this.userId);
  }
}
