/**
 * Webhook Routes
 *
 * External webhook endpoints for channel integrations and workflow triggers.
 * Mounted OUTSIDE the /api/v1 auth middleware since external
 * services (e.g. Telegram) cannot send API keys.
 */

import { Hono } from 'hono';
import { createHmac } from 'node:crypto';
import { getWorkflowService } from '@ownpilot/core/services';
import { getLog } from '../services/log.js';
import { safeKeyCompare, apiError, apiResponse, ERROR_CODES, getErrorMessage } from './helpers.js';
import { TriggersRepository, type WebhookConfig } from '../db/repositories/triggers.js';
import { WorkflowsRepository, type TriggerNodeData } from '../db/repositories/workflows/index.js';

const log = getLog('Webhooks');

/**
 * Maximum age of a webhook request based on its signed timestamp. Beyond this
 * window the request is treated as a replay and rejected. 5 minutes matches
 * Slack's recommendation and is wide enough to tolerate clock skew between
 * the caller and the gateway. Override per-deployment with
 * `WEBHOOK_TIMESTAMP_TOLERANCE_SEC`.
 */
function webhookTimestampToleranceMs(): number {
  const env = Number.parseInt(process.env.WEBHOOK_TIMESTAMP_TOLERANCE_SEC ?? '', 10);
  const seconds = Number.isFinite(env) && env > 0 ? env : 300;
  return seconds * 1000;
}

/**
 * Verify a Unix-seconds timestamp is within the freshness window. Returns
 * null on success, or a short reason string for the 403 response.
 */
function verifyTimestampFreshness(timestamp: string | undefined): string | null {
  if (!timestamp) return 'Missing timestamp header';
  const tsSec = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(tsSec)) return 'Invalid timestamp';
  const skewMs = Math.abs(Date.now() - tsSec * 1000);
  if (skewMs > webhookTimestampToleranceMs()) return 'Timestamp outside freshness window';
  return null;
}

export const webhookRoutes = new Hono();

interface SlackEventBody extends Record<string, unknown> {
  type?: string;
  subtype?: string;
}

interface SlackWebhookBody {
  type?: string;
  challenge?: string;
  event?: SlackEventBody;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSlackWebhookBody(rawBody: string): SlackWebhookBody | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  let event: SlackEventBody | undefined;
  if (isRecord(parsed.event)) {
    event = Object.fromEntries(Object.entries(parsed.event));
    if (event.type !== undefined && typeof event.type !== 'string') delete event.type;
    if (event.subtype !== undefined && typeof event.subtype !== 'string') delete event.subtype;
  }

  return {
    type: typeof parsed.type === 'string' ? parsed.type : undefined,
    challenge: typeof parsed.challenge === 'string' ? parsed.challenge : undefined,
    event,
  };
}

/**
 * POST /webhooks/telegram/:secret
 *
 * Receives Telegram updates via webhook.
 * The :secret path segment provides authentication (timing-safe compare).
 */
webhookRoutes.post('/telegram/:secret', async (c) => {
  const secret = c.req.param('secret');

  // Dynamic import to avoid circular dependencies
  const { getWebhookHandler } = await import('../channels/plugins/telegram/webhook.js');
  const handler = getWebhookHandler();

  if (!handler) {
    return apiError(
      c,
      { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Webhook not configured' },
      503
    );
  }

  // Timing-safe secret validation
  if (!safeKeyCompare(secret, handler.secret)) {
    return apiError(c, { code: ERROR_CODES.ACCESS_DENIED, message: 'Invalid webhook secret' }, 403);
  }

  try {
    return await handler.callback(c.req.raw);
  } catch (error) {
    log.error('Telegram webhook callback error:', error);
    return apiError(
      c,
      { code: ERROR_CODES.INTERNAL_ERROR, message: 'Webhook processing failed' },
      500
    );
  }
});

// WhatsApp webhook routes removed — Baileys uses direct WebSocket connection, no webhooks needed.

/**
 * POST /webhooks/sms
 *
 * Receives inbound SMS messages from Twilio.
 * Validates X-Twilio-Signature and routes through the channel service pipeline.
 */
webhookRoutes.post('/sms', async (c) => {
  const { handleSmsWebhook } = await import('../channels/plugins/sms/webhook.js');
  // Handle in-place: re-dispatching c.req.raw into a sub-app whose only route
  // is POST '/' 404'd every request (the raw URL keeps the /webhooks/sms path).
  return handleSmsWebhook(c);
});

/**
 * POST /webhooks/email/inbound
 *
 * Receives inbound emails via webhook (SendGrid Inbound Parse, Mailgun, or generic JSON).
 * Requires EMAIL_WEBHOOK_SECRET env var. Pass as ?secret=<value> query param or
 * X-Webhook-Secret header. Mail is only delivered when the provider reports an
 * aligned DKIM/SPF pass or a DMARC pass for the From address (see
 * channels/plugins/email/webhook.ts; opt-out EMAIL_WEBHOOK_TRUST_UNAUTHENTICATED_SENDER=true).
 */
webhookRoutes.post('/email/inbound', async (c) => {
  try {
    // Validate shared secret — fail-closed if secret is configured but not provided (AUTH-001)
    const expectedSecret = process.env.EMAIL_WEBHOOK_SECRET;
    if (expectedSecret) {
      const providedSecret = c.req.query('secret') ?? c.req.header('X-Webhook-Secret') ?? '';
      if (!safeKeyCompare(providedSecret, expectedSecret)) {
        return apiError(
          c,
          { code: ERROR_CODES.UNAUTHORIZED, message: 'Invalid webhook secret' },
          401
        );
      }
    } else {
      // No secret configured — reject the request to prevent unauthenticated access (AUTH-001)
      return apiError(
        c,
        { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Email webhook secret not configured' },
        503
      );
    }

    let from = '';
    let to = '';
    let subject = '';
    let text = '';
    let messageId = '';
    let inReplyTo = '';
    let fields: Record<string, unknown> = {};

    const contentType = c.req.header('Content-Type') ?? '';

    if (contentType.includes('application/json')) {
      const body = await c.req.json<Record<string, unknown> | null>().catch(() => null);
      if (!body) {
        return apiError(
          c,
          { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' },
          400
        );
      }
      fields = body;
      from = String(body.from ?? '');
      to = String(body.to ?? '');
      subject = String(body.subject ?? '');
      text = String(body.text ?? body.body ?? '');
      messageId = String(body.messageId ?? body.message_id ?? '');
      inReplyTo = String(body.inReplyTo ?? body.in_reply_to ?? '');
    } else {
      const formData = await c.req.parseBody();
      fields = formData;
      from = String(formData.from ?? formData.sender ?? '');
      to = String(formData.to ?? formData.recipient ?? '');
      subject = String(formData.subject ?? '');
      text = String(formData.text ?? formData['stripped-text'] ?? '');
      messageId = String(formData['Message-Id'] ?? formData.message_id ?? '');
      inReplyTo = String(formData['In-Reply-To'] ?? '');
    }

    if (!from || !text.trim()) {
      return apiResponse(c, { status: 'ignored', message: 'Missing sender or empty body' });
    }

    const { processInboundEmail, extractInboundEmailAuth } =
      await import('../channels/plugins/email/webhook.js');
    // Provider SPF/DKIM/DMARC verdicts — required before From is trusted (F430).
    const auth = extractInboundEmailAuth(fields);
    processInboundEmail({ from, to, subject, text, messageId, inReplyTo, auth }).catch((error) => {
      log.error('Failed to process inbound email', { error: getErrorMessage(error), from });
    });

    return apiResponse(c, { status: 'ok' });
  } catch (error) {
    log.error('Email webhook error', { error: getErrorMessage(error) });
    return apiError(
      c,
      { code: ERROR_CODES.INTERNAL_ERROR, message: 'Email webhook processing failed' },
      500
    );
  }
});

/**
 * POST /webhooks/slack/events
 *
 * Receives Slack Events API messages.
 * Handles URL verification challenge and message events.
 * Validates request signature via X-Slack-Signature header.
 */
webhookRoutes.post('/slack/events', async (c) => {
  const { getSlackWebhookHandler } = await import('../channels/plugins/slack/slack-api.js');
  const handler = getSlackWebhookHandler();

  try {
    // H-S3 fix: HMAC must be computed over the RAW request bytes Slack signed,
    // not a re-stringified JSON value. `JSON.parse` then `JSON.stringify` is
    // not bijective (key order, whitespace, numeric formatting), so the prior
    // implementation could accept forged requests whose normalized form
    // happened to round-trip to the same string. Read the raw text first,
    // verify, THEN parse.
    const rawBody = await c.req.text();
    const body = parseSlackWebhookBody(rawBody);
    if (!body) {
      return apiError(c, { code: ERROR_CODES.ACCESS_DENIED, message: 'Invalid JSON body' }, 400);
    }

    // URL verification challenge (Slack sends this when configuring the events URL).
    // Only respond if a Slack handler is configured — prevents unauthorized URL registration.
    if (body.type === 'url_verification') {
      if (!handler) {
        return apiError(
          c,
          { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Slack not configured' },
          503
        );
      }
      return c.json({ challenge: body.challenge });
    }

    if (!handler) {
      return apiError(
        c,
        { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Slack webhook not configured' },
        503
      );
    }

    // Signature validation is mandatory whenever a handler is registered (AUTH-002).
    // SlackChannelAPI.connect() refuses to register without a signing_secret, so an
    // empty value here is a defensive 503 rather than a silent bypass.
    if (!handler.signingSecret) {
      return apiError(
        c,
        { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Slack signing secret not configured' },
        503
      );
    }
    const timestamp = c.req.header('x-slack-request-timestamp');
    const signature = c.req.header('x-slack-signature');
    if (!timestamp || !signature) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: 'Missing Slack signature headers' },
        403
      );
    }

    // H-S3 fix: freshness check. Slack recommends rejecting requests whose
    // timestamp differs from the current time by more than 5 minutes; without
    // this, a captured signed request can be replayed indefinitely.
    const freshnessError = verifyTimestampFreshness(timestamp);
    if (freshnessError) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: `Slack timestamp rejected: ${freshnessError}` },
        403
      );
    }

    const sigBaseString = `v0:${timestamp}:${rawBody}`;
    const expected =
      'v0=' + createHmac('sha256', handler.signingSecret).update(sigBaseString).digest('hex');
    if (!safeKeyCompare(signature, expected)) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: 'Invalid Slack signature' },
        403
      );
    }

    // Process event
    if (body.event && body.event.type === 'message' && !body.event.subtype) {
      await handler.callback(
        body.event as {
          type: string;
          subtype?: string;
          user?: string;
          text?: string;
          ts: string;
          channel: string;
          thread_ts?: string;
          files?: Array<{
            id: string;
            name: string;
            mimetype: string;
            url_private: string;
            size: number;
          }>;
        }
      );
    }

    return c.text('OK', 200);
  } catch (error) {
    log.error('Slack webhook error:', error);
    return apiError(
      c,
      { code: ERROR_CODES.INTERNAL_ERROR, message: 'Webhook processing failed' },
      500
    );
  }
});

/**
 * POST /webhooks/trigger/:triggerId
 *
 * Receives external webhook calls and fires the associated workflow trigger.
 * Validates HMAC-SHA256 signature via X-Webhook-Signature header if a secret is configured.
 * Payload is injected as workflow variables.
 */
webhookRoutes.post('/trigger/:triggerId', async (c) => {
  const triggerId = c.req.param('triggerId');

  // Look up the trigger globally (cross-user: webhook triggers must be accessible without auth)
  const repo = new TriggersRepository();
  const trigger = await repo.getByIdGlobal(triggerId);

  if (!trigger || trigger.type !== 'webhook' || !trigger.enabled) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'Webhook trigger not found or disabled' },
      404
    );
  }

  // HMAC-SHA256 signature validation — fail-closed if trigger expects secret but none configured (AUTH-003)
  const config = trigger.config as WebhookConfig;
  if (config.secret) {
    const signature = c.req.header('x-webhook-signature');
    if (!signature) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: 'Missing X-Webhook-Signature header' },
        403
      );
    }

    const rawBody = await c.req.text();
    // H-S9 fix: replay protection. The HMAC now covers a freshness timestamp
    // alongside the body, and the timestamp must be within
    // WEBHOOK_TIMESTAMP_TOLERANCE_SEC of now. Without this, any captured
    // signed body can be replayed forever — and these workflows can invoke
    // any registered tool (filesystem, network, claw runtime). Callers must
    // send `X-Webhook-Timestamp: <unix-seconds>` and sign `${ts}.${body}`.
    const timestamp = c.req.header('x-webhook-timestamp');
    const freshnessError = verifyTimestampFreshness(timestamp);
    if (freshnessError) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: `Webhook ${freshnessError}` },
        403
      );
    }
    const signedPayload = `${timestamp}.${rawBody}`;
    const expected = createHmac('sha256', config.secret).update(signedPayload).digest('hex');

    if (!safeKeyCompare(signature, expected)) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: 'Invalid webhook signature' },
        403
      );
    }
  } else {
    // No secret configured — reject to prevent unauthenticated trigger execution (AUTH-003)
    return apiError(
      c,
      { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Webhook trigger secret not configured' },
      503
    );
  }

  // Fire the workflow via the trigger's action
  if (trigger.action?.type === 'workflow' && trigger.action.payload?.workflowId) {
    const workflowId = trigger.action.payload.workflowId as string;
    try {
      const service = getWorkflowService();
      // Fire-and-forget: execute in background, don't block the webhook response
      // [SECURITY] trigger.userId is set at trigger creation time by the owning user.
      // HMAC signature above guarantees the caller knows the trigger secret, which only
      // the trigger owner should have — so we can trust trigger.userId here.
      service
        .executeWorkflow(workflowId, trigger.userId ?? 'default')
        .catch((err: Error) => log.error(`Webhook workflow execution failed: ${err.message}`));
    } catch (error) {
      log.error(`Webhook trigger fire failed: ${getErrorMessage(error)}`);
    }
  }

  return apiResponse(c, { message: 'Webhook received', triggerId });
});

/**
 * POST /webhooks/workflow/:path
 *
 * Receives external webhook calls that trigger workflows directly.
 * Matches the incoming path against workflow trigger nodes with
 * triggerType='webhook' and a matching webhookPath.
 *
 * Validates HMAC-SHA256 signature via X-Webhook-Signature header
 * if webhookSecret is configured on the trigger node.
 *
 * The webhook payload is injected as workflow input variables
 * under the __webhook namespace.
 */
webhookRoutes.post('/workflow/:path', async (c) => {
  const webhookPath = c.req.param('path');

  // Look up active workflow with matching webhookPath in its trigger node
  const repo = new WorkflowsRepository();
  const workflow = await repo.getByWebhookPath(`/hooks/${webhookPath}`);

  if (!workflow) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'No workflow matches this webhook path' },
      404
    );
  }

  // Find the trigger node to check for webhook secret
  const triggerNode = workflow.nodes.find((n) => n.type === 'triggerNode');
  const triggerData = triggerNode?.data as TriggerNodeData | undefined;

  // HMAC-SHA256 signature validation — fail-closed if webhookSecret expected but not configured (AUTH-004)
  if (triggerData?.webhookSecret) {
    const signature = c.req.header('x-webhook-signature');
    if (!signature) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: 'Missing X-Webhook-Signature header' },
        403
      );
    }

    const rawBody = await c.req.text();
    // H-S9 fix: same replay protection as the trigger webhook above.
    const timestamp = c.req.header('x-webhook-timestamp');
    const freshnessError = verifyTimestampFreshness(timestamp);
    if (freshnessError) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: `Webhook ${freshnessError}` },
        403
      );
    }
    const signedPayload = `${timestamp}.${rawBody}`;
    const expected = createHmac('sha256', triggerData.webhookSecret)
      .update(signedPayload)
      .digest('hex');

    if (!safeKeyCompare(signature, expected)) {
      return apiError(
        c,
        { code: ERROR_CODES.ACCESS_DENIED, message: 'Invalid webhook signature' },
        403
      );
    }
  } else {
    // No webhookSecret configured — reject to prevent unauthenticated workflow execution (AUTH-004)
    return apiError(
      c,
      { code: ERROR_CODES.SERVICE_UNAVAILABLE, message: 'Workflow webhook secret not configured' },
      503
    );
  }

  // Parse the webhook body
  let body: Record<string, unknown> = {};
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    /* empty body is fine */
  }

  // Execute the workflow with webhook data as input
  try {
    const service = getWorkflowService();
    // [SECURITY] HMAC above proves the caller knows the workflow's webhookSecret, which
    // only the workflow owner should have — so workflow.userId is implicitly authorized.
    const userId = workflow.userId ?? 'default';

    // Fire-and-forget: execute in background, don't block the webhook response
    service
      .executeWorkflow(workflow.id, userId, undefined, {
        inputs: { __webhook: { path: webhookPath, body, receivedAt: new Date().toISOString() } },
      })
      .catch((err: Error) =>
        log.error('Webhook workflow execution failed', {
          workflowId: workflow.id,
          error: err.message,
        })
      );

    return apiResponse(c, {
      message: 'Webhook received, workflow triggered',
      workflowId: workflow.id,
    });
  } catch (error) {
    log.error('Webhook workflow trigger failed', { error: getErrorMessage(error) });
    return apiError(
      c,
      { code: ERROR_CODES.INTERNAL_ERROR, message: 'Failed to trigger workflow' },
      500
    );
  }
});
