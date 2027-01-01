import { describe, it, expect } from 'vitest';
import {
  buildCliArgs,
  createCliReader,
  inlineSystemPrompt,
  messagesToPrompt,
  type CliChatBinary,
} from './chat-parsers.js';

describe('messagesToPrompt', () => {
  it('gives the system prompt apart, all parts of it', () => {
    expect(
      messagesToPrompt([
        { role: 'system', content: 'You are helpful' },
        { role: 'system', content: 'Be brief' },
        { role: 'user', content: 'Hello' },
      ])
    ).toEqual({ systemPrompt: 'You are helpful\n\nBe brief', prompt: 'Hello' });
  });

  it('puts earlier messages in front, without those that have no text', () => {
    const { prompt } = messagesToPrompt([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: '' },
      { role: 'assistant', content: 'Hi there' },
      { role: 'user', content: 'How are you?' },
    ]);
    expect(prompt).toBe(
      '<conversation_history>\nUser: Hello\n\nAssistant: Hi there\n</conversation_history>\n\nHow are you?'
    );
  });

  it('takes the text of a message with several parts', () => {
    const { prompt } = messagesToPrompt([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Part 1' },
          { type: 'image', data: 'x', mediaType: 'image/png' },
          { type: 'text', text: 'Part 2' },
        ],
      },
    ]);
    expect(prompt).toBe('Part 1\nPart 2');
  });
});

describe('inlineSystemPrompt', () => {
  it('puts the system prompt in front, if there is one', () => {
    expect(inlineSystemPrompt('Hi', 'Be kind')).toBe(
      '<system_prompt>\nBe kind\n</system_prompt>\n\nHi'
    );
    expect(inlineSystemPrompt('Hi', '')).toBe('Hi');
  });
});

describe('buildCliArgs', () => {
  const mcpUrl = 'http://127.0.0.1:8080/api/v1/mcp/serve';

  it('leaves claude only the tools of OwnPilot, and its permission checks on', () => {
    const args = buildCliArgs('claude', { mcpUrl });
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe(
      'mcp__ownpilot__search_tools,mcp__ownpilot__get_tool_help,mcp__ownpilot__use_tool,mcp__ownpilot__batch_use_tool'
    );
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('starts codex without its shell, in a sandbox that cannot write', () => {
    const args = buildCliArgs('codex', { mcpUrl });
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(args).toEqual(expect.arrayContaining(['shell_tool', 'unified_exec']));
    // Codex 0.180 refuses to start with it.
    expect(args).not.toContain('--full-auto');
    expect(args).toContain(`mcp_servers.ownpilot.url="${mcpUrl}"`);
  });

  it('does not let gemini run its own tools', () => {
    expect(buildCliArgs('gemini', { mcpUrl })).toEqual(['--output-format', 'json']);
  });

  it('names no tools without an address', () => {
    expect(buildCliArgs('claude', {}).join(' ')).not.toMatch(/mcp-config \.|allowedTools/);
    expect(buildCliArgs('codex', {}).join(' ')).not.toContain('mcp_servers');
  });

  it.each<CliChatBinary>(['claude', 'codex', 'gemini'])('gives %s only a safe model', (binary) => {
    expect(buildCliArgs(binary, { model: 'some-model' })).toEqual(
      expect.arrayContaining(['--model', 'some-model'])
    );
    for (const model of [undefined, '', 'default', 'cli-default', 'x"; calc', 'a\r\nb']) {
      expect(buildCliArgs(binary, { model })).not.toContain('--model');
    }
  });
});

function readAll(binary: CliChatBinary, events: Array<object | string>) {
  const reader = createCliReader(binary);
  const text = events
    .map((event) => reader.read(typeof event === 'string' ? event : JSON.stringify(event)))
    .concat(reader.finish?.() ?? '')
    .join('');
  return { text, usage: reader.usage, error: reader.error };
}

describe('the output of claude', () => {
  const start = (input_tokens: number) => ({
    type: 'stream_event',
    event: { type: 'message_start', message: { usage: { input_tokens } } },
  });
  const delta = (text: string) => ({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
  });
  const message = (text: string) => ({
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
  });

  it('gives each piece once, and a paragraph to each message of the model', () => {
    const { text, usage, error } = readAll('claude', [
      { type: 'system', subtype: 'init' },
      start(10),
      delta('Let me '),
      delta('look.'),
      message('Let me look.'),
      start(30),
      delta('Done.'),
      message('Done.'),
      {
        type: 'result',
        is_error: false,
        result: 'Done.',
        usage: {
          input_tokens: 15,
          cache_read_input_tokens: 20,
          cache_creation_input_tokens: 5,
          output_tokens: 7,
        },
      },
    ]);
    expect(text).toBe('Let me look.\n\nDone.');
    expect(usage).toEqual({
      promptTokens: 40,
      completionTokens: 7,
      totalTokens: 47,
      cachedTokens: 20,
      contextTokens: 30,
    });
    expect(error).toBeUndefined();
  });

  it('takes whole messages, or only the result, from a version without pieces', () => {
    const result = { type: 'result', result: 'Hi', usage: {} };
    expect(readAll('claude', [message('Hi'), result]).text).toBe('Hi');
    expect(readAll('claude', [result]).text).toBe('Hi');
  });

  it('does not take an error for the answer', () => {
    // What claude 2.1 writes when nobody is signed in
    const { text, error } = readAll('claude', [
      { ...message('Not logged in · Please run /login'), error: 'authentication_failed' },
      { type: 'result', is_error: true, result: 'Not logged in · Please run /login', usage: {} },
    ]);
    expect(text).toBe('');
    expect(error).toBe('Not logged in · Please run /login');
  });
});

describe('the output of codex', () => {
  const answer = (text: string) => ({
    type: 'item.completed',
    item: { type: 'agent_message', text },
  });

  it('gives the messages and the usage, and leaves out the rest', () => {
    const { text, usage, error } = readAll('codex', [
      'Reading prompt from stdin...',
      { type: 'item.completed', item: { type: 'error', message: 'Unknown model' } },
      { type: 'error', message: 'Reconnecting... 1/5' },
      answer('One'),
      { type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'use_tool' } },
      answer('Two'),
      {
        type: 'turn.completed',
        usage: { input_tokens: 200, cached_input_tokens: 80, output_tokens: 14 },
      },
    ]);
    expect(text).toBe('One\n\nTwo');
    expect(usage).toEqual({
      promptTokens: 200,
      completionTokens: 14,
      totalTokens: 214,
      cachedTokens: 80,
    });
    expect(error).toBeUndefined();
  });

  it('says why a turn failed', () => {
    const events = [{ type: 'turn.failed', error: { message: 'usage limit reached' } }];
    expect(readAll('codex', events)).toMatchObject({ text: '', error: 'usage limit reached' });
  });
});

describe('the output of gemini', () => {
  it('reads an object over several lines, after notices', () => {
    expect(readAll('gemini', ['Loaded cached credentials.', '{', '"response": "Hi"', '}'])).toEqual(
      { text: 'Hi', usage: undefined, error: undefined }
    );
  });

  it('says what went wrong', () => {
    expect(readAll('gemini', [{ error: { message: 'no quota' } }])).toMatchObject({
      text: '',
      error: 'no quota',
    });
  });

  it('gives plain text as it is', () => {
    expect(readAll('gemini', ['Hello', 'there']).text).toBe('Hello\nthere');
  });
});
