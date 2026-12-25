/**
 * Artifact Routes
 *
 * REST API for managing AI-generated artifacts (HTML, SVG, Markdown, charts, forms)
 * with data bindings and dashboard pinning.
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono, type Context } from 'hono';
import type { ArtifactType, DataBinding, DashboardSize } from '@ownpilot/core/services';
import { getArtifactService } from '../services/artifact/service.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getErrorMessage,
  getPaginationParams,
  notFoundError,
  validateQueryEnum,
} from './helpers.js';
import {
  validateBody,
  createArtifactSchema,
  updateArtifactSchema,
} from '../middleware/validation.js';

export const artifactsRoutes = new Hono();

const VALID_TYPES = ['html', 'svg', 'markdown', 'form', 'chart', 'react'] as const;

// A malformed body is a client error; the handlers' catch-all used to turn the
// SyntaxError from c.req.json() into a 500.
const INVALID_JSON = Symbol('invalid-json');

function readJsonBody(c: Context): Promise<unknown> {
  return c.req.json<unknown>().catch(() => INVALID_JSON);
}

function invalidJsonError(c: Context) {
  return apiError(
    c,
    { code: ERROR_CODES.BAD_REQUEST, message: 'Invalid JSON in request body' },
    400
  );
}

// =============================================================================
// GET / - List artifacts with filters
// =============================================================================

artifactsRoutes.get('/', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const { limit, offset } = getPaginationParams(c);
    const type = validateQueryEnum(c.req.query('type'), VALID_TYPES) as ArtifactType | undefined;
    const pinned = c.req.query('pinned');
    const conversationId = c.req.query('conversationId');
    const search = c.req.query('search');

    const service = getArtifactService();
    const result = await service.listArtifacts(userId, {
      type,
      pinned: pinned === 'true' ? true : pinned === 'false' ? false : undefined,
      conversationId: conversationId || undefined,
      search: search || undefined,
      limit,
      offset,
    });

    return apiResponse(c, result);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// GET /:id - Get artifact by ID
// =============================================================================

artifactsRoutes.get('/:id', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const service = getArtifactService();

    const artifact = await service.getArtifact(userId, id);
    if (!artifact) {
      return notFoundError(c, 'Artifact', id);
    }

    return apiResponse(c, artifact);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// POST / - Create artifact
// =============================================================================

artifactsRoutes.post('/', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const raw = await readJsonBody(c);
    if (raw === INVALID_JSON) return invalidJsonError(c);
    const body = validateBody(createArtifactSchema, raw);

    const service = getArtifactService();
    const artifact = await service.createArtifact(userId, {
      conversationId: body.conversationId,
      type: body.type,
      title: body.title,
      content: body.content,
      dataBindings: body.dataBindings as DataBinding[] | undefined,
      pinToDashboard: body.pinToDashboard,
      dashboardSize: body.dashboardSize as DashboardSize | undefined,
      tags: body.tags,
    });

    return apiResponse(c, artifact, 201);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// PATCH /:id - Update artifact
// =============================================================================

artifactsRoutes.patch('/:id', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const raw = await readJsonBody(c);
    if (raw === INVALID_JSON) return invalidJsonError(c);
    const body = validateBody(updateArtifactSchema, raw);
    const service = getArtifactService();

    const updated = await service.updateArtifact(userId, id, {
      title: body.title,
      content: body.content,
      dataBindings: body.dataBindings as DataBinding[] | undefined,
      pinned: body.pinned,
      dashboardPosition: body.dashboardPosition,
      dashboardSize: body.dashboardSize as DashboardSize | undefined,
      tags: body.tags,
    });

    if (!updated) {
      return notFoundError(c, 'Artifact', id);
    }

    return apiResponse(c, updated);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// DELETE /:id - Delete artifact
// =============================================================================

artifactsRoutes.delete('/:id', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const service = getArtifactService();

    const deleted = await service.deleteArtifact(userId, id);
    if (!deleted) {
      return notFoundError(c, 'Artifact', id);
    }

    return apiResponse(c, { message: 'Artifact deleted' });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// POST /:id/pin - Toggle pin
// =============================================================================

artifactsRoutes.post('/:id/pin', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const service = getArtifactService();

    const artifact = await service.togglePin(userId, id);
    if (!artifact) {
      return notFoundError(c, 'Artifact', id);
    }

    return apiResponse(c, artifact);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// POST /:id/refresh - Refresh data bindings
// =============================================================================

artifactsRoutes.post('/:id/refresh', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const service = getArtifactService();

    const artifact = await service.refreshBindings(userId, id);
    if (!artifact) {
      return notFoundError(c, 'Artifact', id);
    }

    return apiResponse(c, artifact);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// GET /:id/versions - Version history
// =============================================================================

artifactsRoutes.get('/:id/versions', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const service = getArtifactService();

    const versions = await service.getVersions(userId, id);
    return apiResponse(c, versions);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});
