import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syncProvider } from './sync.js';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ownpilot-sync-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const model = (release_date: string, extra: Record<string, unknown> = {}) => ({
  release_date,
  tool_call: true,
  modalities: { input: ['text'], output: ['text'] },
  ...extra,
});

const defaultOf = (id: string, models: Record<string, ReturnType<typeof model>>) =>
  syncProvider(id, { models }, dir)
    .models.filter((m) => m.default)
    .map((m) => m.id);

describe('default model of a synced provider', () => {
  it('is the newest model that can chat with tools, not a newer media model', () => {
    expect(
      defaultOf('xai', {
        'grok-video': model('2026-10-01', { tool_call: false, modalities: { output: ['video'] } }),
        'grok-4.7': model('2026-09-21'),
        'grok-4.6': model('2026-08-12'),
      })
    ).toEqual(['grok-4.7']);
  });

  it('skips deprecated models, specialised variants and resold models', () => {
    expect(
      defaultOf('minimax', {
        'DeepSeek-Flash': model('2026-12-14'),
        'MiniMax-M5': model('2026-12-14', { status: 'deprecated' }),
        'MiniMax-M4-Highspeed': model('2026-12-03'),
        'MiniMax-M4': model('2026-12-03'),
      })
    ).toEqual(['MiniMax-M4']);
  });

  it('keeps the fixed-sampling flag and cache prices', () => {
    const config = syncProvider(
      'moonshotai',
      {
        models: {
          'kimi-k3': model('2026-07-16', {
            temperature: false,
            cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3 },
          }),
        },
      },
      dir
    );
    expect(config.models[0]).toMatchObject({
      temperature: false,
      cacheReadPrice: 0.3,
      cacheWritePrice: 3,
    });
  });
});
