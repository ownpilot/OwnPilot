/**
 * Usage Tracker
 *
 * Records and analyzes API usage.
 */

import { EventEmitter } from 'node:events';
import { getLog } from '../services/get-log.js';
import { generateId } from '../services/id-utils.js';
import type { AIProvider, DailyUsage, ProviderUsage, UsageRecord, UsageSummary } from './types.js';
import { calculateCost } from './calculator.js';

export const costLog = getLog('Costs');

/** Maximum in-memory records to keep (prevents unbounded growth) */
export const MAX_RECORDS = 10_000;

/**
 * One CSV cell. String fields (model/provider/ids) are caller-supplied — via
 * POST /costs/record any 1..200 char model — so quote per RFC 4180 and defuse
 * a leading formula trigger before a spreadsheet evaluates it.
 */
function csvCell(value: string | number | undefined): string {
  if (typeof value !== 'string') return String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Local start of today, this week (Sunday) and this month. */
export function usagePeriodStarts(now = new Date()): { daily: Date; weekly: Date; monthly: Date } {
  const year = now.getFullYear();
  const month = now.getMonth();
  return {
    daily: new Date(year, month, now.getDate()),
    weekly: new Date(year, month, now.getDate() - now.getDay()),
    monthly: new Date(year, month, 1),
  };
}

/**
 * Usage Tracker - Records and analyzes API usage
 */
export class UsageTracker extends EventEmitter {
  private records: UsageRecord[] = [];
  private initialized = false;
  private _onRecord?: (record: UsageRecord) => Promise<void>;

  /**
   * Register a callback invoked on every record() call.
   * Intended for DB persistence (fire-and-forget, errors are logged and swallowed).
   * Must be set before any records are collected.
   */
  setRecordCallback(fn: (record: UsageRecord) => Promise<void>): void {
    this._onRecord = fn;
  }

  /**
   * Initialize tracker (no-op, kept for backward compatibility)
   */
  async initialize(): Promise<void> {
    this.initialized = true;
  }

  /** Add stored records (oldest first), so that totals cover the time before a restart. */
  restore(stored: readonly UsageRecord[]): void {
    const known = new Set(this.records.map((r) => r.id));
    this.records = [...stored.filter((r) => !known.has(r.id)), ...this.records].slice(-MAX_RECORDS);
  }

  /**
   * Record a usage event. The tokens give the cost, unless it is known otherwise.
   */
  async record(
    usage: Omit<UsageRecord, 'id' | 'timestamp' | 'cost'> & { cost?: number }
  ): Promise<UsageRecord> {
    await this.ensureInitialized();

    const cost =
      usage.cost ??
      calculateCost(
        usage.provider,
        usage.model,
        usage.inputTokens,
        usage.outputTokens,
        undefined,
        usage
      );

    const record: UsageRecord = {
      ...usage,
      id: generateId('usage'),
      timestamp: new Date().toISOString(),
      cost,
    };

    this.records.push(record);

    // Cap in-memory records to prevent unbounded growth
    if (this.records.length > MAX_RECORDS) {
      this.records = this.records.slice(-MAX_RECORDS);
    }

    // Emit event for real-time tracking
    this.emit('usage', record);

    // DB persistence callback (fire-and-forget — log but don't throw)
    if (this._onRecord) {
      this._onRecord(record).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        costLog.warn(`[UsageTracker] DB persist callback failed: ${msg}`);
      });
    }

    return record;
  }

  /**
   * Get usage for a time period
   */
  async getUsage(
    startDate: Date,
    endDate: Date = new Date(),
    filters?: {
      userId?: string;
      provider?: AIProvider;
      model?: string;
    }
  ): Promise<UsageRecord[]> {
    await this.ensureInitialized();

    return this.records.filter((r) => {
      const timestamp = new Date(r.timestamp);
      if (timestamp < startDate || timestamp > endDate) return false;
      if (filters?.userId && r.userId !== filters.userId) return false;
      if (filters?.provider && r.provider !== filters.provider) return false;
      if (filters?.model && r.model !== filters.model) return false;
      return true;
    });
  }

  /**
   * Get usage summary
   */
  async getSummary(
    startDate: Date,
    endDate: Date = new Date(),
    userId?: string
  ): Promise<UsageSummary> {
    const records = await this.getUsage(startDate, endDate, { userId });

    const summary: UsageSummary = {
      periodStart: startDate.toISOString(),
      periodEnd: endDate.toISOString(),
      totalRequests: records.length,
      successfulRequests: records.filter((r) => !r.error).length,
      failedRequests: records.filter((r) => r.error).length,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCost: 0,
      averageLatencyMs: 0,
      byProvider: {} as Record<AIProvider, ProviderUsage>,
      byModel: {},
      byUser: {},
      daily: [],
    };

    // Daily buckets
    const dailyMap = new Map<string, DailyUsage>();

    // Process each record
    let totalLatency = 0;
    for (const record of records) {
      summary.totalInputTokens += record.inputTokens;
      summary.totalOutputTokens += record.outputTokens;
      summary.totalCost += record.cost;
      totalLatency += record.latencyMs;

      // By provider
      if (!summary.byProvider[record.provider]) {
        summary.byProvider[record.provider] = {
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cost: 0,
          averageLatencyMs: 0,
        };
      }
      const providerStats = summary.byProvider[record.provider];
      providerStats.requests++;
      providerStats.inputTokens += record.inputTokens;
      providerStats.outputTokens += record.outputTokens;
      providerStats.cost += record.cost;
      providerStats.averageLatencyMs += record.latencyMs;

      // By model
      if (!summary.byModel[record.model]) {
        summary.byModel[record.model] = {
          provider: record.provider,
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cost: 0,
          averageLatencyMs: 0,
        };
      }
      const modelStats = summary.byModel[record.model]!;
      modelStats.requests++;
      modelStats.inputTokens += record.inputTokens;
      modelStats.outputTokens += record.outputTokens;
      modelStats.cost += record.cost;
      modelStats.averageLatencyMs += record.latencyMs;

      // By user
      summary.byUser[record.userId] = (summary.byUser[record.userId] ?? 0) + record.cost;

      // Daily — keyed by the LOCAL calendar day, the same basis as the
      // windows (getTodayUsage/getWeekUsage/getMonthUsage start at local
      // midnight). The UTC date filed early-morning usage under yesterday.
      const ts = new Date(record.timestamp);
      const dateKey = `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(
        ts.getDate()
      ).padStart(2, '0')}`;
      if (!dailyMap.has(dateKey)) {
        dailyMap.set(dateKey, {
          date: dateKey,
          requests: 0,
          cost: 0,
          inputTokens: 0,
          outputTokens: 0,
        });
      }
      const daily = dailyMap.get(dateKey)!;
      daily.requests++;
      daily.cost += record.cost;
      daily.inputTokens += record.inputTokens;
      daily.outputTokens += record.outputTokens;
    }

    // Calculate averages
    if (records.length > 0) {
      summary.averageLatencyMs = totalLatency / records.length;

      for (const provider of Object.keys(summary.byProvider) as AIProvider[]) {
        const stats = summary.byProvider[provider];
        stats.averageLatencyMs = stats.averageLatencyMs / stats.requests;
      }

      for (const model of Object.keys(summary.byModel)) {
        const stats = summary.byModel[model]!;
        stats.averageLatencyMs = stats.averageLatencyMs / stats.requests;
      }
    }

    // Sort daily by date
    summary.daily = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    return summary;
  }

  /**
   * Get today's usage
   */
  async getTodayUsage(userId?: string): Promise<UsageSummary> {
    const now = new Date();
    return this.getSummary(usagePeriodStarts(now).daily, now, userId);
  }

  /**
   * Get this week's usage
   */
  async getWeekUsage(userId?: string): Promise<UsageSummary> {
    const now = new Date();
    return this.getSummary(usagePeriodStarts(now).weekly, now, userId);
  }

  /**
   * Get this month's usage
   */
  async getMonthUsage(userId?: string): Promise<UsageSummary> {
    const now = new Date();
    return this.getSummary(usagePeriodStarts(now).monthly, now, userId);
  }

  /**
   * Get most expensive requests
   */
  async getMostExpensiveRequests(limit: number = 10, startDate?: Date): Promise<UsageRecord[]> {
    await this.ensureInitialized();

    let records = this.records;
    if (startDate) {
      records = records.filter((r) => new Date(r.timestamp) >= startDate);
    }

    // Sort a COPY: without startDate, `records` aliases this.records, and
    // Array#sort mutates in place — a read method must not reorder the
    // tracker's shared chronological store (every later getUsage() and
    // exportUsage() would silently observe cost order).
    return [...records].sort((a, b) => b.cost - a.cost).slice(0, limit);
  }

  /**
   * Export usage data
   */
  async exportUsage(
    startDate: Date,
    endDate: Date,
    format: 'json' | 'csv' = 'json'
  ): Promise<string> {
    const records = await this.getUsage(startDate, endDate);

    if (format === 'csv') {
      const headers = [
        'id',
        'timestamp',
        'userId',
        'provider',
        'model',
        'inputTokens',
        'outputTokens',
        'cost',
        'latencyMs',
        'requestType',
      ].join(',');

      const rows = records.map((r) =>
        [
          r.id,
          r.timestamp,
          r.userId,
          r.provider,
          r.model,
          r.inputTokens,
          r.outputTokens,
          r.cost.toFixed(6),
          r.latencyMs,
          r.requestType,
        ]
          .map(csvCell)
          .join(',')
      );

      return [headers, ...rows].join('\n');
    }

    return JSON.stringify(records, null, 2);
  }

  // Private methods

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }
}
