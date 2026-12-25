/**
 * LogService Implementation
 *
 * Structured logging with two modes:
 * - Development: Human-readable colored output with module prefix
 * - Production: JSON structured output
 *
 * Usage:
 *   const log = createLogService({ level: 'info' });
 *   log.info('Server started', { port: 8080 });
 *
 *   const chatLog = log.child('Chat');
 *   chatLog.info('Processing message');
 *   // Dev:  [Chat] Processing message
 *   // Prod: {"level":"info","ts":"...","module":"Chat","msg":"Processing message"}
 */

import type { ILogService, LogLevel } from '@ownpilot/core/services';

export interface LogServiceOptions {
  level?: LogLevel;
  json?: boolean;
}

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

/**
 * Resolve a level name to its rank. LOG_LEVEL comes straight from the
 * environment, so accept any case and fall back to 'info' for unknown values —
 * an unresolved rank (undefined) fails every `<=` check and silently mutes
 * warn/info/debug on this logger while child() falls back to 'info'.
 */
function resolveLevel(level: string | undefined): number {
  const key = (level ?? 'info').trim().toLowerCase();
  return Object.hasOwn(LOG_LEVELS, key) ? LOG_LEVELS[key as LogLevel] : LOG_LEVELS.info;
}

/** Record keys owned by the logger; caller data must not overwrite them. */
const RESERVED_KEYS = new Set(['level', 'ts', 'module', 'msg']);

function serializeError(err: Error): Record<string, unknown> {
  // message/stack/name are non-enumerable, so a bare Error stringifies to {}.
  const out: Record<string, unknown> = { ...err, name: err.name, message: err.message };
  if (err.stack) out.stack = err.stack;
  if (err.cause !== undefined) out.cause = err.cause;
  return out;
}

/**
 * JSON.stringify replacer that never throws on log data: expands nested
 * Errors, stringifies BigInt and replaces circular references.
 */
function safeReplacer(): (this: unknown, key: string, value: unknown) => unknown {
  // Parallel stacks: the objects as found (cycle detection) and as emitted
  // (what JSON.stringify passes back as `this` for their children).
  const originals: object[] = [];
  const emitted: object[] = [];
  return function (this: unknown, _key: string, value: unknown): unknown {
    if (typeof value === 'bigint') return value.toString();
    if (typeof value !== 'object' || value === null) return value;
    while (emitted.length > 0 && emitted[emitted.length - 1] !== this) {
      emitted.pop();
      originals.pop();
    }
    if (originals.includes(value)) return '[Circular]';
    const out = value instanceof Error ? serializeError(value) : value;
    originals.push(value);
    emitted.push(out);
    return out;
  };
}

export class LogService implements ILogService {
  private readonly level: number;
  private readonly module: string | null;
  private readonly json: boolean;

  constructor(options?: LogServiceOptions & { module?: string }) {
    this.level = resolveLevel(options?.level);
    this.module = options?.module ?? null;
    this.json = options?.json ?? process.env.NODE_ENV === 'production';
  }

  debug(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.debug) this.write('debug', message, data);
  }

  info(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.info) this.write('info', message, data);
  }

  warn(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.warn) this.write('warn', message, data);
  }

  error(message: string, data?: unknown): void {
    this.write('error', message, data);
  }

  child(module: string): ILogService {
    const childModule = this.module ? `${this.module}:${module}` : module;
    const levelName = (Object.entries(LOG_LEVELS).find(([, v]) => v === this.level)?.[0] ??
      'info') as LogLevel;
    return new LogService({
      level: levelName,
      json: this.json,
      module: childModule,
    });
  }

  private write(level: LogLevel, message: string, data?: unknown): void {
    const fn =
      level === 'error'
        ? console.error
        : level === 'warn'
          ? console.warn
          : level === 'debug'
            ? console.debug
            : console.log;

    if (this.json) {
      fn(this.formatJson(level, message, data));
    } else {
      const prefix = this.module ? `[${this.module}] ` : '';
      if (data !== undefined) {
        fn(`${prefix}${message}`, data);
      } else {
        fn(`${prefix}${message}`);
      }
    }
  }

  private formatJson(level: LogLevel, message: string, data: unknown): string {
    const header = {
      level,
      ts: new Date().toISOString(),
      ...(this.module ? { module: this.module } : {}),
      msg: message,
    };
    try {
      const record =
        data instanceof Error
          ? { error: data.message, stack: data.stack }
          : data && typeof data === 'object' && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : data !== undefined
              ? { data }
              : {};
      // Caller keys that collide with the logger's own fields are kept under a
      // `data_` prefix instead of overwriting the record's level/msg/ts/module.
      const fields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        fields[RESERVED_KEYS.has(key) ? `data_${key}` : key] = value;
      }
      return JSON.stringify({ ...header, ...fields }, safeReplacer());
    } catch (err) {
      // A throwing getter/toJSON in caller data must not turn a log call into
      // an exception in the caller.
      return JSON.stringify({
        ...header,
        logSerializationError: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Create a new LogService instance.
 */
export function createLogService(options?: LogServiceOptions): ILogService {
  return new LogService(options);
}
