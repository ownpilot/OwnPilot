/**
 * The kinds of workflow nodes and the data each one has. Saving, exporting, importing and adding
 * a node all read this table, so a field that is missing here is lost in all of them.
 */

export type NodeData = Record<string, unknown>;

interface NodeKind {
  /** Its `type` in a definition; a tool node has `tool` instead. */
  short?: string;
  label: string;
  /** Fields it always has, with the value they get when missing. */
  required?: NodeData;
  /** Fields that are left out while they are empty. */
  optional?: string[];
  /** Fields that are saved but never leave the editor: the copilot sends definitions to a model. */
  hidden?: string[];
  /** Retries and has a timeout. */
  retry?: boolean;
  /** At most one in a workflow. */
  single?: boolean;
  /** What a node added in the editor starts with, besides the required fields. */
  initial?: NodeData;
}

export const NODE_KINDS: Record<string, NodeKind> = {
  toolNode: {
    label: '',
    required: { toolName: undefined, toolArgs: undefined },
    retry: true,
  },
  triggerNode: {
    short: 'trigger',
    label: 'Trigger',
    required: { triggerType: 'manual' },
    optional: [
      'cron',
      'timezone',
      'eventType',
      'filters',
      'condition',
      'threshold',
      'checkInterval',
      'webhookPath',
    ],
    hidden: ['webhookSecret', 'triggerId'],
    single: true,
  },
  llmNode: {
    short: 'llm',
    label: 'LLM',
    required: { provider: '', model: '', userMessage: '' },
    optional: [
      'systemPrompt',
      'temperature',
      'maxTokens',
      'responseFormat',
      'conversationMessages',
    ],
    hidden: ['apiKey', 'baseUrl'],
    retry: true,
    initial: { temperature: 0.7, maxTokens: 4096 },
  },
  conditionNode: {
    short: 'condition',
    label: 'Condition',
    required: { expression: '' },
    retry: true,
  },
  codeNode: {
    short: 'code',
    label: 'Code',
    required: { language: 'javascript', code: '' },
    retry: true,
  },
  transformerNode: {
    short: 'transformer',
    label: 'Transform',
    required: { expression: '' },
    retry: true,
  },
  forEachNode: {
    short: 'forEach',
    label: 'ForEach',
    required: { arrayExpression: '' },
    optional: ['itemVariable', 'maxIterations', 'onError'],
    retry: true,
    initial: { maxIterations: 100, onError: 'stop' },
  },
  httpRequestNode: {
    short: 'httpRequest',
    label: 'HTTP Request',
    required: { method: 'GET', url: '' },
    optional: ['headers', 'queryParams', 'body', 'bodyType', 'auth', 'maxResponseSize'],
    // What the panel edits; `auth` is made from them.
    hidden: ['authType', 'authToken', 'authUsername', 'authPassword', 'authHeaderName'],
    retry: true,
  },
  delayNode: {
    short: 'delay',
    label: 'Delay',
    required: { duration: '5', unit: 'seconds' },
  },
  switchNode: {
    short: 'switch',
    label: 'Switch',
    required: { expression: '', cases: [{ label: 'case_1', value: '' }] },
    retry: true,
  },
  errorHandlerNode: {
    short: 'errorHandler',
    label: 'Error Handler',
    optional: ['continueOnSuccess'],
    single: true,
  },
  subWorkflowNode: {
    short: 'subWorkflow',
    label: 'Sub-Workflow',
    optional: ['subWorkflowId', 'subWorkflowName', 'inputMapping', 'maxDepth'],
    retry: true,
  },
  approvalNode: {
    short: 'approval',
    label: 'Approval Gate',
    optional: ['approvalMessage', 'timeoutMinutes'],
  },
  stickyNoteNode: {
    short: 'stickyNote',
    label: 'Note',
    optional: ['text', 'color'],
    initial: { color: 'yellow' },
  },
  notificationNode: {
    short: 'notification',
    label: 'Notification',
    optional: ['message', 'severity'],
    retry: true,
    initial: { message: '', severity: 'info' },
  },
  parallelNode: {
    short: 'parallel',
    label: 'Parallel',
    required: { branchCount: 2 },
    optional: ['branchLabels'],
    initial: { branchLabels: ['Branch 0', 'Branch 1'] },
  },
  mergeNode: {
    short: 'merge',
    label: 'Merge',
    optional: ['mode'],
    initial: { mode: 'waitAll' },
  },
  dataStoreNode: {
    short: 'dataStore',
    label: 'Data Store',
    required: { operation: 'get', key: '' },
    optional: ['value', 'namespace'],
  },
  schemaValidatorNode: {
    short: 'schemaValidator',
    label: 'Schema Validator',
    required: { schema: {} },
    optional: ['strict'],
    retry: true,
  },
  filterNode: {
    short: 'filter',
    label: 'Filter',
    required: { arrayExpression: '', condition: '' },
    retry: true,
  },
  mapNode: {
    short: 'map',
    label: 'Map',
    required: { arrayExpression: '', expression: '' },
    retry: true,
  },
  aggregateNode: {
    short: 'aggregate',
    label: 'Aggregate',
    required: { arrayExpression: '', operation: 'count' },
    optional: ['field'],
  },
  webhookResponseNode: {
    short: 'webhookResponse',
    label: 'Webhook Response',
    optional: ['statusCode', 'body', 'headers', 'contentType'],
    initial: { statusCode: 200, contentType: 'application/json' },
  },
  clawNode: {
    short: 'claw',
    label: 'Claw Agent',
    required: { name: '', mission: '' },
    optional: [
      'mode',
      'sandbox',
      'waitForCompletion',
      'timeoutMs',
      'provider',
      'model',
      'codingAgentProvider',
      'skills',
    ],
    initial: { mode: 'single-shot', sandbox: 'auto', waitForCompletion: true },
  },
};

const TYPE_BY_SHORT = new Map(
  Object.entries(NODE_KINDS).flatMap(([type, { short }]) => (short ? [[short, type]] : []))
);

/** The node type a short name of a definition stands for. */
export function nodeTypeOf(short: unknown): string | undefined {
  return typeof short === 'string' ? TYPE_BY_SHORT.get(short) : undefined;
}

/** The kind of a node; a node of an unknown type is a tool node. */
export function kindOf(type: string | undefined): NodeKind {
  return (type && NODE_KINDS[type]) || NODE_KINDS.toolNode!;
}

/** The data of a node that was just added in the editor. */
export function initialData(type: string): NodeData {
  const { label, required, initial } = kindOf(type);
  return structuredClone({ label, ...required, ...initial });
}

export function isRecord(value: unknown): value is NodeData {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseSchema(value: unknown): unknown {
  if (isRecord(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : value;
  } catch {
    return value;
  }
}

/** Headers as an object; the panel of the webhook response writes `Name: value` lines. */
function parseHeaders(value: unknown): Record<string, string> | undefined {
  const pairs = isRecord(value)
    ? Object.entries(value)
    : String(value ?? '')
        .split(/\r?\n/)
        .map((line) => {
          const colon = line.indexOf(':');
          return colon > 0 ? [line.slice(0, colon).trim(), line.slice(colon + 1).trim()] : ['', ''];
        });
  const headers = pairs.filter(([name, text]) => name && typeof text === 'string');
  return headers.length > 0 ? Object.fromEntries(headers) : undefined;
}

/** The `auth` that the gateway reads, from the fields that the panel edits. */
function httpAuth(data: NodeData): NodeData | undefined {
  const { authToken: token = '', authHeaderName: headerName } = data;
  switch (data.authType) {
    case 'bearer':
      return { type: 'bearer', token };
    case 'basic':
      return {
        type: 'basic',
        username: data.authUsername ?? '',
        password: data.authPassword ?? '',
      };
    case 'apiKey':
      return { type: 'apiKey', token, ...(headerName ? { headerName } : {}) };
    default:
      return undefined;
  }
}

/** The other way round, for an `auth` that came with a definition. */
export function httpAuthFields(auth: unknown): NodeData {
  if (!isRecord(auth)) return {};
  return pick(
    {
      authType: auth.type,
      authToken: auth.token,
      authUsername: auth.username,
      authPassword: auth.password,
      authHeaderName: auth.headerName,
    },
    kindOf('httpRequestNode').hidden!
  );
}

/** What has another shape in the editor than in the gateway. */
const NORMALIZE: Record<string, (data: NodeData) => NodeData> = {
  httpRequestNode: (data) => ({
    ...data,
    auth: data.authType === undefined ? data.auth : httpAuth(data),
  }),
  schemaValidatorNode: (data) => ({
    ...data,
    schema: parseSchema(data.schema),
    strict: (data.strict ?? data.strictMode) || undefined,
  }),
  webhookResponseNode: (data) => ({ ...data, headers: parseHeaders(data.headers) }),
};

function pick(source: NodeData, keys: string[]): NodeData {
  const picked: NodeData = {};
  for (const key of keys) {
    const value = source[key];
    // An empty text is a value to store; anywhere else it is an empty field.
    if (value === undefined || value === null || (value === '' && key !== 'value')) continue;
    picked[key] = value;
  }
  return picked;
}

/** The data of a node without what a run left in it, complete and in the shape the gateway reads. */
export function cleanNodeData(type: string | undefined, raw: NodeData): NodeData {
  const { label, required = {}, optional = [], hidden = [], retry } = kindOf(type);
  const data = NORMALIZE[type ?? '']?.(raw) ?? raw;
  const clean: NodeData = { label: data.label ?? (label || undefined) };
  for (const [key, fallback] of Object.entries(required)) {
    clean[key] = data[key] ?? structuredClone(fallback);
  }
  if (type === 'dataStoreNode' && clean.operation === 'list') delete clean.key;
  return {
    ...clean,
    ...pick(data, [...optional, ...hidden, 'description', 'outputAlias']),
    ...(retry ? pick(data, ['retryCount', 'timeoutMs']) : {}),
  };
}
