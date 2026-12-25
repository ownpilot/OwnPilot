/**
 * Budget Manager
 *
 * Manages spending limits and alerts.
 */

import { EventEmitter } from 'node:events';
import type { BudgetConfig, BudgetStatus, UsageRecord } from './types.js';
import type { UsageTracker } from './usage-tracker.js';
import { costLog, usagePeriodStarts } from './usage-tracker.js';

type Period = 'daily' | 'weekly' | 'monthly';

/** Stored spend since each given time, in USD. */
export type SpendSource = (since: Record<Period, Date>) => Promise<Record<Period, number>>;

/**
 * Budget Manager - Manages spending limits and alerts
 */
export class BudgetManager extends EventEmitter {
  private readonly tracker: UsageTracker;
  private config: BudgetConfig;
  private alertsSent: Set<string> = new Set();
  private spendSource?: SpendSource;

  constructor(tracker: UsageTracker, config?: Partial<BudgetConfig>) {
    super();
    this.tracker = tracker;
    this.config = {
      alertThresholds: [50, 75, 90, 100],
      limitAction: 'warn',
      ...config,
    };

    // Listen for usage events
    this.tracker.on('usage', (record: UsageRecord) => {
      this.checkBudget(record).catch((e) => costLog.error('Budget check failed:', e));
    });
  }

  /**
   * Configure budget
   */
  configure(config: Partial<BudgetConfig>): void {
    this.config = { ...this.config, ...config };
  }

  getConfig(): BudgetConfig {
    return { ...this.config };
  }

  /**
   * Count stored spend too. The tracker holds a limited number of records and
   * starts empty, so on its own it would forget spend.
   */
  setSpendSource(source: SpendSource): void {
    this.spendSource = source;
  }

  private async getSpend(): Promise<Record<Period, number>> {
    const [daily, weekly, monthly, stored] = await Promise.all([
      this.tracker.getTodayUsage(),
      this.tracker.getWeekUsage(),
      this.tracker.getMonthUsage(),
      this.spendSource?.(usagePeriodStarts()).catch((e: unknown) => {
        costLog.warn('Stored spend unavailable, using this session only:', e);
        return undefined;
      }),
    ]);
    // The newest record may not be stored yet, so take the higher number.
    return {
      daily: Math.max(daily.totalCost, stored?.daily ?? 0),
      weekly: Math.max(weekly.totalCost, stored?.weekly ?? 0),
      monthly: Math.max(monthly.totalCost, stored?.monthly ?? 0),
    };
  }

  /**
   * Get current budget status
   */
  async getStatus(): Promise<BudgetStatus> {
    const spend = await this.getSpend();
    const period = (spent: number, limit?: number) => ({
      spent,
      limit,
      percentage: limit ? (spent / limit) * 100 : 0,
      remaining: limit ? Math.max(0, limit - spent) : undefined,
    });

    const status: BudgetStatus = {
      daily: period(spend.daily, this.config.dailyLimit),
      weekly: period(spend.weekly, this.config.weeklyLimit),
      monthly: period(spend.monthly, this.config.monthlyLimit),
      alerts: [],
      limitAction: this.config.limitAction,
    };

    // Check for active alerts
    for (const threshold of this.config.alertThresholds) {
      if (status.daily.percentage >= threshold && this.config.dailyLimit) {
        status.alerts.push({
          type: 'daily',
          threshold,
          currentSpend: status.daily.spent,
          limit: this.config.dailyLimit,
          timestamp: new Date().toISOString(),
        });
      }
      if (status.weekly.percentage >= threshold && this.config.weeklyLimit) {
        status.alerts.push({
          type: 'weekly',
          threshold,
          currentSpend: status.weekly.spent,
          limit: this.config.weeklyLimit,
          timestamp: new Date().toISOString(),
        });
      }
      if (status.monthly.percentage >= threshold && this.config.monthlyLimit) {
        status.alerts.push({
          type: 'monthly',
          threshold,
          currentSpend: status.monthly.spent,
          limit: this.config.monthlyLimit,
          timestamp: new Date().toISOString(),
        });
      }
    }

    return status;
  }

  /**
   * Check if a request is within budget
   */
  async canSpend(estimatedCost: number): Promise<{
    allowed: boolean;
    reason?: string;
    recommendation?: string;
  }> {
    const status = await this.getStatus();

    // Check per-request limit
    if (this.config.perRequestLimit && estimatedCost > this.config.perRequestLimit) {
      return {
        allowed: this.config.limitAction === 'warn',
        reason: `Request cost ($${estimatedCost.toFixed(4)}) exceeds per-request limit ($${this.config.perRequestLimit.toFixed(4)})`,
        recommendation: this.config.fallbackModel
          ? `Consider using ${this.config.fallbackModel} instead`
          : 'Consider using a cheaper model',
      };
    }

    // Check daily limit
    if (this.config.dailyLimit) {
      const newDaily = status.daily.spent + estimatedCost;
      if (newDaily > this.config.dailyLimit) {
        return {
          allowed: this.config.limitAction === 'warn',
          reason: `Daily budget exceeded ($${newDaily.toFixed(4)} > $${this.config.dailyLimit.toFixed(4)})`,
          recommendation: 'Wait until tomorrow or increase daily limit',
        };
      }
    }

    // Check weekly limit
    if (this.config.weeklyLimit) {
      const newWeekly = status.weekly.spent + estimatedCost;
      if (newWeekly > this.config.weeklyLimit) {
        return {
          allowed: this.config.limitAction === 'warn',
          reason: `Weekly budget exceeded ($${newWeekly.toFixed(4)} > $${this.config.weeklyLimit.toFixed(4)})`,
          recommendation: 'Wait until next week or increase weekly limit',
        };
      }
    }

    // Check monthly limit
    if (this.config.monthlyLimit) {
      const newMonthly = status.monthly.spent + estimatedCost;
      if (newMonthly > this.config.monthlyLimit) {
        return {
          allowed: this.config.limitAction === 'warn',
          reason: `Monthly budget exceeded ($${newMonthly.toFixed(4)} > $${this.config.monthlyLimit.toFixed(4)})`,
          recommendation: 'Wait until next month or increase monthly limit',
        };
      }
    }

    return { allowed: true };
  }

  /**
   * Check budget after usage and emit alerts
   */
  private async checkBudget(_record: UsageRecord): Promise<void> {
    const status = await this.getStatus();

    for (const alert of status.alerts) {
      const alertKey = `${alert.type}_${alert.threshold}`;

      // Only emit each alert once per day — on the LOCAL day, the same basis
      // the usage windows use (getTodayUsage/getWeekUsage/getMonthUsage all
      // start at local midnight). A UTC-date key suppressed the new local
      // day's alerts for the first |UTC offset| hours after local midnight
      // in UTC+ timezones (and dropped them entirely when no further usage
      // occurred before UTC midnight).
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
        now.getDate()
      ).padStart(2, '0')}`;
      const fullKey = `${alertKey}_${today}`;

      if (!this.alertsSent.has(fullKey)) {
        this.alertsSent.add(fullKey);
        this.emit('alert', alert);
      }
    }
  }
}
