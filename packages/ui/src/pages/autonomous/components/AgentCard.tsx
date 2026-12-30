/** A profile in the directory. */

import { useNavigate } from 'react-router';
import { Eye, Trash2 } from '../../../components/icons';
import type { UnifiedAgent } from '../types';
import { providerName } from '../../../utils/provider-name';

interface Props {
  agent: UnifiedAgent;
  onDelete?: (id: string) => void;
  onView?: () => void;
  onChat?: () => void;
  onConfigure?: () => void;
}

export function AgentCard({ agent, onDelete, onView, onChat, onConfigure }: Props) {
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
            </p>
          </div>
        </div>
      </div>

      {/* Mission + Kind badge */}
      {agent.mission && (
        <p className="mt-1.5 text-xs text-text-muted dark:text-dark-text-muted line-clamp-2">
          {agent.mission}
        </p>
      )}
      <div className="mt-2 flex items-center gap-2">
        <span
          className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary"
          title={agent.soul ? 'Claws can have this identity' : 'Reusable chat settings'}
        >
          {agent.kind === 'chat' ? 'Chat profile' : 'Identity'}
        </span>
      </div>

      {agent.model && (
        <p className="mt-2 text-xs text-text-muted dark:text-dark-text-muted">
          {agent.provider && providerName(agent.provider)} / {agent.model}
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
