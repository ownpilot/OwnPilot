/**
 * Plan Executor
 *
 * Executes multi-step plans autonomously with support for
 * pause/resume, checkpointing, and failure recovery.
 */

import { fallbackModel } from '../services/llm/fallback-model.js';
import { EventEmitter } from 'events';
import {
  type Plan,
  type PlanStep,
  type PlanStatus,
  type StepConfig,
} from '../db/repositories/plans.js';
import {
  PLAN_MAX_STALL,
  PLAN_STALL_RETRY_MS,
  PLAN_MAX_BACKOFF_MS,
  PLAN_MAX_LOOP_ITERATIONS,
  PLAN_STEP_TIMEOUT_MS,
} from '../config/defaults.js';
import { executeTool, hasTool } from '../services/tool/executor.js';
import { getPlanService, type IPlanService } from '@ownpilot/core/services';
import { executionPermissionsRepo } from '../db/repositories/execution-permissions.js';
import { downgradePromptToBlocked } from '../services/permission/utils.js';
import { getErrorMessage } from '../utils/common.js';
import { acquireAgentLane } from '../services/agent/agent-lane.js';
import { getLog } from '../services/log.js';

const log = getLog('PlanExecutor');

/** Decisions get an agent of their own; the default one holds the channel chats. */
const PLAN_DECISION_AGENT_KEY = 'plan-decision';

// ============================================================================
// Types
// ============================================================================

interface ExecutorConfig {
  userId?: string;
  /** Maximum concurrent step executions */
  maxConcurrent?: number;
  /** Default step timeout in ms */
  defaultTimeout?: number;
  /** Enable verbose logging */
  verbose?: boolean;
  /** Autonomy level (0-4) */
  autonomyLevel?: number;
  /** Enable wave-based execution for dependency-aware parallelism */
  enableWaveExecution?: boolean;
}

interface StepExecutionContext {
  plan: Plan;
  step: PlanStep;
  previousResults: Map<string, unknown>;
  abortSignal?: AbortSignal;
}

type StepHandler = (config: StepConfig, context: StepExecutionContext) => Promise<StepResult>;

interface StepResult {
  success: boolean;
  data?: unknown;
  error?: string;
  nextStep?: string;
  shouldPause?: boolean;
  requiresApproval?: boolean;
}

interface ExecutionResult {
  planId: string;
  status: PlanStatus;
  completedSteps: number;
  totalSteps: number;
  duration: number;
  results: Map<string, unknown>;
  error?: string;
}

// ============================================================================
// Plan Executor
// ============================================================================

// Run ownership is process-wide, not per-instance: every caller (routes, plan
// tools) obtains an executor via getPlanExecutor({ userId }), which builds a
// fresh instance per call, so pause/abort/status must see plans that another
// instance started, and the "already running" guard must span instances.
const sharedRunningPlans = new Map<string, AbortController>();
const sharedPausedPlans = new Set<string>();

export class PlanExecutor extends EventEmitter {
  private config: Required<ExecutorConfig>;
  private planService: IPlanService;
  private stepHandlers: Map<string, StepHandler> = new Map();
  private runningPlans: Map<string, AbortController> = sharedRunningPlans;
  private pausedPlans: Set<string> = sharedPausedPlans;

  constructor(config: ExecutorConfig = {}) {
    super();
    this.config = {
      userId: config.userId ?? 'default',
      maxConcurrent: config.maxConcurrent ?? 5,
      defaultTimeout: config.defaultTimeout ?? PLAN_STEP_TIMEOUT_MS,
      verbose: config.verbose ?? false,
      autonomyLevel: config.autonomyLevel ?? 1,
      enableWaveExecution: config.enableWaveExecution ?? false,
    };
    this.planService = getPlanService();
    this.registerDefaultHandlers();
  }

  // ============================================================================
  // Public API
  // ============================================================================

  /**
   * Execute a plan
   */
  async execute(planId: string): Promise<ExecutionResult> {
    const plan = await this.planService.getPlan(this.config.userId, planId);
    if (!plan) {
      throw new Error(`Plan not found: ${planId}`);
    }

    if (this.runningPlans.has(planId)) {
      throw new Error(`Plan already running: ${planId}`);
    }

    const abortController = new AbortController();
    this.runningPlans.set(planId, abortController);
    this.pausedPlans.delete(planId);

    const startTime = Date.now();
    const results = new Map<string, unknown>();

    try {
      // Update plan status
      await this.planService.updatePlan(this.config.userId, planId, { status: 'running' });
      await this.planService.logEvent(this.config.userId, planId, 'started');
      this.emit('plan:started', plan);

      // Load previous results if resuming
      const steps = await this.planService.getSteps(this.config.userId, planId);
      for (const step of steps) {
        if (step.status === 'completed' && step.result) {
          results.set(step.id, step.result);
        }
      }

      // Execute steps
      await this.executeSteps(planId, results, abortController.signal);

      // Check final status
      const updatedPlan = await this.planService.getPlan(this.config.userId, planId);
      if (!updatedPlan) {
        throw new Error(`Plan ${planId} was deleted during execution`);
      }
      const completedSteps = (
        await this.planService.getStepsByStatus(this.config.userId, planId, 'completed')
      ).length;
      const totalSteps = steps.length;

      const result: ExecutionResult = {
        planId,
        status: updatedPlan.status,
        completedSteps,
        totalSteps,
        duration: Date.now() - startTime,
        results,
      };

      if (updatedPlan.status === 'completed') {
        await this.planService.logEvent(this.config.userId, planId, 'completed', undefined, {
          duration: result.duration,
        });
        this.emit('plan:completed', updatedPlan, result);
      }

      return result;
    } catch (error) {
      // If the signal was already aborted when we reached here, this is a
      // user-initiated abort(): it has already persisted status='cancelled'
      // and the execution loop threw 'Plan execution aborted'. Capture that
      // BEFORE our own abort() call below so we can tell a cancellation apart
      // from a genuine failure — otherwise the catch would overwrite the
      // 'cancelled' status with 'failed' (and fire plan:failed) for every
      // user cancel of a running plan.
      const wasCancelled = abortController.signal.aborted;

      // Signal cancellation to any pending step execution
      abortController.abort();

      if (wasCancelled) {
        return {
          planId,
          status: 'cancelled',
          completedSteps: (
            await this.planService.getStepsByStatus(this.config.userId, planId, 'completed')
          ).length,
          totalSteps: (await this.planService.getSteps(this.config.userId, planId)).length,
          duration: Date.now() - startTime,
          results,
        };
      }

      const errorMessage = getErrorMessage(error);
      await this.planService.updatePlan(this.config.userId, planId, {
        status: 'failed',
        error: errorMessage,
      });
      await this.planService.logEvent(this.config.userId, planId, 'failed', undefined, {
        error: errorMessage,
      });
      this.emit('plan:failed', plan, errorMessage);

      return {
        planId,
        status: 'failed',
        completedSteps: (
          await this.planService.getStepsByStatus(this.config.userId, planId, 'completed')
        ).length,
        totalSteps: (await this.planService.getSteps(this.config.userId, planId)).length,
        duration: Date.now() - startTime,
        results,
        error: errorMessage,
      };
    } finally {
      this.runningPlans.delete(planId);
    }
  }

  /**
   * Pause a running plan
   */
  async pause(planId: string): Promise<boolean> {
    const controller = this.runningPlans.get(planId);
    // An aborted run has already persisted 'cancelled' (terminal); a pause
    // (e.g. a user_input step finishing after the abort) must not reopen it.
    if (!controller || controller.signal.aborted) {
      return false;
    }

    this.pausedPlans.add(planId);
    await this.planService.updatePlan(this.config.userId, planId, { status: 'paused' });
    await this.planService.logEvent(this.config.userId, planId, 'paused');

    const plan = await this.planService.getPlan(this.config.userId, planId);
    if (plan) {
      this.emit('plan:paused', plan);
    }

    return true;
  }

  /**
   * Resume a paused plan
   */
  async resume(planId: string): Promise<ExecutionResult> {
    const plan = await this.planService.getPlan(this.config.userId, planId);
    if (!plan) {
      throw new Error(`Plan not found: ${planId}`);
    }

    if (plan.status !== 'paused') {
      throw new Error(`Plan is not paused: ${planId}`);
    }

    // pause() persists 'paused' at once, but the run only exits after its
    // in-flight step finishes. Refuse BEFORE touching state: clearing the flag
    // and writing 'running' here would let the exiting run record 'running'
    // as its final status, leaving no run behind a plan nothing can control.
    if (this.runningPlans.has(planId)) {
      throw new Error(`Plan is still pausing (a step is in flight): ${planId}`);
    }

    this.pausedPlans.delete(planId);
    await this.planService.updatePlan(this.config.userId, planId, { status: 'running' });
    await this.planService.logEvent(this.config.userId, planId, 'resumed');
    this.emit('plan:resumed', plan);

    return this.execute(planId);
  }

  /**
   * Abort a running plan
   */
  async abort(planId: string): Promise<boolean> {
    let controller = this.runningPlans.get(planId);
    if (!controller) {
      // A paused plan has no live run but is still resumable: cancel it so
      // Abort is not a silent no-op that a later resume() would undo.
      const plan = await this.planService.getPlan(this.config.userId, planId);
      controller = this.runningPlans.get(planId);
      if (!controller) {
        if (plan?.status !== 'paused') return false;
        this.pausedPlans.delete(planId);
        await this.planService.updatePlan(this.config.userId, planId, { status: 'cancelled' });
        await this.planService.logEvent(this.config.userId, planId, 'cancelled');
        return true;
      }
    }

    controller.abort();
    await this.planService.updatePlan(this.config.userId, planId, { status: 'cancelled' });
    await this.planService.logEvent(this.config.userId, planId, 'cancelled');

    return true;
  }

  /**
   * Create a checkpoint for a plan
   */
  async checkpoint(planId: string, data?: unknown): Promise<void> {
    const checkpointData = {
      timestamp: new Date().toISOString(),
      data,
    };

    await this.planService.updatePlan(this.config.userId, planId, {
      checkpoint: JSON.stringify(checkpointData),
    });
    await this.planService.logEvent(
      this.config.userId,
      planId,
      'checkpoint',
      undefined,
      checkpointData
    );
  }

  /**
   * Restore a plan from checkpoint
   */
  async restoreFromCheckpoint(planId: string): Promise<unknown | null> {
    const plan = await this.planService.getPlan(this.config.userId, planId);
    if (!plan?.checkpoint) {
      return null;
    }

    try {
      return JSON.parse(plan.checkpoint);
    } catch {
      return null;
    }
  }

  /**
   * Register a step handler
   */
  registerHandler(type: string, handler: StepHandler): void {
    this.stepHandlers.set(type, handler);
  }

  /**
   * Check if a plan is running
   */
  isRunning(planId: string): boolean {
    return this.runningPlans.has(planId);
  }

  /**
   * Check if a plan is paused
   */
  isPaused(planId: string): boolean {
    return this.pausedPlans.has(planId);
  }

  /**
   * Get all running plan IDs
   */
  getRunningPlans(): string[] {
    return Array.from(this.runningPlans.keys());
  }

  // ============================================================================
  // Step Execution
  // ============================================================================

  private async executeSteps(
    planId: string,
    results: Map<string, unknown>,
    signal: AbortSignal
  ): Promise<void> {
    if (this.config.enableWaveExecution) {
      return this.executeStepsInWaves(planId, results, signal);
    }
    return this.executeStepsSequential(planId, results, signal);
  }

  /**
   * Wave-based execution: executes independent steps in parallel waves
   * Respects dependency graph for optimal parallelization
   */
  private async executeStepsInWaves(
    planId: string,
    results: Map<string, unknown>,
    signal: AbortSignal
  ): Promise<void> {
    let waveNum = 0;
    let stallCount = 0;

    while (true) {
      // Yield to event loop
      await new Promise((r) => setTimeout(r, 0));

      // Check for abort
      if (signal.aborted) {
        throw new Error('Plan execution aborted');
      }

      // Check for pause
      if (this.pausedPlans.has(planId)) {
        return;
      }

      // Get current plan state
      const plan = await this.planService.getPlan(this.config.userId, planId);
      if (!plan) {
        throw new Error(`Plan ${planId} was deleted during execution`);
      }

      // Get all pending steps
      const pendingSteps = await this.planService.getStepsByStatus(
        this.config.userId,
        planId,
        'pending'
      );

      if (pendingSteps.length === 0) {
        // All steps completed or no runnable steps
        const allSteps = await this.planService.getSteps(this.config.userId, planId);
        const hasPendingOrRunning = allSteps.some(
          (s) => s.status === 'pending' || s.status === 'running'
        );

        if (!hasPendingOrRunning) {
          // abort() may have persisted 'cancelled' while we were polling;
          // never overwrite that terminal status with 'completed'.
          if (signal.aborted) throw new Error('Plan execution aborted');
          await this.planService.updatePlan(this.config.userId, planId, { status: 'completed' });
          await this.planService.recalculateProgress(this.config.userId, planId);
          return;
        }

        // Only steps left in 'running' remain. Each wave is awaited before the
        // next poll, so none of them are ours: they are stale and will never
        // finish. Bound the wait instead of polling forever.
        stallCount++;
        if (stallCount >= PLAN_MAX_STALL) {
          const stalledError = 'Plan stalled: steps left in running state never completed';
          await this.planService.updatePlan(this.config.userId, planId, {
            status: 'failed',
            error: stalledError,
          });
          throw new Error(stalledError);
        }

        // Wait and retry
        await new Promise((r) => setTimeout(r, PLAN_STALL_RETRY_MS));
        continue;
      }

      // Find ready steps (all dependencies met)
      const readySteps: PlanStep[] = [];
      for (const step of pendingSteps) {
        if (await this.planService.areDependenciesMet(this.config.userId, step.id)) {
          readySteps.push(step);
        }
      }

      if (readySteps.length === 0) {
        // Nothing is in flight between waves, so a pending step whose
        // dependencies are unmet now (failed / skipped / missing dependency)
        // can never become ready: bound the wait like the sequential path.
        stallCount++;
        this.log(`No runnable steps (stall ${stallCount}/${PLAN_MAX_STALL})`);
        if (stallCount >= PLAN_MAX_STALL) {
          for (const s of pendingSteps) {
            await this.planService.updateStep(this.config.userId, s.id, { status: 'blocked' });
          }
          await this.planService.updatePlan(this.config.userId, planId, {
            status: 'failed',
            error: 'Dependency deadlock: all pending steps have unmet dependencies',
          });
          throw new Error('Dependency deadlock: all pending steps have unmet dependencies');
        }
        await new Promise((r) => setTimeout(r, PLAN_STALL_RETRY_MS));
        continue;
      }
      stallCount = 0;

      // Execute this wave
      waveNum++;
      this.log(`Wave ${waveNum}: executing ${readySteps.length} step(s) in parallel`);

      // Execute steps in parallel with concurrency limit
      const executingSteps = new Set<string>();
      const stepPromises: Promise<void>[] = [];

      for (const step of readySteps) {
        // Stop scheduling new steps if the plan was aborted mid-wave. We must
        // NOT throw here — that would orphan the already-pushed stepPromises
        // (Promise.all below is what attaches their rejection handlers), so a
        // later-failing in-flight step would surface as an unhandled rejection.
        // Instead break, let Promise.all await what was scheduled, then throw.
        if (signal.aborted) break;

        // Respect maxConcurrent. Re-check abort inside the slot-wait so a
        // cancelled plan with every slot full of slow steps stops promptly
        // rather than spinning this poll until a step happens to finish.
        while (executingSteps.size >= this.config.maxConcurrent) {
          if (signal.aborted) break;
          await new Promise((r) => setTimeout(r, 10));
        }
        if (signal.aborted) break;

        executingSteps.add(step.id);
        const promise = this.executeStep(planId, step, results, signal)
          .then(() => {
            executingSteps.delete(step.id);
          })
          .catch((error) => {
            executingSteps.delete(step.id);
            throw error;
          });
        stepPromises.push(promise);
      }

      // Wait for all steps in this wave to complete. Always awaited (even on
      // the abort break above) so no scheduled promise is left unhandled.
      await Promise.all(stepPromises);

      // Honor a mid-wave abort now that the scheduled steps have settled. The
      // wave-top check would also catch it next iteration, but throwing here
      // surfaces 'cancelled' immediately instead of looping once more.
      if (signal.aborted) {
        throw new Error('Plan execution aborted');
      }

      // Update progress
      await this.planService.recalculateProgress(this.config.userId, planId);

      // Check if plan should pause
      if (this.pausedPlans.has(planId)) {
        return;
      }
    }
  }

  /**
   * Sequential execution: original implementation
   */
  private async executeStepsSequential(
    planId: string,
    results: Map<string, unknown>,
    signal: AbortSignal
  ): Promise<void> {
    let stallCount = 0;
    const MAX_STALL = PLAN_MAX_STALL;

    while (true) {
      // Yield to event loop to prevent blocking
      await new Promise((r) => setTimeout(r, 0));

      // Check for abort
      if (signal.aborted) {
        throw new Error('Plan execution aborted');
      }

      // Check for pause
      if (this.pausedPlans.has(planId)) {
        return;
      }

      // Get next pending step
      const step = await this.planService.getNextStep(this.config.userId, planId);
      if (!step) {
        // abort() may have persisted 'cancelled' while getNextStep was in
        // flight; never overwrite that terminal status with 'completed'.
        if (signal.aborted) throw new Error('Plan execution aborted');
        // All steps completed
        await this.planService.updatePlan(this.config.userId, planId, { status: 'completed' });
        await this.planService.recalculateProgress(this.config.userId, planId);
        return;
      }

      // Check dependencies
      if (!(await this.planService.areDependenciesMet(this.config.userId, step.id))) {
        // Try to find another step that can run
        const pendingSteps = await this.planService.getStepsByStatus(
          this.config.userId,
          planId,
          'pending'
        );

        // Find a ready step (one with met dependencies)
        let readyStep: PlanStep | undefined;
        for (const s of pendingSteps) {
          if (await this.planService.areDependenciesMet(this.config.userId, s.id)) {
            readyStep = s;
            break;
          }
        }

        if (!readyStep) {
          stallCount++;
          this.log(`No runnable steps (stall ${stallCount}/${MAX_STALL})`);

          if (stallCount >= MAX_STALL) {
            // Deadlock detected — mark blocked steps and fail plan
            for (const s of pendingSteps) {
              if (!(await this.planService.areDependenciesMet(this.config.userId, s.id))) {
                await this.planService.updateStep(this.config.userId, s.id, { status: 'blocked' });
              }
            }
            await this.planService.updatePlan(this.config.userId, planId, {
              status: 'failed',
              error: 'Dependency deadlock: all pending steps have unmet dependencies',
            });
            throw new Error('Dependency deadlock: all pending steps have unmet dependencies');
          }

          // Wait before retrying to avoid busy loop
          await new Promise((r) => setTimeout(r, PLAN_STALL_RETRY_MS));
          continue;
        }

        // Found a runnable step — reset stall counter
        stallCount = 0;
        await this.executeStep(planId, readyStep, results, signal);
      } else {
        stallCount = 0;
        await this.executeStep(planId, step, results, signal);
      }

      // Update progress
      await this.planService.recalculateProgress(this.config.userId, planId);
    }
  }

  private async executeStep(
    planId: string,
    step: PlanStep,
    results: Map<string, unknown>,
    signal: AbortSignal
  ): Promise<void> {
    const plan = await this.planService.getPlan(this.config.userId, planId);
    if (!plan) {
      throw new Error(`Plan ${planId} was deleted during execution`);
    }

    // Update step status
    await this.planService.updateStep(this.config.userId, step.id, { status: 'running' });
    await this.planService.logEvent(this.config.userId, planId, 'step_started', step.id);
    this.emit('step:started', plan, step);

    // Per-attempt signal, aborted when the plan is aborted OR this attempt
    // times out. executeWithTimeout cannot cancel the handler, so without it a
    // timed-out handler (e.g. loop) keeps calling tools after the step has
    // already been failed, skipped or retried.
    const stepAbort = new AbortController();
    const context: StepExecutionContext = {
      plan,
      step,
      previousResults: results,
      abortSignal: stepAbort.signal,
    };

    try {
      // Get handler for step type
      const handler = this.stepHandlers.get(step.type);
      if (!handler) {
        throw new Error(`No handler for step type: ${step.type}`);
      }

      // Execute with timeout
      const timeout = step.timeoutMs ?? this.config.defaultTimeout;
      const onPlanAbort = () => stepAbort.abort();
      if (signal.aborted) stepAbort.abort();
      else signal.addEventListener('abort', onPlanAbort, { once: true });
      let result: StepResult;
      try {
        result = await this.executeWithTimeout(
          () => handler(step.config, context),
          timeout,
          () => stepAbort.abort()
        );
      } finally {
        signal.removeEventListener('abort', onPlanAbort);
      }

      // Handle result
      if (result.success) {
        results.set(step.id, result.data);
        await this.planService.updateStep(this.config.userId, step.id, {
          status: 'completed',
          result: result.data,
        });
        await this.planService.logEvent(this.config.userId, planId, 'step_completed', step.id, {
          result: result.data,
        });
        this.emit('step:completed', plan, step, result);

        // Handle branching
        if (result.nextStep) {
          // Jump to specific step (for conditions)
          const allSteps = await this.planService.getSteps(this.config.userId, planId);
          const targetStep = allSteps.find((s) => s.id === result.nextStep);
          if (targetStep && targetStep.status === 'pending') {
            // Mark skipped steps
            const steps = await this.planService.getSteps(this.config.userId, planId);
            for (const s of steps) {
              if (
                s.orderNum > step.orderNum &&
                s.orderNum < targetStep.orderNum &&
                s.status === 'pending'
              ) {
                await this.planService.updateStep(this.config.userId, s.id, { status: 'skipped' });
                this.emit('step:skipped', plan, s, 'Skipped due to condition branch');
              }
            }
          }
        }

        // Handle pause request
        if (result.shouldPause) {
          await this.pause(planId);
        }

        // Handle approval required (not for an aborted run: 'cancelled' is terminal)
        if (result.requiresApproval && !signal.aborted) {
          await this.planService.updatePlan(this.config.userId, planId, { status: 'paused' });
          this.emit('approval:required', plan, step, result.data);
          this.pausedPlans.add(planId);
        }
      } else {
        throw new Error(result.error || 'Step execution failed');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);

      // Check for retry with exponential backoff
      if (step.retryCount < step.maxRetries) {
        const retryNum = step.retryCount + 1;
        const backoffMs = Math.min(1000 * Math.pow(2, step.retryCount), PLAN_MAX_BACKOFF_MS);
        this.log(
          `Step ${step.name} failed, retrying in ${backoffMs}ms (${retryNum}/${step.maxRetries})`
        );

        await new Promise((r) => setTimeout(r, backoffMs));

        await this.planService.updateStep(this.config.userId, step.id, {
          status: 'pending',
          retryCount: retryNum,
          error: errorMessage,
        });
        return; // Will be retried in next iteration
      }

      // Max retries exceeded
      await this.planService.updateStep(this.config.userId, step.id, {
        status: 'failed',
        error: errorMessage,
      });
      await this.planService.logEvent(this.config.userId, planId, 'step_failed', step.id, {
        error: errorMessage,
      });
      this.emit('step:failed', plan, step, errorMessage);

      // Handle failure action
      if (step.onFailure === 'abort' || !step.onFailure) {
        throw error;
      } else if (step.onFailure === 'skip') {
        // Continue to next step
        this.log(`Step ${step.name} failed but continuing (onFailure: skip)`);
      } else {
        // Jump to specific step
        const failureSteps = await this.planService.getSteps(this.config.userId, planId);
        const targetStep = failureSteps.find((s) => s.id === step.onFailure);
        if (targetStep) {
          // Will be picked up in next iteration
        }
      }
    }
  }

  private async executeWithTimeout<T>(
    fn: () => Promise<T>,
    timeout: number,
    onTimeout?: () => void
  ): Promise<T> {
    let settled = false;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          onTimeout?.();
          reject(new Error(`Step timed out after ${timeout}ms`));
        }
      }, timeout);

      fn()
        .then((result) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(result);
          }
        })
        .catch((error) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(error);
          }
        });
    });
  }

  // ============================================================================
  // Default Handlers
  // ============================================================================

  private registerDefaultHandlers(): void {
    // Tool call handler - executes tools via shared tool executor
    this.registerHandler('tool_call', async (config, _context) => {
      if (!config.toolName) {
        return { success: false, error: 'No tool name specified' };
      }

      const toolName = config.toolName as string;
      const toolArgs = (config.toolArgs ?? {}) as Record<string, unknown>;

      if (!(await hasTool(toolName))) {
        return { success: false, error: `Tool '${toolName}' not found` };
      }

      this.log(`Executing tool: ${toolName}`);
      // Load user's execution permissions; 'prompt' → 'blocked' for plans (no UI for approval)
      const userPerms = await executionPermissionsRepo.get(this.config.userId);
      const planPerms = downgradePromptToBlocked(userPerms);
      const result = await executeTool(toolName, toolArgs, this.config.userId, planPerms, {
        source: 'plan',
        executionPermissions: planPerms,
      });

      if (result.success) {
        return {
          success: true,
          data: {
            type: 'tool_call',
            toolName,
            result: result.result,
          },
        };
      }

      return {
        success: false,
        error: result.error ?? `Tool '${toolName}' execution failed`,
      };
    });

    // LLM decision handler - calls the AI agent for decision-making
    this.registerHandler('llm_decision', async (config, context) => {
      if (!config.prompt) {
        return { success: false, error: 'No prompt specified' };
      }

      try {
        // Dynamic import to avoid circular dependencies
        const { getOrCreateChatAgent } = await import('../services/agent/service.js');
        const { resolveDefaultProviderAndModel } = await import('../services/app-settings.js');
        const resolved = await resolveDefaultProviderAndModel('default', 'default');
        const agent = await getOrCreateChatAgent(
          resolved.provider ?? 'openai',
          resolved.model ?? fallbackModel(resolved.provider ?? undefined),
          undefined,
          null,
          PLAN_DECISION_AGENT_KEY
        );

        // Build the prompt with choices if provided
        let fullPrompt = config.prompt as string;
        if (config.choices && Array.isArray(config.choices)) {
          fullPrompt += '\n\nAvailable choices:\n';
          for (const choice of config.choices as string[]) {
            fullPrompt += `- ${choice}\n`;
          }
          fullPrompt += '\nRespond with your decision and reasoning.';
        }

        // Add context from previous steps if available
        if (context.previousResults.size > 0) {
          fullPrompt += '\n\nPrevious step results:\n';
          for (const [stepId, result] of context.previousResults) {
            fullPrompt += `- Step ${stepId}: ${JSON.stringify(result)}\n`;
          }
        }

        const release = await acquireAgentLane(agent);
        let result: Awaited<ReturnType<typeof agent.chat>>;
        try {
          agent.reset();
          result = await agent.chat(fullPrompt);
        } finally {
          release();
        }

        if (result.ok) {
          return {
            success: true,
            data: {
              type: 'llm_decision',
              decision: result.value.content,
              toolCalls: result.value.toolCalls?.length ?? 0,
            },
          };
        }

        return {
          success: false,
          error: result.error?.message ?? 'LLM decision failed',
        };
      } catch (error) {
        return {
          success: false,
          error: getErrorMessage(error, 'LLM decision failed'),
        };
      }
    });

    // User input handler
    this.registerHandler('user_input', async (config, _context) => {
      // Pause for user input
      return {
        success: true,
        data: {
          type: 'user_input',
          question: config.question,
          inputType: config.inputType ?? 'text',
          options: config.options,
        },
        shouldPause: true,
      };
    });

    // Condition handler
    this.registerHandler('condition', async (config, context) => {
      if (!config.condition) {
        return { success: false, error: 'No condition specified' };
      }

      // Evaluate condition (simple implementation)
      let conditionResult = false;
      try {
        // Check if condition references a previous result
        if (config.condition.startsWith('result:')) {
          const stepId = config.condition.slice(7);
          const result = context.previousResults.get(stepId);
          conditionResult = Boolean(result);
        } else if (config.condition === 'true') {
          conditionResult = true;
        } else if (config.condition === 'false') {
          conditionResult = false;
        }
      } catch {
        conditionResult = false;
      }

      return {
        success: true,
        data: { condition: config.condition, result: conditionResult },
        nextStep: conditionResult ? config.trueStep : config.falseStep,
      };
    });

    // Parallel handler - executes multiple tool calls concurrently (respects maxConcurrent)
    this.registerHandler('parallel', async (config, _context) => {
      const rawSteps = (config.steps ?? []) as unknown[];
      const steps = rawSteps.map((s) => {
        if (typeof s === 'object' && s !== null) {
          const obj = s as Record<string, unknown>;
          return {
            toolName: obj.toolName as string,
            toolArgs: (obj.toolArgs ?? {}) as Record<string, unknown>,
          };
        }
        return { toolName: String(s), toolArgs: {} as Record<string, unknown> };
      });
      if (steps.length === 0) {
        return { success: true, data: { type: 'parallel', results: [] } };
      }

      const batchSize = this.config.maxConcurrent;
      this.log(`Executing ${steps.length} steps in parallel (batch size: ${batchSize})`);

      const allOutputs: Array<{
        step: string | undefined;
        success: boolean;
        error?: string;
        result?: unknown;
      }> = [];

      // Resolve the same execution-permission context the tool_call handler
      // uses, so parallel steps pass through the ToolPermissionService gate
      // (tool-group enable, CLI policy, custom-tool approval). Without it,
      // parallel steps silently bypass the permission checks tool_call enforces.
      const userPerms = await executionPermissionsRepo.get(this.config.userId);
      const planPerms = downgradePromptToBlocked(userPerms);

      // Process in batches to respect maxConcurrent
      for (let i = 0; i < steps.length; i += batchSize) {
        const batch = steps.slice(i, i + batchSize);
        const promises = batch.map(async (step) => {
          if (step.toolName && (await hasTool(step.toolName))) {
            return executeTool(step.toolName, step.toolArgs ?? {}, this.config.userId, planPerms, {
              source: 'plan',
              executionPermissions: planPerms,
            });
          }
          return { success: false, error: `Tool '${step.toolName}' not found` };
        });

        const results = await Promise.allSettled(promises);
        const batchOutputs = results.map((r, j) => ({
          step: batch[j]?.toolName,
          ...(r.status === 'fulfilled'
            ? r.value
            : { success: false, error: r.reason?.message ?? 'Failed' }),
        }));
        allOutputs.push(...batchOutputs);
      }

      const allSucceeded = allOutputs.every((o) => o.success);
      return {
        success: allSucceeded,
        data: { type: 'parallel', results: allOutputs },
        error: allSucceeded ? undefined : 'Some parallel steps failed',
      };
    });

    // Loop handler - executes a tool repeatedly until condition is met
    this.registerHandler('loop', async (config, context) => {
      const maxIterations = (config.maxIterations as number) ?? PLAN_MAX_LOOP_ITERATIONS;
      const toolName = config.toolName as string;
      const toolArgs = (config.toolArgs ?? {}) as Record<string, unknown>;

      if (!toolName || !(await hasTool(toolName))) {
        return { success: false, error: `Loop tool '${toolName}' not found` };
      }

      this.log(`Starting loop: ${toolName} (max ${maxIterations} iterations)`);
      const iterationResults: unknown[] = [];

      // Same plan execution-permission context as the tool_call handler so loop
      // iterations pass through the ToolPermissionService gate rather than
      // bypassing it.
      const userPerms = await executionPermissionsRepo.get(this.config.userId);
      const planPerms = downgradePromptToBlocked(userPerms);

      for (let i = 0; i < maxIterations; i++) {
        const result = await executeTool(
          toolName,
          { ...toolArgs, iteration: i },
          this.config.userId,
          planPerms,
          { source: 'plan', executionPermissions: planPerms }
        );
        iterationResults.push(result.result);

        if (!result.success) {
          return {
            success: false,
            data: { type: 'loop', iterations: i + 1, results: iterationResults },
            error: result.error ?? `Loop iteration ${i + 1} failed`,
          };
        }

        // Check abort signal
        if (context.abortSignal?.aborted) {
          return {
            success: true,
            data: { type: 'loop', iterations: i + 1, results: iterationResults, aborted: true },
          };
        }
      }

      return {
        success: true,
        data: { type: 'loop', iterations: maxIterations, results: iterationResults },
      };
    });

    // Sub-plan handler
    this.registerHandler('sub_plan', async (config, context) => {
      if (!config.subPlanId) {
        return { success: false, error: 'No sub-plan ID specified' };
      }
      const subPlanId = config.subPlanId;
      if (context.abortSignal?.aborted) {
        return { success: false, error: 'Sub-plan not started: parent step aborted' };
      }

      // The child run owns its own AbortController; cascade the parent step's
      // abort (plan cancel or step timeout) so the child does not keep running.
      const cascadeAbort = () => {
        this.abort(subPlanId).catch((error) => {
          log.warn(`Failed to abort sub-plan ${subPlanId}: ${getErrorMessage(error)}`);
        });
      };
      context.abortSignal?.addEventListener('abort', cascadeAbort, { once: true });

      // Execute sub-plan
      try {
        const result = await this.execute(subPlanId);
        return {
          success: result.status === 'completed',
          data: result,
          error: result.error,
        };
      } catch (error) {
        return {
          success: false,
          error: getErrorMessage(error, 'Sub-plan execution failed'),
        };
      } finally {
        context.abortSignal?.removeEventListener('abort', cascadeAbort);
      }
    });
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  private log(message: string): void {
    if (this.config.verbose) {
      log.info(`[PlanExecutor] ${message}`);
    }
  }
}

// ============================================================================
// Singleton
// ============================================================================

let executorInstance: PlanExecutor | null = null;

export function getPlanExecutor(config?: ExecutorConfig): PlanExecutor {
  if (!executorInstance || config) {
    executorInstance = new PlanExecutor(config);
  }
  return executorInstance;
}
