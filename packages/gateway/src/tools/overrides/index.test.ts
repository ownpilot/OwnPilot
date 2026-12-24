import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/repositories/config-services.js', () => ({
  configServicesRepo: { upsert: vi.fn(async () => undefined) },
}));

import { ToolRegistry, registerAllTools } from '@ownpilot/core/tools';
import { registerToolOverrides } from './index.js';

const OVERRIDDEN = [
  'send_email',
  'list_emails',
  'read_email',
  'search_emails',
  'reply_email',
  'delete_email',
  'generate_image',
  'analyze_image',
  'text_to_speech',
  'speech_to_text',
  'translate_audio',
  'add_expense',
  'query_expenses',
];

describe('registerToolOverrides', () => {
  it('replaces every core placeholder executor synchronously', () => {
    const tools = new ToolRegistry();
    registerAllTools(tools);
    const placeholders = new Map(OVERRIDDEN.map((n) => [n, tools.get(n)?.executor]));

    registerToolOverrides(tools, 'default');

    for (const [name, placeholder] of placeholders) {
      expect(placeholder, name).toBeDefined();
      expect(tools.get(name)?.executor, name).not.toBe(placeholder);
    }
  });

  it('is applied wherever a registry is filled with the core tools', () => {
    const src = join(import.meta.dirname, '../..');
    const count = (text: string, call: string) => text.split(call).length - 1;
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts')
    );
    const callers = files
      .map((f) => ({
        f,
        code: readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''),
      }))
      .filter(({ code }) => code.includes('registerAllTools(tools)'));

    expect(callers.length).toBeGreaterThan(0);
    for (const { f, code } of callers) {
      expect(count(code, 'registerToolOverrides(tools, userId)'), f).toBe(
        count(code, 'registerAllTools(tools)')
      );
    }
  });
});
