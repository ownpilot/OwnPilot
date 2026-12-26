import { createNormalizer } from './base.js';

/** Discord shows Markdown; only its mentions are ids that mean nothing to a model. */
export const discordNormalizer = createNormalizer('discord', {
  read: (text) =>
    text
      .replace(/<@!?\d+>/g, '@user')
      .replace(/<#\d+>/g, '#channel')
      .replace(/<@&\d+>/g, '@role')
      .replace(/<a?:\w+:\d+>/g, ''), // custom emojis
});
