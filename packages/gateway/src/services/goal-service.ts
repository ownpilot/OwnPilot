/**
 * Goal Service
 *
 * Central business logic for goals and goal steps.
 * Both HTTP routes and tool executors delegate here,
 * eliminating duplicated validation and logic.
 */

import { getEventSystem } from '@ownpilot/core/events';
import type { IGoalService } from '@ownpilot/core/services';
import type { GoalsRepository } from '../db/repositories/goals.js';
import {
  createGoalsRepository,
  type Goal,
  type GoalStep,
  type GoalQuery,
  type CreateGoalInput,
  type UpdateGoalInput,
  type CreateStepInput,
  type UpdateStepInput,
  type GoalStatus,
} from '../db/repositories/goals.js';

// ============================================================================
// Types
// ============================================================================

interface GoalWithSteps extends Goal {
  steps: GoalStep[];
}

interface GoalStats {
  total: number;
  byStatus: Record<GoalStatus, number>;
  completedThisWeek: number;
  averageProgress: number;
  overdueCount: number;
}

interface DecomposeStepInput {
  title: string;
  description?: string;
}

// ============================================================================
// GoalService
// ============================================================================

export class GoalService implements IGoalService {
  private getRepo(userId: string): GoalsRepository {
    return createGoalsRepository(userId);
  }

  // --------------------------------------------------------------------------
  // Goal CRUD
  // --------------------------------------------------------------------------

  async createGoal(userId: string, input: CreateGoalInput): Promise<Goal> {
    if (!input.title?.trim()) {
      throw new GoalServiceError('Title is required', 'VALIDATION_ERROR');
    }
    assertValidDueDate(input.dueDate);
    const repo = this.getRepo(userId);
    // The FK only proves the parent exists for SOME user: require one of the
    // caller's own goals (a missing id also failed in the DB as a 500).
    if (input.parentId !== undefined && !(await repo.get(input.parentId))) {
      throw new GoalServiceError(`Parent goal not found: ${input.parentId}`, 'VALIDATION_ERROR');
    }
    const goal = await repo.create(input);
    getEventSystem().emit('resource.created', 'goal-service', {
      resourceType: 'goal',
      id: goal.id,
    });
    return goal;
  }

  async getGoal(userId: string, goalId: string): Promise<Goal | null> {
    const repo = this.getRepo(userId);
    return repo.get(goalId);
  }

  async getGoalWithSteps(userId: string, goalId: string): Promise<GoalWithSteps | null> {
    const repo = this.getRepo(userId);
    const goal = await repo.get(goalId);
    if (!goal) return null;

    const steps = await repo.getSteps(goalId);
    return { ...goal, steps };
  }

  async listGoals(userId: string, query: GoalQuery = {}): Promise<Goal[]> {
    const repo = this.getRepo(userId);
    return repo.list(query);
  }

  async updateGoal(userId: string, goalId: string, input: UpdateGoalInput): Promise<Goal | null> {
    assertValidDueDate(input.dueDate);
    const repo = this.getRepo(userId);
    const updated = await repo.update(goalId, input);
    if (updated) {
      getEventSystem().emit('resource.updated', 'goal-service', {
        resourceType: 'goal',
        id: goalId,
        changes: input,
      });
    }
    return updated;
  }

  async deleteGoal(userId: string, goalId: string): Promise<boolean> {
    const repo = this.getRepo(userId);
    const deleted = await repo.delete(goalId);
    if (deleted) {
      getEventSystem().emit('resource.deleted', 'goal-service', {
        resourceType: 'goal',
        id: goalId,
      });
    }
    return deleted;
  }

  // --------------------------------------------------------------------------
  // Stats & Queries
  // --------------------------------------------------------------------------

  async getStats(userId: string): Promise<GoalStats> {
    const repo = this.getRepo(userId);
    return repo.getStats();
  }

  async getNextActions(
    userId: string,
    limit = 5
  ): Promise<Array<GoalStep & { goalTitle: string }>> {
    const repo = this.getRepo(userId);
    return repo.getNextActions(limit);
  }

  async getUpcoming(userId: string, days = 7): Promise<Goal[]> {
    const repo = this.getRepo(userId);
    return repo.getUpcoming(days);
  }

  async getActive(userId: string, limit?: number): Promise<Goal[]> {
    const repo = this.getRepo(userId);
    return repo.getActive(limit);
  }

  // --------------------------------------------------------------------------
  // Step Operations
  // --------------------------------------------------------------------------

  async addStep(userId: string, goalId: string, input: CreateStepInput): Promise<GoalStep> {
    if (!input.title?.trim()) {
      throw new GoalServiceError('Step title is required', 'VALIDATION_ERROR');
    }
    const repo = this.getRepo(userId);
    const goal = await repo.get(goalId);
    if (!goal) {
      throw new GoalServiceError(`Goal not found: ${goalId}`, 'NOT_FOUND');
    }

    const step = await repo.addStep(goalId, input);
    if (!step) {
      throw new GoalServiceError('Failed to create step', 'INTERNAL_ERROR');
    }

    return step;
  }

  /**
   * Add multiple steps to a goal at once (decompose).
   * Returns all created steps and recalculates progress.
   */
  async decomposeGoal(
    userId: string,
    goalId: string,
    steps: DecomposeStepInput[]
  ): Promise<GoalStep[]> {
    if (!steps.length) {
      throw new GoalServiceError('At least one step is required', 'VALIDATION_ERROR');
    }

    const repo = this.getRepo(userId);
    const goal = await repo.get(goalId);
    if (!goal) {
      throw new GoalServiceError(`Goal not found: ${goalId}`, 'NOT_FOUND');
    }

    return repo.transaction(async () => {
      const createdSteps: GoalStep[] = [];
      for (const stepInput of steps) {
        const step = await repo.addStep(goalId, {
          title: stepInput.title,
          description: stepInput.description,
        });
        if (!step) {
          throw new GoalServiceError('Failed to create step during decompose', 'INTERNAL_ERROR');
        }
        createdSteps.push(step);
      }

      // Recalculate progress
      await repo.recalculateProgress(goalId);

      return createdSteps;
    });
  }

  async getSteps(userId: string, goalId: string): Promise<GoalStep[]> {
    const repo = this.getRepo(userId);
    return repo.getSteps(goalId);
  }

  async updateStep(
    userId: string,
    stepId: string,
    input: UpdateStepInput
  ): Promise<GoalStep | null> {
    const repo = this.getRepo(userId);
    const step = await repo.getStep(stepId);
    if (!step) return null;

    const updated = await repo.updateStep(stepId, input);

    // Recalculate progress if status changed
    if (input.status && updated) {
      await repo.recalculateProgress(step.goalId);
    }

    return updated;
  }

  async completeStep(userId: string, stepId: string, result?: string): Promise<GoalStep | null> {
    const repo = this.getRepo(userId);
    const step = await repo.getStep(stepId);
    if (!step) return null;

    const updated = await repo.updateStep(stepId, {
      status: 'completed',
      result: result ?? undefined,
    });

    if (updated) {
      await repo.recalculateProgress(step.goalId);
    }

    return updated;
  }

  async deleteStep(userId: string, stepId: string): Promise<boolean> {
    const repo = this.getRepo(userId);
    const step = await repo.getStep(stepId);
    if (!step) return false;

    const deleted = await repo.deleteStep(stepId);

    if (deleted) {
      await repo.recalculateProgress(step.goalId);
    }

    return deleted;
  }
}

// ============================================================================
// Error Type
// ============================================================================

type GoalServiceErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'INTERNAL_ERROR';

export class GoalServiceError extends Error {
  constructor(
    message: string,
    public readonly code: GoalServiceErrorCode
  ) {
    super(message);
    this.name = 'GoalServiceError';
  }
}

/**
 * Reject due dates the TIMESTAMP column cannot store, so they surface as a
 * VALIDATION_ERROR instead of a database error. ISO-shaped values must also
 * name a real calendar day (Date.parse rolls 2026-02-30 over to March 2).
 */
function assertValidDueDate(dueDate: string | undefined): void {
  if (dueDate === undefined) return;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(dueDate);
  let valid = !Number.isNaN(Date.parse(dueDate));
  if (valid && iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    const day = new Date(Date.UTC(y, m - 1, d));
    valid = day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
  }
  if (!valid) {
    throw new GoalServiceError(`Invalid due date: ${dueDate}`, 'VALIDATION_ERROR');
  }
}

// ============================================================================
// Singleton (internal — use ServiceRegistry instead)
// ============================================================================

let instance: GoalService | null = null;

export function getGoalService(): GoalService {
  if (!instance) {
    instance = new GoalService();
  }
  return instance;
}

export function resetGoalService(): void {
  instance = null;
}
