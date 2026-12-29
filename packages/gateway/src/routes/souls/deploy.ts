/** POST /deploy: a chat profile, its identity, and the claw for its schedule, all or nothing. */

import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { getAdapter } from '../../db/adapters/index.js';
import { agentsRepo } from '../../db/repositories/agents/index.js';
import { settingsRepo } from '../../db/repositories/settings/index.js';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { deploySoulSchema, readBody } from '../../middleware/validation.js';
import { createScheduledClaw } from '../../services/claw/scheduled.js';
import { scheduleProblem } from '../../triggers/schedule.js';
import { apiError, apiResponse, ERROR_CODES, getErrorMessage } from '../helpers.js';

const MAX_NAME_ATTEMPTS = 5;

export const soulDeployRoutes = new Hono();

soulDeployRoutes.post('/deploy', async (c) => {
  const body = await readBody(c, deploySoulSchema);
  const { schedule, purpose } = body;
  const problem =
    schedule &&
    (scheduleProblem({ cron: schedule.cron }) ??
      (purpose.mission ? undefined : 'A schedule needs a mission'));
  if (problem) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: problem }, 400);
  }

  const agentId = randomUUID();
  const provider =
    body.provider || (await settingsRepo.get<string>('default_ai_provider')) || 'default';
  const model = body.model || (await settingsRepo.get<string>('default_ai_model')) || 'default';
  const db = await getAdapter();

  const deploy = (name: string) =>
    db.transaction(async () => {
      await agentsRepo.create({ id: agentId, name, systemPrompt: '', provider, model });
      const soul = await getSoulsRepository().create({
        agentId,
        identity: { ...body.identity, name },
        purpose,
        autonomy: body.autonomy,
        evolution: {
          version: 1,
          coreTraits: body.coreTraits,
          mutableTraits: [],
          learnings: [],
          feedbackLog: [],
        },
        provider: { providerId: provider, modelId: model },
        skillAccess: body.skillAccess,
      });
      if (!schedule) return { soul, clawId: null };
      const claw = await createScheduledClaw(LOCAL_OWNER_ID, {
        ...schedule,
        soul,
        name,
        mission: purpose.mission,
        // The identity has the list of tools that it may use.
        tools: [],
        enabled: true,
      });
      return { soul, clawId: claw.id };
    });

  let name = body.identity.name;
  for (let attempt = 1; ; attempt++) {
    try {
      const { soul, clawId } = await deploy(name);
      return apiResponse(c, { agentId, soul, provider, model, clawId }, 201);
    } catch (error) {
      const message = getErrorMessage(error);
      if (attempt < MAX_NAME_ATTEMPTS && /duplicate.*name/is.test(message)) {
        name = `${body.identity.name} (${randomBytes(3).toString('hex')})`;
        continue;
      }
      return apiError(
        c,
        { code: ERROR_CODES.INTERNAL_ERROR, message: `Failed to deploy agent: ${message}` },
        500
      );
    }
  }
});
