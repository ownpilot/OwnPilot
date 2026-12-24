/** A small catalog of executable scheduled profile configurations. */
import { useState } from 'react';
import { Link } from 'react-router';
import { Search } from '../../../components/icons';
import { AGENT_TEMPLATES, type AgentTemplate } from '../data/agent-templates';
import { cronToHuman } from '../helpers';

export function TemplateCatalog({ onSelect }: { onSelect: (template: AgentTemplate) => void }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const templates = AGENT_TEMPLATES.filter((template) =>
    [template.name, template.description, ...template.tags].some((value) =>
      value.toLowerCase().includes(query)
    )
  );
  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
        <input
          aria-label="Search profile templates"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search profile templates..."
          className="w-full rounded-lg border border-border bg-bg-primary py-2 pl-9 pr-3 text-sm dark:border-dark-border dark:bg-dark-bg-primary"
        />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {templates.map((template) => (
          <article
            key={template.id}
            className="min-w-0 rounded-xl border border-border p-4 dark:border-dark-border"
          >
            <h3 className="font-medium">
              {template.emoji} {template.name}
            </h3>
            <p className="mt-2 text-sm text-text-muted dark:text-dark-text-muted">
              {template.description}
            </p>
            <p className="mt-2 text-xs text-primary">{cronToHuman(template.heartbeatInterval)}</p>
            <details className="mt-3 text-xs">
              <summary className="cursor-pointer text-primary">Tasks and tools</summary>
              <ul className="mt-2 list-inside list-disc space-y-1">
                {template.useCases.map((useCase) => (
                  <li key={useCase}>{useCase}</li>
                ))}
              </ul>
              <p className="mt-2 break-words text-text-muted dark:text-dark-text-muted">
                {template.tools.join(', ')}
              </p>
            </details>
            <button
              onClick={() => onSelect(template)}
              className="mt-3 w-full rounded-lg border border-primary/30 px-3 py-2 text-sm text-primary"
            >
              Use This Template
            </button>
          </article>
        ))}
      </div>
      {templates.length === 0 && (
        <p className="text-sm text-text-muted">No profiles match your search.</p>
      )}
      <p className="text-xs text-text-muted dark:text-dark-text-muted">
        For one-shot work, use{' '}
        <Link className="text-primary" to="/agents/profiles">
          All profiles
        </Link>{' '}
        or{' '}
        <Link className="text-primary" to="/agents/tasks">
          Tasks
        </Link>
        . Continuous automation belongs in{' '}
        <Link className="text-primary" to="/agents/runners">
          Runners
        </Link>
        ; teams are managed in{' '}
        <Link className="text-primary" to="/agents/teams">
          Teams
        </Link>
        .
      </p>
    </div>
  );
}
