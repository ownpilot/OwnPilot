/** Creates images with the service that the owner chose in the Config Center. */

import { getConfigCenter } from '@ownpilot/core/services';
import { safeFetch } from '../utils/safe-fetch.js';
import { fetchProviderEndpoint } from './provider/media-fetch.js';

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
  model?: string;
}

type Generator = (config: ImageConfig, request: ImageRequest) => Promise<Buffer[]>;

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

const openai: Generator = async (config, { prompt, shape, high, count, signal }) => {
  const model = config.model ?? 'gpt-image-2.5-sunburst';
  const { width, height } = IMAGE_SHAPES[shape];
  // OpenAI's own models always answer with the data and refuse `response_format`;
  // other servers answer with an address when they are not asked for the data.
  const own = /^(chatgpt|gpt)-image/.test(model);
  const { data } = (await post(config, '/v1/images/generations', {
    body: {
      model,
      prompt,
      n: count,
      size: `${width}x${height}`,
      ...(own ? { quality: high ? 'high' : 'medium' } : { response_format: 'b64_json' }),
    },
    signal,
  })) as { data?: Array<{ b64_json?: string; url?: string }> };
  return Promise.all(
    (data ?? []).map(({ b64_json, url }) =>
      b64_json ? Buffer.from(b64_json, 'base64') : download(url ?? '', signal)
    )
  );
};

const stability: Generator = async (config, { prompt, shape, high, count, signal }) => {
  const model = config.model ?? (high ? 'ultra' : 'core');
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
    return (artifacts ?? []).map(({ base64 }) => Buffer.from(base64, 'base64'));
  }
  // One image per request.
  return Promise.all(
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
      return Buffer.from(await response.arrayBuffer());
    })
  );
};

const fal: Generator = async (config, { prompt, shape, count, signal }) => {
  const { width, height } = IMAGE_SHAPES[shape];
  const { images } = (await post(config, `/${config.model ?? 'fal-ai/flux-pro/v1.1'}`, {
    auth: 'Key',
    body: { prompt, image_size: { width, height }, num_images: count },
    signal,
  })) as { images?: Array<{ url: string }> };
  return Promise.all((images ?? []).map(({ url }) => download(url, signal)));
};

interface Prediction {
  id: string;
  status?: string;
  error?: string | null;
  output?: string | string[] | null;
}

const REPLICATE_POLLS = 60;

const replicate: Generator = async (config, { prompt, shape, count, signal }) => {
  const model = config.model ?? 'black-forest-labs/flux-schnell';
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
  return Promise.all([prediction.output ?? []].flat().map((url) => download(url, signal)));
};

const PROVIDERS: Record<string, { baseUrl: string; generate: Generator }> = {
  openai: { baseUrl: 'https://api.openai.com', generate: openai },
  'openai-compatible': { baseUrl: '', generate: openai },
  stability: { baseUrl: 'https://api.stability.ai', generate: stability },
  fal: { baseUrl: 'https://fal.run', generate: fal },
  replicate: { baseUrl: 'https://api.replicate.com', generate: replicate },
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
  const provider = PROVIDERS[type];
  if (!provider) {
    throw new Error(`Unknown image provider "${type}". Use ${Object.keys(PROVIDERS).join(', ')}.`);
  }
  // The calls add `/v1/...` themselves.
  const baseUrl = (field('base_url') ?? provider.baseUrl).replace(/\/+$/, '').replace(/\/v1$/, '');
  // Without it, the key of this service would go to OpenAI.
  if (!baseUrl) throw new Error('An OpenAI-compatible image API needs a base URL.');

  const images = await provider.generate({ apiKey, baseUrl, model: field('model') }, request);
  if (images.length === 0) throw new Error('The provider returned no image');
  return images;
}
