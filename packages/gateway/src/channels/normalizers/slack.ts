import { createNormalizer } from './base.js';

export const slackNormalizer = createNormalizer('slack', {
  read: (text) =>
    text
      .replace(/<@(\w+)>/g, '@user')
      .replace(/<#(\w+)\|?([^>]*)>/g, (_match, _id, name) => (name ? `#${name}` : '#channel'))
      .replace(/<!(here|channel|everyone)>/g, '@$1')
      .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, '$2')
      .replace(/<(https?:\/\/[^>]+)>/g, '$1'),
  write: (markdown) =>
    markdown.replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<$2|$1>'),
});
