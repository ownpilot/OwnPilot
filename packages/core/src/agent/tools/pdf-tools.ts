/**
 * PDF tools: what the model sees. The gateway replaces the executors, because
 * it has the PDF libraries.
 */

import type { ToolDefinition, ToolExecutor } from '../types.js';

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'read_pdf',
    brief: 'Extract text from a PDF file',
    description:
      'Read the text of a PDF file and the values in its form fields. A long document comes in parts: the result names the page to go on with.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path or URL of the PDF file' },
        pages: {
          type: 'string',
          description: 'Pages to read, e.g. "3", "1-5", "1,3,8-" (default: all)',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'create_pdf',
    brief: 'Create a PDF from markdown, HTML or text',
    description:
      'Create a PDF document. Markdown gives headings, lists, tables, bold text and code blocks. From HTML the structure is taken, not the style.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Output path for the PDF file' },
        content: { type: 'string', description: 'Content of the document' },
        format: {
          type: 'string',
          description: 'Format of the content (default: markdown)',
          enum: ['markdown', 'html', 'text'],
        },
        title: { type: 'string', description: 'Title in the properties of the document' },
        author: { type: 'string', description: 'Author in the properties of the document' },
        pageSize: {
          type: 'string',
          description: 'Page size (default: A4)',
          enum: ['A4', 'Letter', 'Legal'],
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'get_pdf_info',
    brief: 'Get PDF page count, title, author metadata',
    description: 'Get the page count, title, author and dates of a PDF file without its text.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path or URL of the PDF file' } },
      required: ['path'],
    },
  },
];

const needsGateway: ToolExecutor = async () => ({
  content: 'The PDF tools are only available in the OwnPilot gateway.',
  isError: true,
});

export const PDF_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> =
  DEFINITIONS.map((definition) => ({ definition, executor: needsGateway }));

export const PDF_TOOL_NAMES = DEFINITIONS.map((definition) => definition.name);
