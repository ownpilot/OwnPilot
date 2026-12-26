/** The media and mail tools keep to the workspace, with real files. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry, registerAllTools } from '@ownpilot/core/tools';

const h = vi.hoisted(() => ({
  complete: vi.fn(async () => ({ ok: true, value: { content: 'a cat' } })),
  sendMail: vi.fn(async (_mail: { attachments: unknown[] }) => ({ messageId: '1' })),
  fetch: vi.fn(),
  config: {} as Record<string, string>,
}));

vi.mock('../../services/provider/connection.js', () => ({
  connectProvider: async () => ({ complete: h.complete }),
  getProviderConnection: async () => ({ apiKey: 'k', baseUrl: 'https://example.com' }),
}));
vi.mock('../../services/app-settings.js', () => ({
  resolveDefaultProviderAndModel: async () => ({ provider: 'openai', model: 'm' }),
}));
vi.mock('../../db/repositories/config-services.js', () => ({
  configServicesRepo: { getFieldValue: () => undefined, upsert: async () => undefined },
}));
vi.mock('./provider-fetch.js', () => ({ fetchProviderEndpoint: h.fetch }));
vi.mock('nodemailer', () => {
  const createTransport = () => ({ sendMail: h.sendMail, close: vi.fn() });
  return { createTransport, default: { createTransport } };
});
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfigCenter: () => ({
    getFieldValue: (_service: string, field: string) => h.config[field],
    getApiKey: () => 'k',
  }),
}));

const { registerImageOverrides } = await import('./image.js');
const { registerAudioOverrides } = await import('./audio.js');
const { registerEmailOverrides } = await import('./email.js');

/** Need not exist: it must be refused before it is looked for. Neither in the workspace nor in the temporary folder. */
const OUTSIDE = resolve(homedir(), 'ownpilot-test-outside');

describe('tool paths', () => {
  let workspace: string;
  let tools: ToolRegistry;
  const run = async (name: string, args: Record<string, unknown>) => {
    const tool = tools.get(name)!;
    const result = await tool.executor(args, { workspaceDir: workspace } as never);
    return { isError: result.isError ?? false, text: JSON.stringify(result.content) };
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    h.config = {
      provider_type: 'openai',
      api_key: 'k',
      host: 'example.com',
      user: 'me@example.com',
      pass: 'x',
    };
    workspace = await mkdtemp(join(tmpdir(), 'tool-paths-'));
    for (const file of ['photo.png', 'voice.mp3', 'note.txt']) {
      await writeFile(join(workspace, file), 'mine');
    }
    tools = new ToolRegistry();
    registerAllTools(tools);
    registerImageOverrides(tools);
    registerAudioOverrides(tools);
    registerEmailOverrides(tools);
    h.fetch.mockImplementation(async (url: string) =>
      Response.json(
        url.includes('images')
          ? { data: [{ b64_json: Buffer.from('png').toString('base64') }] }
          : { text: 'hello' }
      )
    );
  });
  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it.each([
    ['analyze_image', { source: join(OUTSIDE, 'photo.png') }],
    ['speech_to_text', { source: join(OUTSIDE, 'voice.mp3') }],
    ['translate_audio', { source: join(OUTSIDE, 'voice.mp3') }],
    ['split_audio', { source: join(OUTSIDE, 'voice.mp3') }],
    ['generate_image', { prompt: 'a cat', outputPath: join(OUTSIDE, 'new.png') }],
    [
      'send_email',
      { to: ['a@example.com'], subject: 's', body: 'b', attachments: [join(OUTSIDE, 'note.txt')] },
    ],
  ])('%s refuses a file outside the workspace', async (name, args) => {
    const result = await run(name, args);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not allowed|denied|within the workspace/);
    expect(h.complete).not.toHaveBeenCalled();
    expect(h.sendMail).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
    await expect(readFile(join(OUTSIDE, 'new.png'))).rejects.toThrow();
  });

  it('finds relative paths in the workspace of the caller', async () => {
    expect((await run('analyze_image', { source: 'photo.png' })).text).toContain('a cat');
    expect((await run('speech_to_text', { source: 'voice.mp3' })).text).toContain('hello');
    expect((await run('translate_audio', { source: 'voice.mp3' })).text).toContain('hello');

    await run('generate_image', { prompt: 'a cat', outputPath: 'new.png' });
    expect(await readFile(join(workspace, 'new.png'), 'utf8')).toBe('png');

    await run('send_email', {
      to: ['a@example.com'],
      subject: 's',
      body: 'b',
      attachments: ['note.txt'],
    });
    expect(h.sendMail.mock.calls[0]![0].attachments).toEqual([
      { filename: 'note.txt', path: join(workspace, 'note.txt') },
    ]);
  });
});
