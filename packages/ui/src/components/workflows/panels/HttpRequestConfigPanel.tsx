/** Sends an HTTP request. */

import { Globe } from '../../icons';
import type { NodeExecutionStatus } from '../../../api/types';
import { Badge, NodePanel, ResultValue, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, KeyValueField, SelectField, TextField } from '../panel-fields';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type AuthType = 'none' | 'bearer' | 'basic' | 'apiKey';
type BodyType = 'json' | 'text' | 'form';

interface KeyValuePair {
  key: string;
  value: string;
}

type KeyValueStorage = KeyValuePair[] | Record<string, string>;

export interface HttpRequestNodeData {
  label?: string;
  method?: HttpMethod;
  url?: string;
  authType?: AuthType;
  authToken?: string;
  authUsername?: string;
  authPassword?: string;
  authHeaderName?: string;
  headers?: KeyValueStorage;
  queryParams?: KeyValueStorage;
  body?: string;
  bodyType?: BodyType;
  description?: string;
  retryCount?: number;
  timeoutMs?: number;
  executionStatus?: NodeExecutionStatus;
  executionDuration?: number;
  executionOutput?: unknown;
  executionError?: string;
  retryAttempts?: number;
  responseStatusCode?: number;
  responseHeaders?: Record<string, string>;
}

const AUTH_TYPES = [
  { value: 'none', label: 'None' },
  { value: 'bearer', label: 'Bearer Token' },
  { value: 'basic', label: 'Basic Auth' },
  { value: 'apiKey', label: 'API Key' },
] as const;

const BODY_TYPES = [
  { value: 'json', label: 'JSON' },
  { value: 'text', label: 'Text' },
  { value: 'form', label: 'Form' },
] as const;

const METHODS_WITH_BODY: HttpMethod[] = ['POST', 'PUT', 'PATCH'];

const METHOD_COLORS: Record<HttpMethod, string> = {
  GET: 'bg-blue-500/20 text-blue-600 dark:text-blue-400',
  POST: 'bg-green-500/20 text-green-600 dark:text-green-400',
  PUT: 'bg-amber-500/20 text-amber-600 dark:text-amber-400',
  PATCH: 'bg-orange-500/20 text-orange-600 dark:text-orange-400',
  DELETE: 'bg-red-500/20 text-red-600 dark:text-red-400',
};

function statusColor(code: number): string {
  if (code >= 200 && code < 300) return 'bg-success/10 text-success';
  return code >= 400 ? 'bg-error/10 text-error' : 'bg-warning/10 text-warning';
}

export function HttpRequestConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<HttpRequestNodeData>(props);
  const { method = 'GET', url = '', authType = 'none', bodyType = 'json' } = data;
  const { responseStatusCode: statusCode, responseHeaders = {} } = data;

  return (
    <NodePanel
      {...props}
      title="HTTP Request"
      icon={Globe}
      color="blue"
      descriptionPlaceholder="Optional: describe this HTTP request"
      retry
      onInsert={(template) => set({ url: url + template })}
      resultBadge={
        statusCode != null && <Badge className={statusColor(statusCode)}>{statusCode}</Badge>
      }
      output={
        <>
          {Object.keys(responseHeaders).length > 0 && (
            <ResultValue
              label="Response Headers"
              value={responseHeaders}
              path={`${props.node.id}.output.headers`}
            />
          )}
          <ResultValue
            label="Response Body"
            value={data.executionOutput}
            path={`${props.node.id}.output.body`}
          />
        </>
      }
      deleteLabel="Delete HTTP Request"
    >
      <Field label="Method">
        <div className="flex gap-1">
          {(Object.keys(METHOD_COLORS) as HttpMethod[]).map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => set({ method: name })}
              className={`px-2 py-1 text-[10px] font-mono font-medium rounded transition-colors ${
                method === name
                  ? METHOD_COLORS[name]
                  : 'bg-bg-tertiary dark:bg-dark-bg-tertiary text-text-muted dark:text-dark-text-muted hover:text-text-secondary'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </Field>
      <TextField
        label="URL"
        hint="supports {{templates}}"
        value={url}
        onChange={(next) => set({ url: next })}
        placeholder="https://api.example.com/data/{{node_2.output.id}}"
        mono
        upstreamNodes={props.upstreamNodes}
      />
      <SelectField
        label="Auth Type"
        value={authType}
        onChange={(next) => set({ authType: next })}
        options={AUTH_TYPES}
      />
      {authType === 'basic' && (
        <>
          <TextField
            label="Username"
            value={data.authUsername}
            onChange={(authUsername) => set({ authUsername })}
          />
          <TextField
            label="Password"
            type="password"
            value={data.authPassword}
            onChange={(authPassword) => set({ authPassword })}
          />
        </>
      )}
      {authType === 'apiKey' && (
        <TextField
          label="Header Name"
          value={data.authHeaderName}
          onChange={(authHeaderName) => set({ authHeaderName })}
          placeholder="X-API-Key"
        />
      )}
      {(authType === 'bearer' || authType === 'apiKey') && (
        <TextField
          label="Token"
          value={data.authToken}
          onChange={(authToken) => set({ authToken })}
          placeholder={
            authType === 'bearer' ? 'Bearer token or {{template}}' : 'API key value or {{template}}'
          }
          mono
        />
      )}
      <KeyValueField
        label="Headers"
        value={data.headers}
        onChange={(headers) => set({ headers })}
        addLabel="Add Header"
      />
      <KeyValueField
        label="Query Params"
        value={data.queryParams}
        onChange={(queryParams) => set({ queryParams })}
        addLabel="Add Query Param"
      />
      {METHODS_WITH_BODY.includes(method) && (
        <>
          <SelectField
            label="Body Type"
            value={bodyType}
            onChange={(next) => set({ bodyType: next })}
            options={BODY_TYPES}
          />
          <TextField
            label="Body"
            hint="supports {{templates}}"
            value={data.body}
            onChange={(body) => set({ body })}
            placeholder={
              bodyType === 'json' ? '{\n  "key": "{{node_2.output.value}}"\n}' : 'Request body...'
            }
            rows={5}
            mono
            upstreamNodes={props.upstreamNodes}
          />
        </>
      )}
    </NodePanel>
  );
}
