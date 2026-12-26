import { createNormalizer } from './base.js';

/** What WhatsApp sends reads like Markdown already. */
export const whatsappNormalizer = createNormalizer('whatsapp', {
  write: (markdown) =>
    markdown
      .replace(/\*\*(.+?)\*\*/g, '*$1*')
      .replace(/__(.+?)__/g, '_$1_')
      .replace(/~~(.+?)~~/g, '~$1~'),
});
