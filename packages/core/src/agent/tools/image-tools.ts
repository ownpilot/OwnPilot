/**
 * Image tools: what the model sees. The gateway replaces the executors, because
 * it has the providers and the image library.
 */

import type { ToolDefinition, ToolExecutor } from '../types.js';

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'analyze_image',
    brief: 'Describe, OCR, or answer questions about an image',
    description:
      'Look at an image with the vision model: describe it, extract its text (OCR), detect objects, or answer a question about it.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'File path or URL of the image' },
        question: {
          type: 'string',
          description: 'What you want to know about the image. Takes the place of task.',
        },
        task: {
          type: 'string',
          description: 'What to do without a question (default: describe)',
          enum: ['describe', 'ocr', 'objects', 'faces', 'colors', 'custom'],
        },
        detailLevel: {
          type: 'string',
          description: 'How long a description should be (default: medium)',
          enum: ['low', 'medium', 'high'],
        },
        maxTokens: { type: 'number', description: 'Maximum response tokens (default: 2048)' },
      },
      required: ['source'],
    },
  },
  {
    name: 'generate_image',
    brief: 'Generate an image from a text description',
    description:
      'Generate an image from a text description. Show it to the user with the markdown of the result.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed description of the image to generate' },
        style: {
          type: 'string',
          description: 'Art style for the image',
          enum: [
            'realistic',
            'artistic',
            'cartoon',
            'sketch',
            'digital-art',
            '3d-render',
            'anime',
            'photography',
          ],
        },
        size: {
          type: 'string',
          description: 'Shape of the image (default: square)',
          enum: ['square', 'portrait', 'landscape'],
        },
        quality: {
          type: 'string',
          description: 'High quality takes longer and costs more (default: standard)',
          enum: ['standard', 'high'],
        },
        outputPath: {
          type: 'string',
          description: 'Path to save the image, as png, jpg, webp or gif (optional)',
        },
        n: { type: 'number', description: 'Number of images to generate (1-4)' },
      },
      required: ['prompt'],
    },
    configRequirements: [{ name: 'image_generation' }],
  },
  {
    name: 'resize_image',
    brief: 'Resize an image or convert its format',
    description:
      'Resize an image to fit into a width and height. The extension of outputPath decides the format.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Path to the source image' },
        width: { type: 'number', description: 'Target width in pixels' },
        height: { type: 'number', description: 'Target height in pixels' },
        maintainAspectRatio: {
          type: 'boolean',
          description: 'Maintain original aspect ratio (default: true)',
        },
        outputPath: {
          type: 'string',
          description: 'Path to save the result (default: beside the source, with _resized)',
        },
        quality: {
          type: 'number',
          description: 'Quality for JPEG and WebP (1-100, default: 90)',
        },
      },
      required: ['source'],
    },
  },
];

const needsGateway: ToolExecutor = async () => ({
  content: 'The image tools are only available in the OwnPilot gateway.',
  isError: true,
});

export const IMAGE_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> =
  DEFINITIONS.map((definition) => ({ definition, executor: needsGateway }));

export const IMAGE_TOOL_NAMES = DEFINITIONS.map((definition) => definition.name);
