/** Creates images with the service that the owner chose in the Config Center. */

import { getConfigCenter } from '@ownpilot/core/services';
import { safeFetch } from '../utils/safe-fetch.js';
import type { MediaUse } from '@ownpilot/core/costs';
import { fetchProviderEndpoint } from './provider/media-fetch.js';
import { meterMedia } from './provider/media-meter.js';

export const IMAGE_SHAPES = {
  square: { width: 1024, height: 1024, ratio: '1:1' },
  portrait: { width: 1024, height: 1536, ratio: '2:3' },
  landscape: { width: 1536, height: 1024, ratio: '3:2' },
} as const;

export interface ImageRequest {
  prompt: string;
  shape: keyof typeof IMAGE_SHAPES;
  high: boolean;
  count: number;
  signal?: AbortSignal;
}

interface ImageConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

/** `answered` gets what the provider bills, as soon as it has made the images. */
type Generator = (
  config: ImageConfig,
  request: ImageRequest,
  answered: (use: MediaUse) => void
) => Promise<Buffer[]>;

interface Message {
  headers?: Record<string, string>;
  auth?: string;
  body: object;
  signal?: AbortSignal;
}

async function send(config: ImageConfig, path: string, init: Message): Promise<Response> {
  const form = init.body instanceof FormData;
  const response = await fetchProviderEndpoint(
    `${config.baseUrl}${path}`,
    {
      method: 'POST',
      headers: {
        Authorization: `${init.auth ?? 'Bearer'} ${config.apiKey}`,
        Accept: 'application/json',
        ...(form ? {} : { 'Content-Type': 'application/json' }),
        ...init.headers,
      },
      body: form ? (init.body as FormData) : JSON.stringify(init.body),
      signal: init.signal,
    },
    { credentialed: true }
  );
  return checked(response);
}

async function post(config: ImageConfig, path: string, message: Message): Promise<unknown> {
  return (await send(config, path, message)).json();
}

async function checked(response: Response): Promise<Response> {
  if (!response.ok) {
    throw new Error(`Image API ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }
  return response;
}

/** The address comes from an answer, so it may be any; safeFetch refuses private ones. */
async function download(url: string, signal?: AbortSignal): Promise<Buffer> {
  const response = await safeFetch(url, { signal, timeoutMs: 60_000 });
  if (!response.ok) throw new Error(`Image download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** An image of one megapixel has about this many tokens. */
const IMAGE_TOKENS = { medium: 1100, high: 4200 };

const pixelsOf = (shape: ImageRequest['shape']) =>
  IMAGE_SHAPES[shape].width * IMAGE_SHAPES[shape].height;

interface OpenAIUsage {
  input_tokens?: number;
  input_tokens_details?: { image_tokens?: number; text_tokens?: number };
  output_tokens?: number;
  output_tokens_details?: { image_tokens?: number; text_tokens?: number };
}

const openai: Generator = async (config, { prompt, shape, high, count, signal }, answered) => {
  const { model } = config;
  const { width, height } = IMAGE_SHAPES[shape];
  // OpenAI's own models always answer with the data and refuse `response_format`;
  // other servers answer with an address when they are not asked for the data.
  const own = /^(chatgpt|gpt)-image/.test(model);
  const { data, usage } = (await post(config, '/v1/images/generations', {
    body: {
      model,
      prompt,
      n: count,
      size: `${width}x${height}`,
      ...(own ? { quality: high ? 'high' : 'medium' } : { response_format: 'b64_json' }),
    },
    signal,
  })) as { data?: Array<{ b64_json?: string; url?: string }>; usage?: OpenAIUsage };
  const pictures = usage?.input_tokens_details?.image_tokens ?? 0;
  const written = usage?.output_tokens_details?.text_tokens ?? 0;
  answered(
    usage
      ? {
          textTokens: (usage.input_tokens ?? 0) - pictures,
          imageTokens: pictures,
          outputTextTokens: written,
          outputImageTokens: (usage.output_tokens ?? 0) - written,
        }
      : { images: data?.length, pixels: width * height }
  );
  return Promise.all(
    (data ?? []).map(({ b64_json, url }) =>
      b64_json ? Buffer.from(b64_json, 'base64') : download(url ?? '', signal)
    )
  );
};

const stability: Generator = async (config, { prompt, shape, count, signal }, answered) => {
  const { model } = config;
  if (!/^(core|ultra|sd3)/.test(model)) {
    // An engine of the first version of the API.
    const { artifacts } = (await post(config, `/v1/generation/${model}/text-to-image`, {
      // These engines take only some sizes; the square one is common to all.
      body: {
        text_prompts: [{ text: prompt, weight: 1 }],
        width: 1024,
        height: 1024,
        samples: count,
      },
      signal,
    })) as { artifacts?: Array<{ base64: string }> };
    answered({ images: artifacts?.length });
    return (artifacts ?? []).map(({ base64 }) => Buffer.from(base64, 'base64'));
  }
  // One image per request, so some can fail; the others are paid for.
  const results = await Promise.allSettled(
    Array.from({ length: count }, async () => {
      const form = new FormData();
      form.append('prompt', prompt);
      form.append('aspect_ratio', IMAGE_SHAPES[shape].ratio);
      form.append('output_format', 'png');
      if (model.startsWith('sd3.')) form.append('model', model);
      const response = await send(
        config,
        `/v2beta/stable-image/generate/${model.startsWith('sd3') ? 'sd3' : model}`,
        { headers: { Accept: 'image/*' }, body: form, signal }
      );
      answered({ images: 1 });
      return Buffer.from(await response.arrayBuffer());
    })
  );
  const made = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  const failed = results.find((result) => result.status === 'rejected');
  if (made.length === 0 && failed) throw failed.reason;
  return made;
};

const fal: Generator = async (config, { prompt, shape, count, signal }, answered) => {
  const { width, height } = IMAGE_SHAPES[shape];
  const { images } = (await post(config, `/${config.model}`, {
    auth: 'Key',
    body: { prompt, image_size: { width, height }, num_images: count },
    signal,
  })) as { images?: Array<{ url: string }> };
  answered({ images: images?.length, pixels: width * height });
  return Promise.all((images ?? []).map(({ url }) => download(url, signal)));
};

interface Prediction {
  id: string;
  status?: string;
  error?: string | null;
  output?: string | string[] | null;
}

const REPLICATE_POLLS = 60;

const replicate: Generator = async (config, { prompt, shape, count, signal }, answered) => {
  const { model } = config;
  const input = { prompt, aspect_ratio: IMAGE_SHAPES[shape].ratio, num_outputs: count };
  const headers = { Prefer: 'wait' };
  let prediction = (await (model.includes(':')
    ? post(config, '/v1/predictions', { headers, body: { version: model, input }, signal })
    : post(config, `/v1/models/${model}/predictions`, {
        headers,
        body: { input },
        signal,
      }))) as Prediction;

  // It waits for a minute at most, and answers with what there is until then.
  for (
    let i = 0;
    i < REPLICATE_POLLS && /^(starting|processing)$/.test(prediction.status ?? '');
    i++
  ) {
    await new Promise((done) => setTimeout(done, 2000));
    signal?.throwIfAborted();
    const response = await fetchProviderEndpoint(
      `${config.baseUrl}/v1/predictions/${encodeURIComponent(prediction.id)}`,
      { headers: { Authorization: `Bearer ${config.apiKey}` }, signal },
      { credentialed: true }
    );
    prediction = (await (await checked(response)).json()) as Prediction;
  }
  if (prediction.error) throw new Error(`Replicate: ${prediction.error}`);
  if (/^(starting|processing)$/.test(prediction.status ?? '')) {
    throw new DOMException('Replicate did not finish the image in time', 'TimeoutError');
  }
  const urls = [prediction.output ?? []].flat();
  answered({ images: urls.length, pixels: pixelsOf(shape) });
  return Promise.all(urls.map((url) => download(url, signal)));
};

interface ImageProvider {
  baseUrl: string;
  model: (request: ImageRequest) => string;
  generate: Generator;
  /** The name of a model in the price list, where it is another one. */
  listedAs?: (model: string) => string;
}

const OPENAI_MODEL = 'gpt-image-2.5-sunburst';

export const IMAGE_PROVIDERS: Record<string, ImageProvider> = {
  openai: { baseUrl: 'https://api.openai.com', model: () => OPENAI_MODEL, generate: openai },
  'openai-compatible': { baseUrl: '', model: () => OPENAI_MODEL, generate: openai },
  stability: {
    baseUrl: 'https://api.stability.ai',
    model: ({ high }) => (high ? 'ultra' : 'core'),
    generate: stability,
    listedAs: (model) => (/^(core|ultra)$/.test(model) ? `stable-image-${model}` : model),
  },
  fal: { baseUrl: 'https://fal.run', model: () => 'fal-ai/flux-pro/v1.1', generate: fal },
  replicate: {
    baseUrl: 'https://api.replicate.com',
    model: () => 'black-forest-labs/flux-schnell',
    generate: replicate,
  },
};

export async function generateImages(request: ImageRequest): Promise<Buffer[]> {
  const field = (name: string) => {
    const value = getConfigCenter().getFieldValue('image_generation', name);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const type = field('provider_type');
  const apiKey = field('api_key');
  if (!type || !apiKey) {
    throw new Error(
      'Image generation not configured. Go to Settings → Config Center → Image Generation and set the provider and its API key.'
    );
  }
  const provider = IMAGE_PROVIDERS[type];
  if (!provider) {
    throw new Error(
      `Unknown image provider "${type}". Use ${Object.keys(IMAGE_PROVIDERS).join(', ')}.`
    );
  }
  // The calls add `/v1/...` themselves.
  const baseUrl = (field('base_url') ?? provider.baseUrl).replace(/\/+$/, '').replace(/\/v1$/, '');
  // Without it, the key of this service would go to OpenAI.
  if (!baseUrl) throw new Error('An OpenAI-compatible image API needs a base URL.');

  const model = field('model') ?? provider.model(request);
  const pixels = pixelsOf(request.shape);
  const tokens = IMAGE_TOKENS[request.high ? 'high' : 'medium'] * (pixels / 1024 ** 2);
  const images = await meterMedia(
    {
      baseUrl,
      model,
      listedAs: provider.listedAs?.(model),
      provider: type,
      requestType: 'image',
      expected: {
        images: request.count,
        pixels,
        textTokens: Math.ceil(request.prompt.length / 4),
        outputImageTokens: Math.ceil(tokens * request.count),
      },
    },
    (answered) => provider.generate({ apiKey, baseUrl, model }, request, answered)
  );
  if (images.length === 0) throw new Error('The provider returned no image');
  return images;
}
