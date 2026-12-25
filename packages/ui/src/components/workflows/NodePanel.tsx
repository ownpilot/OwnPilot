/** The frame of the workflow node config panels in ./panels/: title, tabs, common fields, results. */

import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { Node } from '@xyflow/react';
import type { NodeExecutionStatus } from '../../api/types';
import { Activity, AlertCircle, CheckCircle2, Trash2, X, XCircle } from '../icons';
import { JsonTreeView } from './JsonTreeView';
import { OutputTreeBrowser } from './OutputTreeBrowser';
import { BOX_CLS, COLORS, Field, SelectField, TextField, type PanelColor } from './panel-fields';
import type { ToolNodeType } from './ToolNode';

export interface NodeConfigPanelProps {
  node: ToolNodeType | Node;
  upstreamNodes: ToolNodeType[];
  /** Merges `data` into the data of the node. */
  onUpdate: (nodeId: string, data: Record<string, unknown>) => void;
  onDelete: (nodeId: string) => void;
  onClose: () => void;
  className?: string;
}

/** What a run leaves in the data of a node, and the fields every kind of node has. */
interface CommonNodeData {
  label?: string;
  description?: string;
  outputAlias?: string;
  retryCount?: number;
  timeoutMs?: number;
  executionStatus?: NodeExecutionStatus;
  executionDuration?: number;
  executionOutput?: unknown;
  executionError?: string;
  retryAttempts?: number;
}

/** The data of the node as the panel knows it, and a function that changes some of its fields. */
export function nodeForm<T extends object>({ node, onUpdate }: NodeConfigPanelProps) {
  return {
    data: node.data as Partial<T> & CommonNodeData,
    set: (changes: Partial<T> & CommonNodeData) =>
      onUpdate(node.id, changes as Record<string, unknown>),
  };
}

const RETRY_OPTIONS = [
  { value: '0', label: 'No retry' },
  { value: '1', label: '1x' },
  { value: '2', label: '2x' },
  { value: '3', label: '3x' },
  { value: '5', label: '5x' },
];

const TIMEOUT_OPTIONS = [
  { value: '0', label: 'No limit' },
  { value: '5000', label: '5s' },
  { value: '10000', label: '10s' },
  { value: '30000', label: '30s' },
  { value: '60000', label: '1m' },
  { value: '120000', label: '2m' },
  { value: '300000', label: '5m' },
];

// ── Results ──────────────────────────────────────────────────────────

const STATUS: Record<
  NodeExecutionStatus,
  { style: string; icon?: ComponentType<{ className?: string }> }
> = {
  pending: { style: 'bg-text-muted/10 text-text-muted dark:text-dark-text-muted' },
  running: { style: 'bg-warning/10 text-warning', icon: Activity },
  success: { style: 'bg-success/10 text-success', icon: CheckCircle2 },
  error: { style: 'bg-error/10 text-error', icon: XCircle },
  skipped: {
    style: 'bg-text-muted/10 text-text-muted dark:text-dark-text-muted',
    icon: AlertCircle,
  },
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`;
  return `${(ms / 3_600_000).toFixed(2)}h`;
}

export function Badge({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full ${className}`}
    >
      {children}
    </span>
  );
}

/** A value of a run; a click on a field of an object copies its `{{path}}`. */
export function ResultValue({
  label,
  value,
  path,
}: {
  label: string;
  value: unknown;
  path: string;
}) {
  if (value === undefined || value === null) return null;
  return (
    <Field label={label}>
      {typeof value === 'object' ? (
        <div className={`${BOX_CLS} px-2 py-1.5 max-h-64`}>
          <JsonTreeView
            data={value}
            pathPrefix={path}
            onClickPath={(template) => navigator.clipboard?.writeText(template)}
          />
        </div>
      ) : (
        <pre
          className={`${BOX_CLS} px-3 py-2 text-xs font-mono overflow-x-auto max-h-64 text-text-primary dark:text-dark-text-primary whitespace-pre-wrap break-words`}
        >
          {String(value)}
        </pre>
      )}
    </Field>
  );
}

// ── Frame ────────────────────────────────────────────────────────────

interface NodePanelProps extends NodeConfigPanelProps {
  /** The kind of node; also its label until it gets one of its own. */
  title: string;
  icon?: ComponentType<{ className?: string }>;
  color?: PanelColor;
  children?: ReactNode;
  /** The name of the first field. */
  labelName?: string;
  /** Null for a node without a description. */
  descriptionPlaceholder?: string | null;
  /** Offers the outputs of the nodes before this one, and gets the picked `{{path}}`. */
  onInsert?: (template: string) => void;
  /** False for a node whose output nobody can use. */
  hasOutput?: boolean;
  retry?: boolean;
  /** False for a node that does not run. */
  runs?: boolean;
  statusText?: string;
  /** Next to the status of a run. */
  resultBadge?: ReactNode;
  /** Above the output of a run. */
  resultDetails?: ReactNode;
  /** In place of the output of a run. */
  output?: ReactNode;
  resultNote?: string;
  /** Above the delete button. */
  actions?: ReactNode;
  deleteLabel?: string;
}

export function NodePanel(props: NodePanelProps) {
  const { node, title, icon: Icon, color = 'indigo', runs = true, className = '' } = props;
  const { data } = nodeForm<object>(props);
  const hasResults = runs && !!data.executionStatus && data.executionStatus !== 'pending';
  const [tab, setTab] = useState<'Config' | 'Results'>(hasResults ? 'Results' : 'Config');
  useEffect(() => setTab(hasResults ? 'Results' : 'Config'), [hasResults]);
  const showResults = hasResults && tab === 'Results';

  return (
    <div
      className={`flex flex-col border-l border-border dark:border-dark-border bg-bg-secondary dark:bg-dark-bg-secondary ${className}`}
    >
      <div className="flex items-center gap-2 p-3 border-b border-border dark:border-dark-border">
        {Icon && (
          <div
            className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${COLORS[color].tint}`}
          >
            <Icon className={`w-3 h-3 ${COLORS[color].text}`} />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary truncate">
            {data.label || title}
          </h3>
          {data.label && data.label !== title && (
            <p className="text-[10px] text-text-muted dark:text-dark-text-muted truncate">
              {title}
            </p>
          )}
        </div>
        {hasResults && (
          <div className="flex bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-md p-0.5 shrink-0">
            {(['Config', 'Results'] as const).map((name) => (
              <button
                key={name}
                onClick={() => setTab(name)}
                aria-pressed={tab === name}
                className={`px-2.5 py-1 text-[11px] rounded transition-colors ${
                  tab === name
                    ? 'bg-bg-primary dark:bg-dark-bg-primary shadow-sm font-medium text-text-primary dark:text-dark-text-primary'
                    : 'text-text-muted dark:text-dark-text-muted hover:text-text-secondary'
                }`}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        <button
          onClick={props.onClose}
          aria-label="Close"
          className="p-1 text-text-muted dark:text-dark-text-muted hover:text-text-primary dark:hover:text-dark-text-primary transition-colors shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {showResults ? <Results {...props} /> : <Config {...props} />}

      {!showResults && (
        <div className="p-3 border-t border-border dark:border-dark-border space-y-2">
          {props.actions}
          <button
            onClick={() => props.onDelete(node.id)}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-error bg-error/10 hover:bg-error/20 rounded-md transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {props.deleteLabel ?? 'Delete Node'}
          </button>
        </div>
      )}
    </div>
  );
}

function Config(props: NodePanelProps) {
  const { title, upstreamNodes, onInsert, hasOutput = true } = props;
  const { descriptionPlaceholder = 'Optional description...' } = props;
  const { data, set } = nodeForm<object>(props);

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-4">
      <TextField
        label={props.labelName ?? 'Label'}
        value={data.label ?? title}
        onChange={(label) => set({ label })}
        placeholder={title}
      />
      {props.children}
      {descriptionPlaceholder !== null && (
        <TextField
          label="Description"
          value={data.description}
          onChange={(description) => set({ description: description || undefined })}
          rows={2}
          placeholder={descriptionPlaceholder}
        />
      )}
      {onInsert && <OutputTreeBrowser upstreamNodes={upstreamNodes} onInsert={onInsert} />}
      {hasOutput && (
        <TextField
          label="Output Alias"
          value={data.outputAlias}
          onChange={(outputAlias) => set({ outputAlias: outputAlias || undefined })}
          placeholder="e.g. result, summary..."
          note="Reference as {{alias}} in downstream nodes"
        />
      )}
      {props.retry && (
        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-border dark:border-dark-border">
          <SelectField
            label="Retry on failure"
            value={String(data.retryCount ?? 0)}
            onChange={(count) => set({ retryCount: Number(count) || undefined })}
            options={RETRY_OPTIONS}
          />
          <SelectField
            label="Timeout"
            value={String(data.timeoutMs ?? 0)}
            onChange={(ms) => set({ timeoutMs: Number(ms) || undefined })}
            options={TIMEOUT_OPTIONS}
          />
        </div>
      )}
    </div>
  );
}

function Results(props: NodePanelProps) {
  const { data } = nodeForm<object>(props);
  const status = data.executionStatus!;
  const { style, icon: Icon } = STATUS[status] ?? STATUS.pending;
  const retries = data.retryAttempts ?? 0;

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge className={style}>
          {Icon && <Icon className="w-3 h-3" />}
          {props.statusText ?? status}
        </Badge>
        {props.resultBadge}
        {data.executionDuration != null && (
          <span className="text-xs text-text-muted dark:text-dark-text-muted">
            {formatDuration(data.executionDuration)}
          </span>
        )}
        {retries > 0 && (
          <Badge className={status === 'success' ? STATUS.running.style : STATUS.error.style}>
            {status === 'success' ? 'Succeeded' : 'Failed'} after {retries}{' '}
            {retries === 1 ? 'retry' : 'retries'}
          </Badge>
        )}
      </div>
      {props.resultDetails}
      {props.output ?? (
        <ResultValue label="Output" value={data.executionOutput} path={`${props.node.id}.output`} />
      )}
      {data.executionError && (
        <Field label="Error">
          <pre className="px-3 py-2 text-xs font-mono bg-error/5 border border-error/20 rounded-md overflow-x-auto max-h-32 overflow-y-auto text-error whitespace-pre-wrap break-words">
            {data.executionError}
          </pre>
        </Field>
      )}
      {props.resultNote && (
        <p className="pt-2 border-t border-border dark:border-dark-border text-[10px] text-text-muted dark:text-dark-text-muted">
          {props.resultNote}
        </p>
      )}
    </div>
  );
}
