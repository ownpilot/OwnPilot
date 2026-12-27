/** The image and audio tools with real files, sharp and ffmpeg; only the providers are not real. */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setModelCallMeter } from '@ownpilot/core/costs';
import { AUDIO_TOOLS, IMAGE_TOOLS, ToolRegistry, registerAllTools } from '@ownpilot/core/tools';

const h = vi.hoisted(() => ({
  config: {} as Record<string, Record<string, unknown>>,
  complete: vi.fn(async (_request: unknown) => ({ ok: true, value: { content: 'a cat' } })),
  fetch: vi.fn(),
  download: vi.fn(),
  connections: {} as Record<string, unknown>,
  defaultProvider: 'openai',
  record: vi.fn(),
  check: vi.fn(),
}));

vi.mock('../../services/provider/connection.js', () => ({
  connectProvider: async () => ({ complete: h.complete }),
  getProviderConnection: async (id: string) => h.connections[id] ?? null,
}));
vi.mock('../../services/app-settings.js', () => ({
  resolveDefaultProviderAndModel: async () => ({ provider: h.defaultProvider, model: 'm' }),
}));
vi.mock('../../services/usage-tracking.js', () => ({
  isFree: () => false,
}));
vi.mock('../../services/provider/media-fetch.js', () => ({ fetchProviderEndpoint: h.fetch }));
vi.mock('../../utils/safe-fetch.js', () => ({ safeFetch: h.download }));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfigCenter: () => ({
    getFieldValue: (service: string, field: string) => h.config[service]?.[field],
  }),
}));

const { AUDIO_EXECUTORS } = await import('./audio.js');
const { IMAGE_EXECUTORS } = await import('./image.js');
const { registerToolOverrides } = await import('./index.js');

/** What was recorded, with the cost in thousandths of a dollar. */
const bills = () =>
  h.record.mock.calls.map(([{ provider, requestType, usage, cost }]) => [
    provider,
    requestType,
    usage.totalTokens,
    Math.round(cost * 1e5) / 100,
  ]);
const hasFfmpeg = ['ffmpeg', 'ffprobe'].every(
  (command) => spawnSync(command, ['-version']).status === 0
);
const OUTSIDE = resolve(homedir(), 'ownpilot-test-outside');
const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: 'red' } });

let workspace: string;
let tools: ToolRegistry;
let png: Buffer;

const run = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
  const { content, isError } = await tools
    .get(name)!
    .executor(args, { workspaceDir: workspace, signal } as never);
  return { ...(content as Record<string, any>), isError };
};
const request = (call = 0) => {
  const [url, init] = h.fetch.mock.calls[call] as [string, RequestInit];
  const body = init.body;
  return {
    url,
    headers: init.headers as Record<string, string>,
    body: (body instanceof FormData
      ? Object.fromEntries(body.entries())
      : JSON.parse(String(body))) as Record<string, any>,
  };
};

beforeEach(async () => {
  vi.resetAllMocks();
  setModelCallMeter({ check: h.check, record: h.record });
  h.complete.mockResolvedValue({ ok: true, value: { content: 'a cat' } });
  h.config = { image_generation: { provider_type: 'openai', api_key: 'k' } };
  h.connections = { openai: { provider: 'openai', apiKey: 'ok' } };
  h.defaultProvider = 'openai';
  workspace = await mkdtemp(join(tmpdir(), 'media-tools-'));
  png = await picture(40, 20).png().toBuffer();
  await writeFile(join(workspace, 'photo.png'), png);
  await writeFile(join(workspace, 'voice.mp3'), 'mine');
  tools = new ToolRegistry();
  registerAllTools(tools);
  registerToolOverrides(tools, 'default');
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

it.each([
  [IMAGE_EXECUTORS, IMAGE_TOOLS],
  [AUDIO_EXECUTORS, AUDIO_TOOLS],
])('there is an executor for each tool that the model sees', (executors, definitions) => {
  expect(Object.keys(executors).sort()).toEqual(
    definitions.map((tool) => tool.definition.name).sort()
  );
});

it.each([
  ['analyze_image', { source: join(OUTSIDE, 'photo.png') }],
  ['resize_image', { source: join(OUTSIDE, 'photo.png'), width: 5 }],
  ['resize_image', { source: 'photo.png', width: 5, outputPath: join(OUTSIDE, 'new.png') }],
  ['generate_image', { prompt: 'a cat', outputPath: join(OUTSIDE, 'new.png') }],
  ['speech_to_text', { source: join(OUTSIDE, 'voice.mp3') }],
  ['get_audio_info', { path: join(OUTSIDE, 'voice.mp3') }],
  ['split_audio', { source: join(OUTSIDE, 'voice.mp3') }],
  ['split_audio', { source: 'voice.mp3', outputDir: OUTSIDE }],
  ['text_to_speech', { text: 'hi', outputPath: join(OUTSIDE, 'new.mp3') }],
])('%s refuses %j', async (name, args) => {
  expect((await run(name, args)).error).toMatch(/Access denied/);
  expect(h.complete).not.toHaveBeenCalled();
  expect(h.fetch).not.toHaveBeenCalled();
});

describe('analyze_image', () => {
  const image = () => (h.complete.mock.calls[0]![0] as any).messages[0].content[1];
  const prompt = () => (h.complete.mock.calls[0]![0] as any).messages[0].content[0].text;

  it('sends a file with its real type', async () => {
    await writeFile(join(workspace, 'wrong.jpg'), png);
    expect((await run('analyze_image', { source: 'wrong.jpg' })).analysis).toBe('a cat');
    expect(image()).toEqual({
      type: 'image',
      data: png.toString('base64'),
      mediaType: 'image/png',
    });
  });

  it('downloads a URL itself, because not every provider can', async () => {
    h.download.mockResolvedValue(new Response(new Uint8Array(png)));
    await run('analyze_image', { source: 'https://test.com/image?id=1', question: 'Which color?' });
    expect(image().data).toBe(png.toString('base64'));
    expect(prompt()).toBe('Which color?');
  });

  it('converts what vision models do not take', async () => {
    await picture(3000, 100).tiff().toFile(join(workspace, 'scan.tiff'));
    await run('analyze_image', { source: 'scan.tiff', task: 'ocr' });
    expect(image().mediaType).toBe('image/jpeg');
    expect((await sharp(Buffer.from(image().data, 'base64')).metadata()).width).toBe(2048);
    expect(prompt()).toMatch(/^Extract and transcribe/);
  });

  it('refuses what is no image, and a custom task without a question', async () => {
    expect((await run('analyze_image', { source: 'voice.mp3' })).error).toMatch(/not an image/);
    expect((await run('analyze_image', { source: 'photo.png', task: 'custom' })).error).toMatch(
      /needs a question/
    );
  });
});

describe('resize_image', () => {
  it('keeps the proportions, and reports the real size', async () => {
    expect(await run('resize_image', { source: 'photo.png', width: 20, height: 20 })).toMatchObject(
      {
        output: 'photo_resized.png',
        originalSize: '40x20',
        newSize: '20x10',
      }
    );
  });

  it('converts to the format of the output path, turned as the camera was', async () => {
    await picture(40, 20)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(join(workspace, 'phone.jpg'));
    const result = await run('resize_image', {
      source: 'phone.jpg',
      width: 10,
      outputPath: 'small/new.webp',
    });
    expect(result).toMatchObject({ output: 'small/new.webp', newSize: '10x20' });
    expect((await sharp(await readFile(join(workspace, 'small/new.webp'))).metadata()).format).toBe(
      'webp'
    );
  });

  it('stores beside the source, or relative to the workspace', async () => {
    await picture(4, 4).png().toFile(join(workspace, 'top.png'));
    await run('resize_image', { source: 'top.png', width: 2, outputPath: 'sub/in.png' });
    const args = { source: 'sub/in.png', width: 1 };
    expect((await run('resize_image', args)).output).toBe('sub/in_resized.png');
    expect((await run('resize_image', { ...args, outputPath: 'out.png' })).output).toBe('out.png');
  });

  it.each([[{}], [{ width: 0 }], [{ width: 1e6 }], [{ width: 'big' }]])(
    'refuses the size %j',
    async (size) => {
      expect((await run('resize_image', { source: 'photo.png', ...size })).isError).toBe(true);
    }
  );
});

describe('generate_image', () => {
  const answer = (body: unknown) => h.fetch.mockResolvedValue(Response.json(body));

  it('asks OpenAI for what its models take, and shows the image', async () => {
    answer({
      data: [{ b64_json: png.toString('base64') }],
      usage: {
        input_tokens: 20,
        input_tokens_details: { text_tokens: 20, image_tokens: 0 },
        output_tokens: 6000,
      },
    });
    const result = await run('generate_image', {
      prompt: 'a cat',
      style: 'anime',
      size: 'portrait',
      quality: 'high',
    });
    expect(request()).toMatchObject({
      url: 'https://api.openai.com/v1/images/generations',
      headers: { Authorization: 'Bearer k' },
    });
    expect(request().body).toEqual({
      model: 'gpt-image-2.6-sunburst',
      prompt: 'a cat, anime style, Japanese animation, cel-shaded',
      n: 1,
      size: '1024x1536',
      quality: 'high',
    });
    expect(result.output).toMatch(/^generated_images\/image_\d+\.png$/);
    expect(result.markdown).toBe(`![Generated image](${result.output})`);
    expect(await readFile(join(workspace, result.output))).toEqual(png);
    expect(bills()).toEqual([['openai', 'image', 6020, 180.1]]);
  });

  it('uses the server and the model of an OpenAI-compatible API', async () => {
    h.config.image_generation = {
      provider_type: 'openai-compatible',
      api_key: 'k',
      base_url: 'https://images.test/v1/',
      model: 'sdxl',
    };
    answer({ data: [{ url: 'https://files.test/1.png' }] });
    h.download.mockResolvedValue(new Response(new Uint8Array(png)));
    expect((await run('generate_image', { prompt: 'a cat' })).isError).toBe(false);
    expect(request().url).toBe('https://images.test/v1/images/generations');
    expect(request().body).toMatchObject({ model: 'sdxl', response_format: 'b64_json' });
    expect(request().body).not.toHaveProperty('quality');
    expect(bills()).toEqual([['openai-compatible', 'image', 0, 0]]);
  });

  it('does not send the key of a compatible API to OpenAI', async () => {
    h.config.image_generation = { provider_type: 'openai-compatible', api_key: 'k' };
    expect((await run('generate_image', { prompt: 'a cat' })).error).toMatch(/needs a base URL/);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('stores each image, in the format of the requested name', async () => {
    h.config.image_generation = { provider_type: 'fal', api_key: 'k' };
    answer({ images: [{ url: 'https://f.test/1' }, { url: 'https://f.test/2' }] });
    h.download.mockImplementation(async () => new Response(new Uint8Array(png)));
    const result = await run('generate_image', {
      prompt: 'a cat',
      size: '1792x1024',
      n: 2,
      outputPath: 'art/cat.jpg',
    });
    expect(request()).toMatchObject({
      url: 'https://fal.run/fal-ai/flux-pro/v1.1',
      headers: { Authorization: 'Key k' },
      body: { image_size: { width: 1536, height: 1024 }, num_images: 2 },
    });
    expect(result.images).toEqual(['art/cat_1.jpg', 'art/cat_2.jpg']);
    expect((await sharp(await readFile(join(workspace, 'art/cat_2.jpg'))).metadata()).format).toBe(
      'jpeg'
    );
  });

  it('asks Stability once for each image', async () => {
    h.config.image_generation = { provider_type: 'stability', api_key: 'k' };
    h.fetch.mockImplementation(async () => new Response(new Uint8Array(png)));
    expect((await run('generate_image', { prompt: 'a cat', n: 2 })).images).toHaveLength(2);
    expect(request(1).url).toBe('https://api.stability.ai/v2beta/stable-image/generate/core');
    expect(request(1).body).toEqual({ prompt: 'a cat', aspect_ratio: '1:1', output_format: 'png' });
    // fetch adds the type with the boundary.
    expect(request(1).headers).not.toHaveProperty('Content-Type');
  });

  it('keeps the images that Stability made when another one failed, and counts only them', async () => {
    h.config.image_generation = { provider_type: 'stability', api_key: 'k' };
    h.fetch
      .mockResolvedValueOnce(new Response('busy', { status: 500 }))
      .mockImplementation(async () => new Response(new Uint8Array(png)));
    const result = await run('generate_image', { prompt: 'a cat', n: 3 });
    expect(result.images).toHaveLength(2);
    expect(bills()).toEqual([['stability', 'image', 0, 60]]);
  });

  it('waits for Replicate to finish', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      h.config.image_generation = { provider_type: 'replicate', api_key: 'k' };
      h.fetch
        .mockResolvedValueOnce(Response.json({ id: 'p1', status: 'processing' }))
        .mockResolvedValueOnce(
          Response.json({ id: 'p1', status: 'succeeded', output: ['https://r.test/1'] })
        );
      h.download.mockResolvedValue(new Response(new Uint8Array(png)));
      const pending = run('generate_image', { prompt: 'a cat' });
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      await vi.advanceTimersByTimeAsync(2000);
      expect((await pending).isError).toBe(false);
      expect(request().url).toBe(
        'https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions'
      );
      expect(h.fetch.mock.calls[1]![0]).toBe('https://api.replicate.com/v1/predictions/p1');
      expect(bills()).toEqual([['replicate', 'image', 0, 3]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [{ prompt: ' ' }, /Prompt is required/],
    [{ prompt: 'x'.repeat(4001) }, /too long/],
    [{ prompt: 'a cat', size: 'huge' }, /size must be one of/],
    [{ prompt: 'a cat', outputPath: 'cat.bmp' }, /Unsupported image format: bmp/],
  ])('refuses wrong arguments', async (args, message) => {
    expect((await run('generate_image', args)).error).toMatch(message);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('reports what the provider said, and when nothing is set up', async () => {
    h.fetch.mockResolvedValue(new Response('no credit', { status: 402 }));
    expect((await run('generate_image', { prompt: 'a cat' })).error).toBe(
      'Image API 402: no credit'
    );
    h.config = {};
    expect((await run('generate_image', { prompt: 'a cat' })).error).toMatch(/not configured/);
  });
});

describe('speech', () => {
  const transcript = {
    text: 'hello',
    language: 'english',
    duration: 2,
    segments: [{ id: 0, start: 0, end: 2, text: 'hello', tokens: [1, 2] }],
  };

  it('transcribes with the model of OpenAI, and names the length and the language', async () => {
    h.fetch.mockResolvedValue(
      Response.json({
        text: 'merhaba',
        languages: [{ code: 'tr' }],
        usage: { type: 'duration', seconds: 60 },
      })
    );
    const result = await run('speech_to_text', {
      source: 'voice.mp3',
      language: 'tr',
      timestamps: true,
    });
    expect(result).toEqual({
      isError: false,
      success: true,
      text: 'merhaba',
      language: 'tr',
      duration: 60,
      segments: 'The transcription model gives no timestamps',
    });
    expect(request().url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(request().body).toMatchObject({
      model: 'gpt-transcribe',
      response_format: 'json',
      'languages[]': 'tr',
    });
    expect(request().body).not.toHaveProperty('language');
    expect(bills()).toEqual([['openai', 'audio', 0, 4.5]]);
  });

  it('keeps Whisper on a server of your own, with the times when asked to', async () => {
    h.config.audio_service = { api_key: 'k', base_url: 'https://speech.test' };
    h.fetch.mockImplementation(async () => Response.json(transcript));
    expect(await run('speech_to_text', { source: 'voice.mp3', language: 'en' })).toEqual({
      success: true,
      isError: false,
      text: 'hello',
      language: 'english',
      duration: 2,
    });
    expect(request().body).toMatchObject({
      model: 'whisper-1',
      response_format: 'verbose_json',
      language: 'en',
    });
    expect(
      (await run('speech_to_text', { source: 'voice.mp3', timestamps: true })).segments
    ).toEqual([{ start: 0, end: 2, text: 'hello' }]);
  });

  it('does not use a model that OpenAI ends, also when the settings name it', async () => {
    h.config.audio_service = { api_key: 'k', stt_model: 'whisper-1', tts_model: 'tts-1-hd' };
    h.fetch.mockResolvedValueOnce(Response.json({ text: 'hello' }));
    await run('speech_to_text', { source: 'voice.mp3' });
    expect(request().body.model).toBe('gpt-transcribe');
    h.fetch.mockResolvedValueOnce(spokenAnswer('hi'));
    await run('text_to_speech', { text: 'hi' });
    expect(request(1).body.model).toBe('gpt-audio-1.5');
  });

  it('estimates the length for the budget, and where the server does not say it', async () => {
    h.config.audio_service = { api_key: 'k' };
    await writeFile(join(workspace, 'long.ogg'), Buffer.alloc(120_000));
    h.fetch.mockResolvedValue(Response.json({ text: 'hello' }));
    await run('speech_to_text', { source: 'long.ogg' });
    // A minute.
    expect(h.check.mock.calls[0]![0].cost).toBeCloseTo(0.0045);
    expect(bills()).toEqual([['openai', 'audio', 0, 4.5]]);
  });

  it('names a download by its type', async () => {
    h.download.mockResolvedValue(
      new Response('x', { headers: { 'content-type': 'audio/ogg; codecs=opus' } })
    );
    h.fetch.mockResolvedValue(Response.json(transcript));
    await run('speech_to_text', { source: 'https://test.com/file/123' });
    expect((request().body.file as File).name).toBe('audio.ogg');
  });

  it('stops a download that is too large', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    h.download.mockResolvedValue(
      new Response(new ReadableStream({ pull: (controller) => controller.enqueue(chunk) }))
    );
    expect((await run('speech_to_text', { source: 'https://test.com/a.mp3' })).error).toMatch(
      /too large.*split_audio/
    );
  });

  it('never sends the ElevenLabs key to a transcription API', async () => {
    h.config.audio_service = { provider_type: 'elevenlabs', api_key: 'k' };
    expect((await run('speech_to_text', { source: 'voice.mp3' })).error).toMatch(/not supported/);
    expect((await run('speech_to_text', { source: 'voice.mp3' })).error).toMatch(/not supported/);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('does not ask Anthropic for speech', async () => {
    h.defaultProvider = 'anthropic';
    h.connections = { anthropic: { provider: 'anthropic', apiKey: 'a' } };
    expect((await run('text_to_speech', { text: 'hi' })).error).toMatch(/not configured/);
    h.connections.openai = { provider: 'openai', apiKey: 'ok', baseUrl: 'https://proxy.test/v1' };
    h.fetch.mockResolvedValue(new Response('sound'));
    await run('text_to_speech', { text: 'hi' });
    expect(request()).toMatchObject({
      url: 'https://proxy.test/v1/audio/speech',
      headers: { Authorization: 'Bearer ok' },
    });
  });

  const spokenAnswer = (transcript: string, finish_reason = 'stop') =>
    Response.json({
      choices: [
        {
          finish_reason,
          message: { audio: { data: Buffer.from('sound').toString('base64'), transcript } },
        },
      ],
      usage: {
        prompt_tokens: 60,
        completion_tokens: 120,
        completion_tokens_details: { audio_tokens: 100 },
      },
    });
  const question = 'Akşam yemeğine kaç kişi geliyor?';

  it('has the text read aloud by a chat model, in the format of the output path', async () => {
    h.fetch.mockResolvedValue(spokenAnswer('akşam yemeğine kaç kişi geliyor'));
    const result = await run('text_to_speech', {
      text: question,
      voice: 'Coral',
      speed: 1.5,
      outputPath: 'out/a.wav',
    });
    expect(result).toMatchObject({ path: 'out/a.wav', format: 'wav', size: 5 });
    expect(await readFile(join(workspace, 'out/a.wav'), 'utf8')).toBe('sound');
    expect(request().url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request().body).toMatchObject({
      model: 'gpt-audio-1.5',
      modalities: ['text', 'audio'],
      audio: { voice: 'coral', format: 'wav' },
      // Four times what the text needs, and some more.
      max_completion_tokens: 644,
      messages: [{ role: 'system' }, { role: 'user', content: question }],
    });
    expect(request().body.messages[0].content).toContain('1.5 times the normal speed');
    expect(bills()).toEqual([['openai', 'audio', 180, 6.75]]);
  });

  it('tries again when the model answers the text, and saves nothing but the text', async () => {
    h.fetch
      .mockResolvedValueOnce(spokenAnswer('Altı kişi, masayı hazırlıyorum.'))
      .mockResolvedValueOnce(spokenAnswer(question));
    expect((await run('text_to_speech', { text: question })).isError).toBe(false);
    expect(h.fetch).toHaveBeenCalledTimes(2);

    h.fetch.mockImplementation(async () => spokenAnswer('Altı kişi, masayı hazırlıyorum.'));
    const result = await run('text_to_speech', { text: question, outputPath: 'no.mp3' });
    expect(result.error).toMatch(/did not read the text/);
    expect(await readdir(workspace)).not.toContain('no.mp3');
    expect(h.fetch).toHaveBeenCalledTimes(4);
    // Each try is paid for, and asked for.
    expect(bills()).toEqual(Array(4).fill(['openai', 'audio', 180, 6.75]));
    expect(h.check).toHaveBeenCalledTimes(4);
  });

  it('does not take half a recording for a whole one', async () => {
    h.fetch.mockImplementation(async () => spokenAnswer(question, 'length'));
    expect((await run('text_to_speech', { text: question })).error).toMatch(/did not read/);
  });

  it('uses the speech API of a server of your own', async () => {
    h.config.audio_service = { api_key: 'k', base_url: 'https://speech.test' };
    h.fetch.mockResolvedValue(new Response('sound'));
    const result = await run('text_to_speech', { text: 'hi', outputPath: 'out/a.wav', speed: 9 });
    expect(result).toMatchObject({ path: 'out/a.wav', format: 'wav', size: 5 });
    expect(request().url).toBe('https://speech.test/v1/audio/speech');
    expect(request().body).toMatchObject({
      model: 'tts-1',
      voice: 'alloy',
      speed: 4,
      response_format: 'wav',
    });
  });

  it('uses a voice that ElevenLabs knows, and names the MP3 as one', async () => {
    h.config.audio_service = { provider_type: 'elevenlabs', api_key: 'k' };
    h.fetch.mockImplementation(async () => new Response('sound'));
    expect(
      await run('text_to_speech', { text: 'hi', voice: 'echo', outputPath: 'a.wav' })
    ).toMatchObject({ path: 'a.mp3', format: 'mp3' });
    expect(request().url).toContain('/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM?');
    expect(request().body).toEqual({ text: 'hi', model_id: 'eleven_multilingual_v2' });
    await run('text_to_speech', { text: 'hi', voice: 'myVoice' });
    expect(bills()).toEqual(Array(2).fill(['elevenlabs', 'audio', 1, 0.16]));
    expect(request(1).url).toContain('/v1/text-to-speech/myVoice?');
  });

  it('runs Piper, and reports its error', async () => {
    h.config.audio_service = {
      provider_type: 'local',
      local_tts_command: process.execPath,
      local_tts_model: 'voice.onnx',
    };
    // Node takes "--model" for an option that it does not know.
    expect((await run('text_to_speech', { text: 'hi' })).error).toMatch(/Piper exited.*--model/s);
    h.config.audio_service.local_tts_command = 'no-such-piper';
    expect((await run('text_to_speech', { text: 'hi' })).error).toMatch(/ENOENT/);
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe.skipIf(!hasFfmpeg)('with ffmpeg', () => {
  beforeEach(() => {
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=5'],
      join(workspace, '100% real.wav'),
    ]);
  });

  it('tells the length of a file', async () => {
    expect(await run('get_audio_info', { path: '100% real.wav' })).toMatchObject({
      durationSeconds: 5,
      codec: 'pcm_s16le',
      channels: 1,
    });
    expect((await run('get_audio_info', { path: 'voice.mp3' })).isError).toBe(true);
  });

  it('splits into another format, and leaves earlier parts out', async () => {
    const args = { source: '100% real.wav', format: 'mp3', outputDir: 'parts' };
    expect(
      (await run('split_audio', { ...args, segmentDuration: 1 })).segments.length
    ).toBeGreaterThan(4);
    const { segments } = await run('split_audio', { ...args, segmentDuration: 3 });
    expect(segments).toEqual([
      'parts/100% real_segment_000.mp3',
      'parts/100% real_segment_001.mp3',
    ]);
    expect(await run('get_audio_info', { path: segments[0] })).toMatchObject({ codec: 'mp3' });
    expect((await stat(join(workspace, segments[1]))).size).toBeGreaterThan(0);
    expect((await readdir(join(workspace, 'parts'))).filter((f) => f.endsWith('.txt'))).toEqual([]);
  });

  it('does not follow a playlist that is called audio', async () => {
    const wav = join(workspace, '100% real.wav').replaceAll('\\', '/');
    await writeFile(join(workspace, 'list.mp3'), `ffconcat version 1.0\nfile '${wav}'\n`);
    expect((await run('get_audio_info', { path: 'list.mp3' })).isError).toBe(true);
    expect((await run('split_audio', { source: 'list.mp3' })).isError).toBe(true);
  });

  it('refuses a length that is none', async () => {
    expect(
      (await run('split_audio', { source: '100% real.wav', segmentDuration: 0 })).error
    ).toMatch(/at least 1/);
  });
});
