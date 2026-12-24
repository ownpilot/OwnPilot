import { getSoulsRepository } from '../../db/repositories/souls.js';
import { getCrewsRepository } from '../../db/repositories/crew/index.js';
import { getHeartbeatLogRepository } from '../../db/repositories/heartbeats/log.js';
import { getClawService } from '../claw/service.js';
import { getCodingAgentService } from '../coding-agent/service.js';

type HealthStatus = 'healthy' | 'watch' | 'failed' | 'idle' | 'unknown' | 'not_applicable';
function health(status: HealthStatus, signals: string[] = [], score: number | null = null) {
  return { status, score, signals, recommendations: [] as string[] };
}

/** One snapshot for both runtimes and their profile/team configuration. */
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

  const [souls, crews, claw, coding] = await Promise.all([
    read('Profiles', () => getSoulsRepository().list(userId, 1000, 0)),
    read('Teams', () => getCrewsRepository().list(userId, 1000, 0)),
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

  const profileStats =
    souls === null
      ? null
      : await read('Profile history', async () => {
          const statsByAgent = await getHeartbeatLogRepository().getStatsByAgentIds(
            souls.map((soul) => soul.agentId)
          );
          const stats = [...statsByAgent.values()];
          const totalCycles = stats.reduce((sum, stat) => sum + stat.totalCycles, 0);
          return {
            totalCycles,
            totalCost: stats.reduce((sum, stat) => sum + stat.totalCost, 0),
            avgDurationMs: totalCycles
              ? stats.reduce((sum, stat) => sum + stat.avgDurationMs * stat.totalCycles, 0) /
                totalCycles
              : 0,
            failureRate: totalCycles
              ? stats.reduce((sum, stat) => sum + stat.failureRate * stat.totalCycles, 0) /
                totalCycles
              : 0,
          };
        });
  const profileHealth =
    profileStats === null
      ? health('unknown', ['Profile history unavailable'])
      : profileStats.totalCycles === 0
        ? health('idle')
        : health(
            profileStats.failureRate > 0.5
              ? 'failed'
              : profileStats.failureRate > 0.2
                ? 'watch'
                : 'healthy',
            profileStats.failureRate > 0.2
              ? [`High failure rate: ${(profileStats.failureRate * 100).toFixed(1)}%`]
              : [],
            profileStats.failureRate > 0.5 ? 30 : profileStats.failureRate > 0.2 ? 55 : 90
          );
  const byStatus: Record<string, number> = {};
  for (const crew of crews ?? []) byStatus[crew.status] = (byStatus[crew.status] ?? 0) + 1;

  return {
    observedAt: new Date().toISOString(),
    errors,
    soul: { stats: profileStats, health: { ...profileHealth, ...(profileStats ?? {}) } },
    crew: {
      stats: crews === null ? null : { totalCrews: crews.length, byStatus },
      health: {
        ...health(crews === null ? 'unknown' : 'not_applicable'),
        totalCrews: crews?.length ?? null,
        pausedCrews: crews?.filter((crew) => crew.status === 'paused').length ?? null,
      },
    },
    claw: claw ?? {
      stats: null,
      health: { ...health('unknown', ['Claw runtime unavailable']), needsAttention: null },
    },
    coding: coding ?? { stats: null, health: health('unknown', ['Code runtime unavailable']) },
    // Compatibility total: profile history plus live Claw session cost. Coding
    // sessions do not expose usage cost; team membership is not billable work.
    totalCost: profileStats && claw ? profileStats.totalCost + claw.stats.totalCost : null,
    costScope: 'Current profile history and live Claw sessions; excludes unreported coding cost',
    summary: {
      totalSouls: souls?.length ?? null,
      totalCrews: crews?.length ?? null,
      activeSouls: souls?.filter((soul) => soul.heartbeat.enabled).length ?? null,
      runningRuntimes: claw && coding ? claw.stats.running + coding.stats.running : null,
    },
  };
}
