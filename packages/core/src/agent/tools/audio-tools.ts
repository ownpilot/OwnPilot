/**
 * Audio tools: what the model sees. The gateway replaces the executors, because
 * it has the speech services and ffmpeg.
 */

import type { ToolDefinition, ToolExecutor } from '../types.js';

const AUDIO = [{ name: 'audio_service' }];

const source = { type: 'string', description: 'Path or URL of the audio file' } as const;
const prompt = {
  type: 'string',
  description: 'Names and special terms that occur in the audio (optional)',
} as const;

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'text_to_speech',
    brief: 'Convert text to spoken audio',
    description: 'Convert text to spoken audio, in the language of the text.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to speak (at most 4096 characters)' },
        voice: {
          type: 'string',
          description:
            'Leave it out for the voice of the settings. OpenAI: alloy, echo, fable, onyx, nova, shimmer. ElevenLabs: the ID of a voice.',
        },
        speed: { type: 'number', description: 'Speech speed (0.25 to 4.0, default: 1.0)' },
        format: {
          type: 'string',
          description: 'Audio format (default: mp3). Some providers have only one.',
          enum: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
        },
        outputPath: { type: 'string', description: 'Path to save the audio file' },
      },
      required: ['text'],
    },
    configRequirements: AUDIO,
  },
  {
    name: 'speech_to_text',
    brief: 'Transcribe audio to text',
    description: 'Transcribe an audio file of up to 25 MB. Split a longer one with split_audio.',
    parameters: {
      type: 'object',
      properties: {
        source,
        language: {
          type: 'string',
          description:
            'Language code (e.g., "en", "es", "tr") for better accuracy. Omit for auto-detection.',
        },
        prompt,
        timestamps: {
          type: 'boolean',
          description: 'Also return when each part was said (default: false)',
        },
      },
      required: ['source'],
    },
    configRequirements: AUDIO,
  },
  {
    name: 'translate_audio',
    brief: 'Translate audio from any language to English',
    description: 'Translate audio from any language to English text',
    parameters: { type: 'object', properties: { source, prompt }, required: ['source'] },
    configRequirements: AUDIO,
  },
  {
    name: 'get_audio_info',
    brief: 'Get audio file duration, format, sample rate',
    description: 'Get information about an audio file (duration, codec, sample rate, tags)',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path to the audio file' } },
      required: ['path'],
    },
  },
  {
    name: 'split_audio',
    brief: 'Split audio into smaller segments',
    description: 'Split an audio file into segments, for example to transcribe a long recording',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Path to the audio file' },
        segmentDuration: {
          type: 'number',
          description: 'Duration of each segment in seconds (default: 600 = 10 minutes)',
        },
        outputDir: { type: 'string', description: 'Directory to save segments' },
        format: {
          type: 'string',
          description: 'Output format (default: that of the source)',
          enum: ['mp3', 'wav', 'ogg'],
        },
      },
      required: ['source'],
    },
  },
];

const needsGateway: ToolExecutor = async () => ({
  content: 'The audio tools are only available in the OwnPilot gateway.',
  isError: true,
});

export const AUDIO_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> =
  DEFINITIONS.map((definition) => ({ definition, executor: needsGateway }));

export const AUDIO_TOOL_NAMES = DEFINITIONS.map((definition) => definition.name);
