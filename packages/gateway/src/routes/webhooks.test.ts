/**
 * Webhook Routes Tests
 *
 * Comprehensive integration tests for all three webhook endpoints:
 *   POST /webhooks/telegram/:secret
 *   POST /webhooks/slack/events
 *   POST /webhooks/trigger/:triggerId
 */

import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import { Hono } from 'hono';
import { createHmac } from 'node:crypto';
import { errorHandler } from '../middleware/error-handler.js';
import { setChannelService } from '@ownpilot/core/channels';

// ---------------------------------------------------------------------------
// vi.hoisted() mocks — must be hoisted so vi.mock factories can reference them
// ---------------------------------------------------------------------------

const {
  mockGetWebhookHandler,
  mockGetSlackWebhookHandler,
  mockTriggersRepo,
  MockTriggersRepository,
  mockGetServiceRegistry,
  mockGetWorkflowService,
  mockLog,
} = vi.hoisted(() => {
  const mockLog = {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };

  const mockTriggersRepo = {
    getByIdGlobal: vi.fn(),
  };

  // Class mock must use function keyword so it works with `new`
  const MockTriggersRepository = vi.fn(function () {
    return mockTriggersRepo;
  });

  const mockGetWebhookHandler = vi.fn();
  const mockGetSlackWebhookHandler = vi.fn();

  const mockWorkflowService = { executeWorkflow: vi.fn(async () => {}) };
  const mockGetServiceRegistry = vi.fn(() => ({
    get: vi.fn(() => mockWorkflowService),
  }));
  const mockGetWorkflowService = vi.fn(() => mockWorkflowService);

  return {
    mockGetWebhookHandler,
    mockGetSlackWebhookHandler,
    mockTriggersRepo,
    MockTriggersRepository,
    mockGetServiceRegistry,
    mockGetWorkflowService,
    mockLog,
  };
});

// ---------------------------------------------------------------------------
// vi.mock() calls
// ---------------------------------------------------------------------------

vi.mock('../channels/plugins/telegram/webhook.js', () => ({
  getWebhookHandler: mockGetWebhookHandler,
}));

vi.mock('../channels/plugins/slack/slack-api.js', () => ({
  getSlackWebhookHandler: mockGetSlackWebhookHandler,
}));

vi.mock('../db/repositories/triggers.js', () => ({
  TriggersRepository: MockTriggersRepository,
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    getServiceRegistry: mockGetServiceRegistry,
    getWorkflowService: mockGetWorkflowService,
  };
});

vi.mock('../services/log.js', () => ({
  getLog: vi.fn(() => mockLog),
}));

// ---------------------------------------------------------------------------
// Import after mocks are registered
// ---------------------------------------------------------------------------

const { webhookRoutes } = await import('./webhooks.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SLACK_SIGNING_SECRET = 'slack-signing-secret';

function computeSlackSignature(body: string, timestamp: string, secret: string): string {
  const sigBaseString = `v0:${timestamp}:${body}`;
  return 'v0=' + createHmac('sha256', secret).update(sigBaseString).digest('hex');
}

/**
 * Compute the new replay-resistant webhook HMAC.
 * Production routes now sign `${timestamp}.${body}` (H-S9 fix).
 */
function computeWebhookSignature(timestamp: string, body: string, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** Unix-seconds timestamp inside the freshness window. */
function freshTimestamp(): string {
  return String(Math.floor(Date.now() / 1000));
}

/**
 * Build the headers the trigger/workflow webhook routes now require:
 *   X-Webhook-Timestamp: <unix-seconds>
 *   X-Webhook-Signature: hmac-sha256(secret, `${ts}.${body}`)
 */
function signedWebhookHeaders(body: string, secret: string): Record<string, string> {
  const ts = freshTimestamp();
  return {
    'Content-Type': 'application/json',
    'X-Webhook-Timestamp': ts,
    'X-Webhook-Signature': computeWebhookSignature(ts, body, secret),
  };
}

// ---------------------------------------------------------------------------
// App setup — NO userId middleware (webhooks live outside auth)
// ---------------------------------------------------------------------------

function createApp() {
  const app = new Hono();
  app.route('/webhooks', webhookRoutes);
  app.onError(errorHandler);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Webhook Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();
  });

  // ==========================================================================
  // POST /webhooks/telegram/:secret
  // ==========================================================================

  describe('POST /webhooks/telegram/:secret', () => {
    it('returns 503 when handler not configured (getWebhookHandler returns null)', async () => {
      mockGetWebhookHandler.mockReturnValue(null);

      const res = await app.request('/webhooks/telegram/any-secret', {
        method: 'POST',
        body: '{}',
      });

      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error.code).toBe('SERVICE_UNAVAILABLE');
    });

    it('returns 403 when secret does not match', async () => {
      mockGetWebhookHandler.mockReturnValue({
        secret: 'correct-secret',
        callback: vi.fn(async () => new Response('OK')),
      });

      const res = await app.request('/webhooks/telegram/wrong-secret', {
        method: 'POST',
        body: '{}',
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
    });

    it('returns 200 when secret matches and callback succeeds', async () => {
      const callback = vi.fn(async () => new Response('OK', { status: 200 }));
      mockGetWebhookHandler.mockReturnValue({
        secret: 'test-secret',
        callback,
      });

      const res = await app.request('/webhooks/telegram/test-secret', {
        method: 'POST',
        body: '{"update_id":1}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(200);
      expect(callback).toHaveBeenCalledTimes(1);
      // Callback must receive the raw Request object
      expect(callback.mock.calls[0]![0]).toBeInstanceOf(Request);
    });

    it('returns 500 when callback throws an error', async () => {
      mockGetWebhookHandler.mockReturnValue({
        secret: 'test-secret',
        callback: vi.fn(async () => {
          throw new Error('Grammy processing failed');
        }),
      });

      const res = await app.request('/webhooks/telegram/test-secret', {
        method: 'POST',
        body: '{}',
      });

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.code).toBe('INTERNAL_ERROR');
    });

    it('returns 403 when secrets have different lengths (timing-safe)', async () => {
      mockGetWebhookHandler.mockReturnValue({
        secret: 'short',
        callback: vi.fn(async () => new Response('OK')),
      });

      const res = await app.request('/webhooks/telegram/a-much-longer-secret-value', {
        method: 'POST',
        body: '{}',
      });

      expect(res.status).toBe(403);
    });
  });

  // ==========================================================================
  // POST /webhooks/slack/events
  // ==========================================================================

  describe('POST /webhooks/slack/events', () => {
    it('returns 503 for url_verification when handler not configured', async () => {
      mockGetSlackWebhookHandler.mockReturnValue(null);

      const body = { type: 'url_verification', challenge: 'abc123' };
      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(503);
    });

    it('returns 200 with challenge for url_verification when handler is configured', async () => {
      mockGetSlackWebhookHandler.mockReturnValue({ handle: vi.fn() });

      const body = { type: 'url_verification', challenge: 'abc123' };
      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.challenge).toBe('abc123');
    });

    it('returns 503 when handler not configured and event is not url_verification', async () => {
      mockGetSlackWebhookHandler.mockReturnValue(null);

      const body = { type: 'event_callback', event: { type: 'message' } };
      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error.code).toBe('SERVICE_UNAVAILABLE');
    });

    it('returns 503 when no handler configured', async () => {
      // No handler → returns 503 (fail-closed)
      mockGetSlackWebhookHandler.mockReturnValue(null);

      const body = { type: 'event_callback', event: { type: 'message' } };
      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error.code).toBe('SERVICE_UNAVAILABLE');
    });

    it('returns 403 when signature is invalid (after handler is configured)', async () => {
      const callback = vi.fn(async () => {});
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback,
      });

      const body = { type: 'event_callback', event: { type: 'message' } };
      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          // Fresh timestamp so we hit the signature check, not the freshness check.
          'x-slack-request-timestamp': freshTimestamp(),
          'x-slack-signature': 'v0=invalidsignature',
        },
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
      expect(callback).not.toHaveBeenCalled();
    });

    it('returns 200 OK when signature is valid', async () => {
      const callback = vi.fn(async () => {});
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback,
      });

      const body = { type: 'event_callback', event: { type: 'message' } };
      const rawBody = JSON.stringify(body);
      const timestamp = freshTimestamp();
      const signature = computeSlackSignature(rawBody, timestamp, SLACK_SIGNING_SECRET);

      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: rawBody,
        headers: {
          'Content-Type': 'application/json',
          'x-slack-request-timestamp': timestamp,
          'x-slack-signature': signature,
        },
      });

      expect(res.status).toBe(200);
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('returns 200 OK when message event (type=message, no subtype) triggers callback', async () => {
      const callback = vi.fn(async () => {});
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback,
      });

      const event = { type: 'message', user: 'U123', text: 'hello', ts: '1234', channel: 'C1' };
      const body = { type: 'event_callback', event };
      const rawBody = JSON.stringify(body);
      const timestamp = freshTimestamp();
      const sigHeaders = {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': computeSlackSignature(rawBody, timestamp, SLACK_SIGNING_SECRET),
      };

      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: rawBody,
        headers: sigHeaders,
      });

      expect(res.status).toBe(200);
      expect(callback).toHaveBeenCalledOnce();
      expect(callback).toHaveBeenCalledWith(event);
    });

    it('returns 200 OK when message event has subtype — callback NOT called', async () => {
      const callback = vi.fn(async () => {});
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback,
      });

      const body = {
        type: 'event_callback',
        event: { type: 'message', subtype: 'bot_message', text: 'bot said hi' },
      };
      const rawBody = JSON.stringify(body);
      const timestamp = freshTimestamp();
      const sigHeaders = {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': computeSlackSignature(rawBody, timestamp, SLACK_SIGNING_SECRET),
      };

      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: rawBody,
        headers: sigHeaders,
      });

      expect(res.status).toBe(200);
      // subtype present → skip callback
      expect(callback).not.toHaveBeenCalled();
    });

    it('returns 200 OK when non-message event type — callback NOT called', async () => {
      const callback = vi.fn(async () => {});
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback,
      });

      const body = { type: 'event_callback', event: { type: 'reaction_added' } };
      const rawBody = JSON.stringify(body);
      const timestamp = freshTimestamp();
      const sigHeaders = {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': computeSlackSignature(rawBody, timestamp, SLACK_SIGNING_SECRET),
      };

      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: rawBody,
        headers: sigHeaders,
      });

      expect(res.status).toBe(200);
      expect(callback).not.toHaveBeenCalled();
    });

    it('returns 200 OK when body has no event property — callback NOT called', async () => {
      const callback = vi.fn(async () => {});
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback,
      });

      const body = { type: 'event_callback' };
      const rawBody = JSON.stringify(body);
      const timestamp = freshTimestamp();
      const sigHeaders = {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': computeSlackSignature(rawBody, timestamp, SLACK_SIGNING_SECRET),
      };

      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: rawBody,
        headers: sigHeaders,
      });

      expect(res.status).toBe(200);
      expect(callback).not.toHaveBeenCalled();
    });

    it('returns 500 when callback throws an error', async () => {
      mockGetSlackWebhookHandler.mockReturnValue({
        signingSecret: SLACK_SIGNING_SECRET,
        callback: vi.fn(async () => {
          throw new Error('Slack processing error');
        }),
      });

      const body = { type: 'event_callback', event: { type: 'message' } };
      const rawBody = JSON.stringify(body);
      const timestamp = freshTimestamp();
      const sigHeaders = {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': computeSlackSignature(rawBody, timestamp, SLACK_SIGNING_SECRET),
      };

      const res = await app.request('/webhooks/slack/events', {
        method: 'POST',
        body: rawBody,
        headers: sigHeaders,
      });

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.code).toBe('INTERNAL_ERROR');
    });
  });

  // ==========================================================================
  // POST /webhooks/trigger/:triggerId
  // ==========================================================================

  describe('POST /webhooks/trigger/:triggerId', () => {
    function makeTrigger(overrides: Record<string, unknown> = {}) {
      return {
        id: 'trig-001',
        userId: 'user-abc',
        name: 'My Webhook Trigger',
        description: null,
        type: 'webhook',
        config: {},
        action: { type: 'chat', payload: {} },
        enabled: true,
        priority: 5,
        lastFired: null,
        nextFire: null,
        fireCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      };
    }

    it('returns 404 when trigger not found (getByIdGlobal returns null)', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(null);

      const res = await app.request('/webhooks/trigger/nonexistent', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe('NOT_FOUND');
    });

    it('returns 404 when trigger type is not webhook', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ type: 'schedule', enabled: true })
      );

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe('NOT_FOUND');
    });

    it('returns 404 when trigger is not enabled', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ type: 'webhook', enabled: false })
      );

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe('NOT_FOUND');
    });

    it('returns 503 when trigger found and no secret configured (fail-closed)', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ config: {}, action: { type: 'chat', payload: {} } })
      );

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{"data":"hello"}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error.code).toBe('SERVICE_UNAVAILABLE');
    });

    it('returns 403 when secret configured but X-Webhook-Signature header missing', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ config: { secret: 'webhook-secret' } })
      );

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{"data":"hello"}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
      expect(json.error.message).toContain('Missing X-Webhook-Signature');
    });

    it('returns 403 when X-Webhook-Timestamp header is missing (H-S9 replay protection)', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ config: { secret: 'webhook-secret' } })
      );

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{"data":"hello"}',
        headers: {
          'Content-Type': 'application/json',
          // Provide signature but no timestamp — must be rejected.
          'x-webhook-signature': 'doesnotmatter',
        },
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
      expect(json.error.message).toContain('Missing timestamp');
    });

    it('returns 403 when timestamp is outside the freshness window', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ config: { secret: 'webhook-secret' } })
      );
      const staleTs = String(Math.floor(Date.now() / 1000) - 3600); // 1h ago
      const signature = computeWebhookSignature(staleTs, '{"data":"hello"}', 'webhook-secret');

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{"data":"hello"}',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': staleTs,
          'x-webhook-signature': signature,
        },
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
      expect(json.error.message).toContain('freshness');
    });

    it('returns 403 when signature is invalid', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ config: { secret: 'webhook-secret' } })
      );

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{"data":"hello"}',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': freshTimestamp(),
          'x-webhook-signature': 'invalidsig',
        },
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
      expect(json.error.message).toContain('Invalid webhook signature');
    });

    it('returns 200 when HMAC-SHA256 signature is valid', async () => {
      const secret = 'webhook-secret';
      const rawBody = '{"data":"hello"}';

      mockTriggersRepo.getByIdGlobal.mockResolvedValue(makeTrigger({ config: { secret } }));

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: rawBody,
        headers: signedWebhookHeaders(rawBody, secret),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.triggerId).toBe('trig-001');
    });

    it('returns 200 and fires workflow when action type is workflow', async () => {
      // AUTH-003: trigger must have a secret configured
      const workflowId = 'wf-123';
      const trigger = makeTrigger({
        config: { secret: 'test-secret' },
        action: { type: 'workflow', payload: { workflowId } },
      });
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(trigger);

      const mockWorkflowService = { executeWorkflow: vi.fn(async () => {}) };
      mockGetServiceRegistry.mockReturnValue({
        get: vi.fn(() => mockWorkflowService),
      });
      mockGetWorkflowService.mockReturnValue(mockWorkflowService);

      const body = '{}';

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body,
        headers: signedWebhookHeaders(body, 'test-secret'),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);

      // Give the fire-and-forget promise a tick to execute
      await new Promise((r) => setTimeout(r, 0));
      expect(mockWorkflowService.executeWorkflow).toHaveBeenCalledWith(workflowId, 'user-abc');
    });

    it('returns 200 when trigger action type is not workflow (no executeWorkflow call)', async () => {
      // AUTH-003: trigger must have a secret configured
      const trigger = makeTrigger({
        config: { secret: 'test-secret' },
        action: { type: 'notification', payload: {} },
      });
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(trigger);

      const mockWorkflowService = { executeWorkflow: vi.fn(async () => {}) };
      mockGetServiceRegistry.mockReturnValue({
        get: vi.fn(() => mockWorkflowService),
      });
      mockGetWorkflowService.mockReturnValue(mockWorkflowService);

      const body = '{}';

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body,
        headers: signedWebhookHeaders(body, 'test-secret'),
      });

      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 0));
      expect(mockWorkflowService.executeWorkflow).not.toHaveBeenCalled();
    });

    it('returns 200 when workflow action has no workflowId (no workflow fire)', async () => {
      // AUTH-003: trigger must have a secret configured
      const trigger = makeTrigger({
        config: { secret: 'test-secret' },
        action: { type: 'workflow', payload: {} }, // missing workflowId
      });
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(trigger);

      const mockWorkflowService = { executeWorkflow: vi.fn(async () => {}) };
      mockGetServiceRegistry.mockReturnValue({
        get: vi.fn(() => mockWorkflowService),
      });
      mockGetWorkflowService.mockReturnValue(mockWorkflowService);

      const body = '{}';

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body,
        headers: signedWebhookHeaders(body, 'test-secret'),
      });

      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 0));
      expect(mockWorkflowService.executeWorkflow).not.toHaveBeenCalled();
    });

    it('returns 200 even when getServiceRegistry throws (workflow fire-and-forget errors silently)', async () => {
      // AUTH-003: trigger must have a secret configured
      const trigger = makeTrigger({
        config: { secret: 'test-secret' },
        action: { type: 'workflow', payload: { workflowId: 'wf-fail' } },
      });
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(trigger);
      mockGetServiceRegistry.mockImplementation(() => {
        throw new Error('Registry unavailable');
      });
      mockGetWorkflowService.mockImplementation(() => {
        throw new Error('Workflow service unavailable');
      });

      const body = '{}';

      const res = await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body,
        headers: signedWebhookHeaders(body, 'test-secret'),
      });

      // Route still returns 200 because service error is caught internally
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
    });

    it('includes triggerId in response data', async () => {
      // AUTH-003: trigger must have a secret configured
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(
        makeTrigger({ id: 'trig-xyz', config: { secret: 'test-secret' } })
      );

      const body = '{}';

      const res = await app.request('/webhooks/trigger/trig-xyz', {
        method: 'POST',
        body,
        headers: signedWebhookHeaders(body, 'test-secret'),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.triggerId).toBe('trig-xyz');
      expect(json.data.message).toBe('Webhook received');
    });

    it('TriggersRepository instantiated without userId (global lookup)', async () => {
      mockTriggersRepo.getByIdGlobal.mockResolvedValue(null);

      await app.request('/webhooks/trigger/trig-001', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      });

      expect(MockTriggersRepository).toHaveBeenCalledTimes(1);
      expect(mockTriggersRepo.getByIdGlobal).toHaveBeenCalledWith('trig-001');
    });
  });
});

// ============================================================================
// Inbound email + SMS (round 43: F430 sender auth, F432 SMS mount)
// ============================================================================

describe('Webhook Routes — inbound email and SMS', () => {
  const OWNER = 'owner@example.com';
  const EMAIL_SECRET = 'email-secret';
  const TWILIO_TOKEN = 'twilio-token';
  const delivered: string[] = [];
  let smsStatus = 'connected';

  beforeAll(() => {
    setChannelService({
      processIncomingMessage: async (m: { sender: { platformUserId: string } }) => {
        delivered.push(m.sender.platformUserId);
      },
      getChannel: (id: string) =>
        id === 'channel.sms'
          ? {
              getStatus: () => smsStatus,
              getAuthInfo: () => ({ accountSid: 'AC1', authToken: TWILIO_TOKEN }),
            }
          : undefined,
    } as never);
  });

  beforeEach(() => {
    delivered.length = 0;
    smsStatus = 'connected';
    vi.stubEnv('EMAIL_WEBHOOK_SECRET', EMAIL_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function postEmail(fields: Record<string, string>) {
    const form = new FormData();
    for (const [k, v] of Object.entries({
      to: 'in@example.net',
      subject: 's',
      text: 't',
      ...fields,
    }))
      form.append(k, v);
    const res = await createApp().request(`/webhooks/email/inbound?secret=${EMAIL_SECRET}`, {
      method: 'POST',
      body: form,
    });
    return res.status;
  }

  it('answers 400 to mail that is said to be JSON but is not', async () => {
    const res = await createApp().request(`/webhooks/email/inbound?secret=${EMAIL_SECRET}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    });
    expect(res.status).toBe(400);
  });

  // processInboundEmail reaches the channel service before its first await,
  // so delivery is settled by the time the route has responded.
  it('drops mail whose From is forged to the owner (SPF fail, DKIM only for another domain)', async () => {
    const status = await postEmail({
      from: `Owner <${OWNER}>`,
      dkim: '{@evil.test : pass}',
      SPF: 'fail',
      envelope: JSON.stringify({ to: ['in@example.net'], from: 'x@evil.test' }),
    });
    expect(status).toBe(200);
    expect(delivered).toEqual([]);
  });

  it('drops mail when the provider reported no authentication verdicts', async () => {
    await postEmail({ from: OWNER });
    expect(delivered).toEqual([]);
  });

  it('delivers mail with a DKIM pass aligned to the From domain', async () => {
    await postEmail({ from: `Owner <${OWNER}>`, dkim: '{@example.com : pass}' });
    expect(delivered).toEqual([OWNER]);
  });

  it('never takes an angle-addr inside the display name as the sender', async () => {
    await postEmail({ from: `"<${OWNER}>" <attacker@evil.test>`, dkim: '{@evil.test : pass}' });
    expect(delivered).toEqual(['attacker@evil.test']);
  });

  it('EMAIL_WEBHOOK_TRUST_UNAUTHENTICATED_SENDER=true restores legacy delivery', async () => {
    vi.stubEnv('EMAIL_WEBHOOK_TRUST_UNAUTHENTICATED_SENDER', 'true');
    await postEmail({ from: OWNER });
    expect(delivered).toEqual([OWNER]);
  });

  function twilioSignature(url: string, params: Record<string, string>): string {
    let data = url;
    for (const key of Object.keys(params).sort()) data += key + params[key];
    return createHmac('sha1', TWILIO_TOKEN).update(data).digest('base64');
  }

  const smsParams = { From: '+15551234567', To: '+15550000000', Body: 'hi', MessageSid: 'SM1' };

  async function postSms(signature: string) {
    return createApp().request('/webhooks/sms', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': signature,
      },
      body: new URLSearchParams(smsParams).toString(),
    });
  }

  it('POST /webhooks/sms delivers a correctly signed Twilio request', async () => {
    const res = await postSms(twilioSignature('http://localhost/webhooks/sms', smsParams));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<Response/>');
    expect(delivered).toEqual(['+15551234567']);
  });

  it('POST /webhooks/sms rejects a signature that does not cover the public path', async () => {
    const res = await postSms(twilioSignature('http://localhost/', smsParams));
    expect(res.status).toBe(403);
    expect(delivered).toEqual([]);
  });
});
