/**
 * Generator Tool Definitions
 *
 * Tool schemas for random strings, random choices, and lorem ipsum.
 */

import type { ToolDefinition } from '../../types.js';

export const GENERATOR_TOOL_DEFS: readonly ToolDefinition[] = [
  // ===== RANDOM GENERATION TOOLS =====
  {
    name: 'random_string',
    description: 'Generate a random string',
    parameters: {
      type: 'object',
      properties: {
        length: {
          type: 'number',
          description: 'Length of string (default: 16)',
        },
        charset: {
          type: 'string',
          description: 'Character set: alphanumeric, alpha, numeric, hex, custom',
        },
        custom: {
          type: 'string',
          description: 'Custom characters to use (when charset is "custom")',
        },
      },
    },
  },
  {
    name: 'random_choice',
    description: 'Randomly select from a list of options',
    parameters: {
      type: 'object',
      properties: {
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of options to choose from',
        },
        count: {
          type: 'number',
          description: 'Number of items to select (default: 1)',
        },
      },
      required: ['options'],
    },
  },
  // ===== GENERATOR TOOLS =====
  {
    name: 'generate_lorem_ipsum',
    description: 'Generate Lorem Ipsum placeholder text',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'Type: words, sentences, paragraphs (default: paragraphs)',
        },
        count: {
          type: 'number',
          description: 'Number of units to generate (default: 3)',
        },
      },
    },
  },
];

// ===========================================================================
// Executors
// ===========================================================================

/**
 * Generator tool executors
 *
 * Executors: random_string, random_choice, generate_lorem_ipsum
 */

import { randomInt } from 'node:crypto';
import type { ToolExecutor } from '../../types.js';

function shuffle<T>(items: readonly T[]): T[] {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}

export const GENERATOR_EXECUTORS: Record<string, ToolExecutor> = {
  random_string: async (args) => {
    const length = (args.length as number) ?? 16;
    const charset = (args.charset as string) ?? 'alphanumeric';
    const custom = args.custom as string;

    let chars: string;
    switch (charset) {
      case 'alpha':
        chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
        break;
      case 'numeric':
        chars = '0123456789';
        break;
      case 'hex':
        chars = '0123456789abcdef';
        break;
      case 'custom':
        chars = custom || 'abcdefghijklmnopqrstuvwxyz';
        break;
      default:
        chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    }

    let result = '';
    for (let i = 0; i < length; i++) {
      // CSPRNG: random_string is a generator tool the LLM may use to mint
      // passwords, tokens, or any value the user later relies on for
      // security. Non-cryptographic PRNGs are not appropriate here; the casts
      // here keep the result unpredictable. The per-char cost (length
      // calls to randomInt) is fine for typical lengths (≤128).
      result += chars.charAt(randomInt(chars.length));
    }

    return { content: result };
  },

  random_choice: async (args) => {
    const options = args.options as string[] | undefined;

    if (!Array.isArray(options) || options.length === 0) {
      return { content: 'Error: options must be a non-empty array', isError: true };
    }

    const requestedCount = Math.trunc((args.count as number) ?? 1);
    const count = Math.min(Math.max(requestedCount, 1), options.length);

    if (count === 1) {
      return { content: options[randomInt(options.length)] };
    }

    const shuffled = shuffle(options);
    return { content: shuffled.slice(0, count).join(', ') };
  },

  generate_lorem_ipsum: async (args) => {
    const type = (args.type as string) ?? 'paragraphs';
    const count = (args.count as number) ?? 3;

    const words = [
      'lorem',
      'ipsum',
      'dolor',
      'sit',
      'amet',
      'consectetur',
      'adipiscing',
      'elit',
      'sed',
      'do',
      'eiusmod',
      'tempor',
      'incididunt',
      'ut',
      'labore',
      'et',
      'dolore',
      'magna',
      'aliqua',
      'enim',
      'ad',
      'minim',
      'veniam',
      'quis',
      'nostrud',
      'exercitation',
      'ullamco',
      'laboris',
      'nisi',
      'aliquip',
      'ex',
      'ea',
      'commodo',
      'consequat',
      'duis',
      'aute',
      'irure',
      'in',
      'reprehenderit',
      'voluptate',
      'velit',
      'esse',
      'cillum',
      'fugiat',
      'nulla',
      'pariatur',
      'excepteur',
      'sint',
      'occaecat',
      'cupidatat',
      'non',
      'proident',
      'sunt',
      'culpa',
      'qui',
      'officia',
      'deserunt',
      'mollit',
      'anim',
      'id',
      'est',
      'laborum',
    ];

    const getWord = () => words[randomInt(words.length)]!;
    const getSentence = () => {
      const len = randomInt(8, 18);
      const sentence = Array.from({ length: len }, getWord).join(' ');
      return sentence.charAt(0).toUpperCase() + sentence.slice(1) + '.';
    };
    const getParagraph = () => {
      const len = randomInt(3, 7);
      return Array.from({ length: len }, getSentence).join(' ');
    };

    let result: string;
    switch (type) {
      case 'words':
        result = Array.from({ length: count }, getWord).join(' ');
        break;
      case 'sentences':
        result = Array.from({ length: count }, getSentence).join(' ');
        break;
      default:
        result = Array.from({ length: count }, getParagraph).join('\n\n');
    }

    return { content: result };
  },
};
