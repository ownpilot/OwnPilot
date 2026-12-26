import { baseNormalizer } from './base.js';
import { discordNormalizer } from './discord.js';
import { slackNormalizer } from './slack.js';
import { telegramNormalizer } from './telegram.js';
import type { ChannelNormalizer } from './types.js';
import { whatsappNormalizer } from './whatsapp.js';

const normalizers = new Map<string, ChannelNormalizer>(
  [telegramNormalizer, discordNormalizer, whatsappNormalizer, slackNormalizer].map((normalizer) => [
    normalizer.platform,
    normalizer,
  ])
);

export function getNormalizer(platform: string): ChannelNormalizer {
  return normalizers.get(platform) ?? baseNormalizer;
}
