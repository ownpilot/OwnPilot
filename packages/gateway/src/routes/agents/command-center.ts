/** What runs on its own, of every kind, for the page with the agents. */

import { Hono } from 'hono';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { getAgentRuntimeOverview } from '../../services/agent/runtime-overview.js';
import { apiResponse } from '../helpers.js';

export const agentCommandCenterRoutes = new Hono();

agentCommandCenterRoutes.get('/overview', async (c) =>
  apiResponse(c, await getAgentRuntimeOverview(LOCAL_OWNER_ID))
);
