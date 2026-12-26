/** Connects the image tools of core with a vision model, an image service and sharp. */

import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { ToolRegistry } from '@ownpilot/core/tools';
import { resolveDefaultProviderAndModel } from '../../services/app-settings.js';
import { generateImages, IMAGE_SHAPES } from '../../services/image-generation.js';
import { fallbackModel } from '../../services/llm/fallback-model.js';
import { connectProvider } from '../../services/provider/connection.js';
import { replaceExecutors, type ExecutorTable } from './executors.js';
import { displayPath, readSource, resolveOutput, save } from './files.js';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Providers refuse larger pictures, or make them smaller themselves. */
const MAX_VISION_BYTES = 3 * 1024 * 1024;
const MAX_VISION_EDGE = 2048;

/** Not at the top: where the native module does not load, only these tools fail. */
const loadSharp = async () => (await import('sharp')).default;

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);

type VisionType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
const VISION_TYPES: Record<string, VisionType> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

/** As every vision model takes it. The name and the address of a file can be wrong. */
async function toVisionImage(data: Buffer): Promise<{ data: string; mediaType: VisionType }> {
  const sharp = await loadSharp();
  const { format } = await sharp(data)
    .metadata()
    .catch(() => {
      throw new Error('The source is not an image that can be read');
    });
  const mediaType = VISION_TYPES[format ?? ''];
  if (mediaType && data.length <= MAX_VISION_BYTES) {
    return { data: data.toString('base64'), mediaType };
  }
  const smaller = await sharp(data)
    .rotate()
    .resize(MAX_VISION_EDGE, MAX_VISION_EDGE, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: 'white' })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { data: smaller.toString('base64'), mediaType: 'image/jpeg' };
}

const DESCRIBE: Record<string, string> = {
  low: 'Briefly describe the main subject of this image in one or two sentences.',
  medium:
    'Describe this image in detail, including the main subjects, setting, colors, and overall composition.',
  high: 'Provide a very detailed description of this image, including all visible elements, their positions, colors, textures, and any notable details.',
};

const TASKS: Record<string, string> = {
  ocr: 'Extract and transcribe all text visible in this image. Format it clearly, preserving the original structure where possible.',
  objects:
    'List all distinct objects visible in this image. For each object, provide its name, approximate position, and any notable characteristics.',
  faces:
    'Describe any faces visible in this image, including expressions, approximate age range, and any distinguishing features. Do not attempt to identify specific individuals.',
  colors:
    'Analyze the color palette of this image. List the dominant colors, their approximate percentages, and describe the overall color mood/tone.',
};

const STYLES: Record<string, string> = {
  artistic: 'artistic painting style, oil painting texture',
  cartoon: 'cartoon style, animated, vibrant colors',
  sketch: 'pencil sketch, hand-drawn, black and white',
  'digital-art': 'digital art, clean lines, modern illustration',
  '3d-render': '3D rendered, realistic lighting, CGI quality',
  anime: 'anime style, Japanese animation, cel-shaded',
  photography: 'professional photography, high resolution, detailed',
};

export const IMAGE_EXECUTORS: ExecutorTable = {
  async analyze_image(args, context) {
    const question = text(args.question);
    if (args.task === 'custom' && !question) throw new Error('The task "custom" needs a question');
    const prompt =
      question ??
      TASKS[String(args.task)] ??
      DESCRIBE[String(args.detailLevel)] ??
      DESCRIBE.medium!;

    const inline = /^data:image\/[\w.+-]+;base64,/.exec(String(args.source));
    const source = inline
      ? Buffer.from(String(args.source).slice(inline[0].length), 'base64')
      : (await readSource(args.source, MAX_IMAGE_BYTES, context)).data;
    const image = await toVisionImage(source);

    const { provider: id, model } = await resolveDefaultProviderAndModel('default', 'default');
    if (!id) throw new Error('No AI provider configured. Set one up in Settings.');
    const provider = await connectProvider(id);
    if (!provider) throw new Error(`API key not configured for provider: ${id}`);
    const result = await provider.complete({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image', ...image },
          ],
        },
      ],
      model: { model: model ?? fallbackModel(id), maxTokens: Number(args.maxTokens) || 2048 },
    });
    if (!result.ok) throw new Error(`Vision API error: ${result.error.message}`);
    return { analysis: result.value.content };
  },

  async generate_image(args, { workspaceDir, signal }) {
    const wish = text(args.prompt);
    if (!wish) throw new Error('Prompt is required for image generation');
    if (wish.length > 4000) throw new Error('Prompt too long. Maximum 4000 characters.');
    const style = STYLES[String(args.style)];
    const shape = shapeOf(args.size);
    const sharp = await loadSharp();
    // Before the image is made: it costs money.
    const target = await resolveOutput(
      args.outputPath,
      workspaceDir,
      join('generated_images', `image_${Date.now()}`)
    );

    const wanted = extname(target).slice(1).toLowerCase();
    if (wanted && !OUTPUT_FORMATS.has(wanted)) throw unsupported(wanted);

    const images = await generateImages({
      prompt: style ? `${wish}, ${style}` : wish,
      shape,
      high: args.quality === 'high' || args.quality === 'hd',
      count: Math.min(Math.max(Math.trunc(Number(args.n)) || 1, 1), 4),
      signal,
    });

    const paths: string[] = [];
    for (const [index, image] of images.entries()) {
      // Each provider sends the format that it likes.
      const { format } = await sharp(image).metadata();
      const actual = format === 'jpeg' ? 'jpg' : format;
      const converts = wanted && wanted !== actual && wanted !== format;
      const data = converts ? await convert(image, wanted) : image;
      const base = wanted ? target.slice(0, -wanted.length - 1) : target;
      const path = `${base}${images.length > 1 ? `_${index + 1}` : ''}.${wanted || actual}`;
      await save(path, data, workspaceDir);
      paths.push(displayPath(path, workspaceDir));
    }
    return {
      output: paths[0],
      ...(paths.length > 1 ? { images: paths } : {}),
      markdown: paths.map((path) => `![Generated image](${path})`).join('\n'),
    };
  },

  async resize_image(args, { workspaceDir }) {
    const width = dimension(args.width, 'width');
    const height = dimension(args.height, 'height');
    if (!width && !height) throw new Error('At least one of width or height is required');
    // A path only: the result is stored beside it.
    if (/^(https?|data):/i.test(String(args.source))) throw new Error('source must be a file path');
    const source = await resolveOutput(args.source, workspaceDir, '');
    const input = await readFile(source).catch(() => {
      throw new Error(`File not found: ${String(args.source)}`);
    });
    const extension = extname(source);
    const output = await resolveOutput(
      args.outputPath,
      workspaceDir,
      join(dirname(source), `${basename(source, extension)}_resized${extension}`)
    );
    const quality = Math.min(Math.max(Math.trunc(Number(args.quality)) || 90, 1), 100);

    const image = await convert(input, extname(output).slice(1).toLowerCase(), {
      width,
      height,
      quality,
      fit: args.maintainAspectRatio === false ? 'fill' : 'inside',
    });
    await save(output, image, workspaceDir);
    const sharp = await loadSharp();
    const [before, after] = await Promise.all([sharp(input).metadata(), sharp(image).metadata()]);
    return {
      output: displayPath(output, workspaceDir),
      originalSize: `${before.width}x${before.height}`,
      newSize: `${after.width}x${after.height}`,
      bytes: image.length,
    };
  },
};

/** Workflows of earlier versions hold sizes such as 1024x1792. */
function shapeOf(size: unknown): keyof typeof IMAGE_SHAPES {
  const [, width, height] = /^(\d+)x(\d+)$/.exec(String(size)) ?? [];
  if (width && height) {
    const difference = Number(width) - Number(height);
    return difference === 0 ? 'square' : difference > 0 ? 'landscape' : 'portrait';
  }
  const shape = String(size ?? 'square');
  if (!Object.hasOwn(IMAGE_SHAPES, shape)) {
    throw new Error(`size must be one of ${Object.keys(IMAGE_SHAPES).join(', ')}`);
  }
  return shape as keyof typeof IMAGE_SHAPES;
}

const OUTPUT_FORMATS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const unsupported = (extension: string) =>
  new Error(`Unsupported image format: ${extension || 'none'}. Use jpg, png, webp or gif`);

function dimension(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const pixels = Number(value);
  if (!Number.isInteger(pixels) || pixels < 1 || pixels > 16_384) {
    throw new Error(`${name} must be a whole number from 1 to 16384`);
  }
  return pixels;
}

async function convert(
  input: Buffer,
  extension: string,
  options?: { width?: number; height?: number; quality: number; fit: 'fill' | 'inside' }
): Promise<Buffer> {
  const sharp = await loadSharp();
  const { quality = 90, ...size } = options ?? {};
  // rotate(): the direction of a photo is in its metadata, which is not kept.
  const image = sharp(input).rotate();
  if (options) image.resize(size);
  switch (extension) {
    case 'jpg':
    case 'jpeg':
      return image.flatten({ background: 'white' }).jpeg({ quality }).toBuffer();
    case 'webp':
      return image.webp({ quality }).toBuffer();
    case 'png':
      return image.png().toBuffer();
    case 'gif':
      return image.gif().toBuffer();
    default:
      throw unsupported(extension);
  }
}

/** Call it after registerAllTools(), which registers the tools. */
export function registerImageOverrides(tools: ToolRegistry): void {
  replaceExecutors(tools, IMAGE_EXECUTORS);
}
