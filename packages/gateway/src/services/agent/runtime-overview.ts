import { getSoulsRepository } from '../../db/repositories/souls.js';
import { getClawService } from '../claw/service.js';
import { getCodingAgentService } from '../coding-agent/service.js';

type HealthStatus = 'healthy' | 'watch' | 'failed' | 'idle' | 'unknown' | 'not_applicable';
function health(status: HealthStatus, signals: string[] = [], score: number | null = null) {
  return { status, score, signals, recommendations: [] as string[] };
}

/** One snapshot for both runtimes and the profiles that configure them. */
export async function getAgentRuntimeOverview(userId: string) {
  const errors: string[] = [];
  async function read<T>(label: string, action: () => Promise<T> | T): Promise<T | null> {
    try {
      return await action();
    } catch {
      errors.push(`${label} unavailable`);
      return null;
    }
  }

  const [profiles, claw, coding] = await Promise.all([
    read('Profiles', () => getSoulsRepository().count()),
    read('Claw runtime', async () => {
      const service = getClawService();
      const configs = await service.listClaws(userId);
      const sessions = service.listSessions(userId);
      const byMode: Record<string, number> = {};
      const byState: Record<string, number> = {};
      for (const config of configs) {
        byMode[config.mode] = (byMode[config.mode] ?? 0) + 1;
        const state =
          sessions.find((session) => session.config.id === config.id)?.state ?? 'stopped';
        byState[state] = (byState[state] ?? 0) + 1;
      }
      const needsAttention = sessions.filter(
        (session) => session.state === 'failed' || session.lastCycleError
      ).length;
      const running = sessions.filter((session) =>
        ['running', 'starting', 'waiting'].includes(session.state)
      ).length;
      return {
        stats: {
          total: configs.length,
          running,
          totalCost: sessions.reduce((sum, session) => sum + session.totalCostUsd, 0),
          totalCycles: sessions.reduce((sum, session) => sum + session.cyclesCompleted, 0),
          byMode,
          byState,
        },
        health: {
          ...health(
            needsAttention ? 'watch' : running ? 'healthy' : 'idle',
            needsAttention ? [`${needsAttention} runners need attention`] : []
          ),
          needsAttention,
        },
      };
    }),
    read('Code runtime', () => {
      const sessions = getCodingAgentService().listSessions(userId);
      const byState: Record<string, number> = {};
      const byProvider: Record<string, number> = {};
      for (const session of sessions) {
        byState[session.state] = (byState[session.state] ?? 0) + 1;
        byProvider[session.provider] = (byProvider[session.provider] ?? 0) + 1;
      }
      const running = sessions.filter((session) =>
        ['starting', 'running', 'waiting'].includes(session.state)
      ).length;
      const failed = sessions.filter((session) => session.state === 'failed').length;
      return {
        stats: { total: sessions.length, running, failed, byState, byProvider },
        health: health(
          failed ? 'watch' : running ? 'healthy' : 'idle',
          failed ? [`${failed} retained sessions failed`] : []
        ),
      };
    }),
  ]);

  return {
    observedAt: new Date().toISOString(),
    errors,
    claw: claw ?? {
      stats: null,
      health: { ...health('unknown', ['Claw runtime unavailable']), needsAttention: null },
    },
    coding: coding ?? { stats: null, health: health('unknown', ['Code runtime unavailable']) },
    // Coding sessions do not expose usage cost.
    totalCost: claw ? claw.stats.totalCost : null,
    costScope: 'Live Claw sessions; excludes unreported coding cost',
    summary: {
      totalProfiles: profiles,
      runningRuntimes: claw && coding ? claw.stats.running + coding.stats.running : null,
    },
  };
}
