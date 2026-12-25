/**
 * AgentCard — card for soul-based autonomous agents
 */

import { useNavigate } from 'react-router';
import {
  Eye,
  Pause,
  Play,
  MessageSquare,
  Heart,
  Trash2,
  Clock,
  FlaskConical,
} from '../../../components/icons';
import type { UnifiedAgent } from '../types';
import { AgentStatusBadge } from './AgentStatusBadge';
import { formatTimeAgo, formatCost, cronToHuman } from '../helpers';

interface Props {
  agent: UnifiedAgent;
  onPause?: (id: string) => void;
  onResume?: (id: string) => void;
  onDelete?: (id: string) => void;
  onTestRun?: (id: string) => void;
  onView?: () => void;
  onChat?: () => void;
  onConfigure?: () => void;
}

export function AgentCard({
  agent,
  onPause,
  onResume,
  onDelete,
  onTestRun,
  onView,
  onChat,
  onConfigure,
}: Props) {
  const navigate = useNavigate();

  return (
    <div className="border border-border dark:border-dark-border rounded-xl p-4 hover:shadow-md transition-shadow bg-bg-primary dark:bg-dark-bg-primary">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-2xl flex-shrink-0">{agent.emoji}</span>
          <div className="min-w-0">
            <h3 className="font-semibold text-text-primary dark:text-dark-text-primary truncate">
              {agent.name}
            </h3>
            <p className="text-xs text-text-muted dark:text-dark-text-muted truncate">
              {agent.role}
              {agent.crewId && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate('/agents/teams?tab=crews');
                  }}
                  className="ml-1.5 text-primary hover:text-primary-dark transition-colors"
                >
                  · {agent.crewName ?? 'Team'}
                </button>
              )}
            </p>
          </div>
        </div>
        {agent.kind === 'soul' && <AgentStatusBadge status={agent.status} size="sm" />}
      </div>

      {/* Mission + Kind badge */}
      {agent.mission && (
        <p className="mt-1.5 text-xs text-text-muted dark:text-dark-text-muted line-clamp-2">
          {agent.mission}
        </p>
      )}
      <div className="mt-2 flex items-center gap-2">
        <span
          className={`text-xs px-2 py-0.5 rounded-full ${'bg-primary/10 text-primary'}`}
          title={agent.soul ? 'Profile with scheduled tasks and budgets' : 'Reusable chat settings'}
        >
          {agent.kind === 'chat' ? 'Chat profile' : 'Scheduled tasks'}
        </span>
        {/* Claw mode badge */}
        {agent.soul?.autonomy.level === 5 && agent.soul.autonomy.clawMode?.enabled && (
          <span
            className="text-xs px-2 py-0.5 rounded-full bg-orange-500/10 text-orange-500 font-medium"
            title="Claw Mode: Unrestricted tool access and elevated autonomy"
          >
            Elevated access
          </span>
        )}
        {/* Schedule */}
        {agent.soul?.heartbeat.enabled && agent.soul.heartbeat.interval && (
          <span
            className="text-xs text-text-muted dark:text-dark-text-muted flex items-center gap-1"
            title="Heartbeat schedule - when the agent wakes up automatically"
          >
            <Clock className="w-3 h-3" />
            {cronToHuman(agent.soul.heartbeat.interval)}
          </span>
        )}
      </div>

      {agent.model && (
        <p className="mt-2 text-xs text-text-muted dark:text-dark-text-muted">
          {agent.provider} / {agent.model}
        </p>
      )}
      {/* Stats row */}
      <div className="mt-3 pt-3 border-t border-border dark:border-dark-border flex items-center gap-4 text-xs text-text-muted dark:text-dark-text-muted">
        {agent.lastActiveAt && (
          <span
            className="flex items-center gap-1"
            title={
              agent.heartbeatEnabled
                ? 'Heartbeat is enabled - agent runs automatically'
                : 'Agent is idle'
            }
          >
            <Heart
              className={`w-3 h-3 ${agent.heartbeatEnabled ? 'text-danger animate-pulse' : ''}`}
            />
            {formatTimeAgo(agent.lastActiveAt)}
          </span>
        )}
        <span title="API cost consumed today">
          {agent.todayCost == null ? 'Cost unavailable' : `${formatCost(agent.todayCost)} today`}
        </span>
        {(agent.unreadMessages ?? 0) > 0 && (
          <span
            className="flex items-center gap-1 text-primary"
            title="Unread messages from other agents"
          >
            <MessageSquare className="w-3 h-3" />
            {agent.unreadMessages}
          </span>
        )}
      </div>

      {agent.status === 'needs_setup' && (
        <p className="mt-3 text-xs text-warning">
          No tasks are configured. Open the profile and add a task under Identity before running it.
        </p>
      )}

      {/* Actions */}
      <div className="mt-3 pt-3 border-t border-border dark:border-dark-border flex flex-wrap items-center gap-2">
        <button
          onClick={onView ?? (() => navigate(`/agents/profiles/${encodeURIComponent(agent.id)}`))}
          className="flex items-center gap-1 text-xs text-primary hover:text-primary-dark transition-colors"
        >
          <Eye className="w-3.5 h-3.5" />
          View
        </button>
        {onChat && (
          <button onClick={onChat} className="text-xs text-primary">
            Chat
          </button>
        )}
        {onConfigure && (
          <button onClick={onConfigure} className="text-xs text-primary">
            {agent.soul ? 'Chat settings' : 'Configure'}
          </button>
        )}
        {(agent.status === 'needs_setup' ||
          agent.status === 'scheduled' ||
          agent.status === 'running' ||
          agent.status === 'waiting') &&
          onPause && (
            <button
              onClick={() => onPause(agent.id)}
              className="flex items-center gap-1 text-xs text-warning hover:opacity-80 transition-opacity"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause
            </button>
          )}
        {(agent.status === 'paused' || agent.status === 'idle' || agent.status === 'stopped') &&
          onResume && (
            <button
              onClick={() => onResume(agent.id)}
              className="flex items-center gap-1 text-xs text-success hover:opacity-80 transition-opacity"
            >
              <Play className="w-3.5 h-3.5" />
              Resume
            </button>
          )}
        {agent.kind === 'soul' &&
          agent.heartbeatEnabled &&
          agent.status !== 'needs_setup' &&
          onTestRun && (
            <button
              onClick={() => onTestRun(agent.id)}
              className="flex items-center gap-1 text-xs text-primary hover:opacity-80 transition-opacity"
              title="Run test immediately"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              Test
            </button>
          )}
        {onDelete && (
          <button
            onClick={() => onDelete(agent.id)}
            aria-label="Delete agent"
            className="flex items-center gap-1 text-xs text-danger hover:opacity-80 transition-opacity ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
