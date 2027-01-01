/**
 * SMS Channel API (Twilio)
 *
 * Implements ChannelPluginAPI using the Twilio REST API directly (fetch-based).
 * No twilio npm package dependency — lightweight HTTP calls only.
 * Supports outbound SMS via Twilio Messages API and inbound via webhooks.
 */

import type {
  ChannelPluginAPI,
  ChannelConnectionStatus,
  ChannelOutgoingMessage,
  ChannelPlatform,
} from '@ownpilot/core/channels';
import { getLog } from '../../../services/log.js';
import { getErrorMessage } from '../../../utils/common.js';
import { requireSettings } from '../../not-configured.js';
import { PLATFORM_MESSAGE_LIMITS, splitMessage } from '../../utils/message-utils.js';

const log = getLog('SMS');

export class SmsChannelAPI implements ChannelPluginAPI {
  private status: ChannelConnectionStatus = 'disconnected';
  private accountSid = '';
  private authToken = '';
  private fromNumber = '';

  readonly pluginId: string;

  constructor(
    private readonly config: Record<string, unknown>,
    pluginId: string
  ) {
    this.pluginId = pluginId;
  }

  async connect(): Promise<void> {
    // Load credentials from config (passed by plugin init from Config Center)
    this.accountSid = String(this.config.account_sid ?? '');
    this.authToken = String(this.config.auth_token ?? '');
    this.fromNumber = String(this.config.from_number ?? '');

    this.status = 'error';
    requireSettings('SMS', {
      'Twilio account SID': this.accountSid,
      'Twilio auth token': this.authToken,
      'sender number': this.fromNumber,
    });

    // Validate credentials by checking account info
    let res: Response;
    try {
      const encodedSid = encodeURIComponent(this.accountSid);
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodedSid}.json`, {
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      log.error('Failed to validate Twilio credentials', { error: String(error) });
      throw new Error(`Twilio could not be reached: ${getErrorMessage(error)}`, { cause: error });
    }
    if (!res.ok) {
      log.error('Twilio credential validation failed', { status: res.status });
      throw new Error(`Twilio did not accept the account SID and token (HTTP ${res.status})`);
    }

    this.status = 'connected';
    log.info('SMS channel connected via Twilio', { fromNumber: this.fromNumber });
  }

  async disconnect(): Promise<void> {
    this.status = 'disconnected';
    log.info('SMS channel disconnected');
  }

  /** Returns the id of the last message. */
  async sendMessage(message: ChannelOutgoingMessage): Promise<string> {
    if (this.status !== 'connected') {
      throw new Error('SMS channel not connected');
    }
    let lastId = '';
    for (const body of splitMessage(message.text, PLATFORM_MESSAGE_LIMITS.sms!)) {
      lastId = await this.sendPart(message.platformChatId, body);
    }
    return lastId;
  }

  /** `toNumber` is in E.164 form. */
  private async sendPart(toNumber: string, body: string): Promise<string> {
    try {
      const encodedSid = encodeURIComponent(this.accountSid);
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodedSid}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            To: toNumber,
            From: this.fromNumber,
            Body: body,
          }),
          signal: AbortSignal.timeout(15_000),
        }
      );

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Twilio API error ${res.status}: ${errBody}`);
      }

      const data = (await res.json()) as { sid: string };
      log.info('SMS sent', { to: toNumber, sid: data.sid });
      return data.sid;
    } catch (error) {
      log.error('Failed to send SMS', { error: String(error), to: toNumber });
      throw error;
    }
  }

  getStatus(): ChannelConnectionStatus {
    return this.status;
  }

  getPlatform(): ChannelPlatform {
    return 'sms';
  }

  async sendTyping(_platformChatId: string): Promise<void> {
    // SMS doesn't support typing indicators — no-op
  }

  /** Get Twilio auth info for webhook signature validation. */
  getAuthInfo(): { accountSid: string; authToken: string } {
    return { accountSid: this.accountSid, authToken: this.authToken };
  }
}
