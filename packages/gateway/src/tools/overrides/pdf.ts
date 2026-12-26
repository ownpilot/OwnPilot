/** Connects the PDF tools of core with the PDF reader and writer. */

import { stat } from 'node:fs/promises';
import type { ToolRegistry } from '@ownpilot/core/tools';
import { createPdf, type PdfOptions } from '../../services/pdf/create.js';
import { MAX_PDF_BYTES, readPdf, readPdfInfo } from '../../services/pdf/read.js';
import { replaceExecutors, type ExecutorTable } from './executors.js';
import { displayPath, readSource, resolveOutput, save } from './files.js';

/** About 25,000 tokens; the model asks for the next pages when it needs them. */
const MAX_CHARS = 100_000;

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);

export const PDF_EXECUTORS: ExecutorTable = {
  async read_pdf(args, context) {
    const { data } = await readSource(args.path, MAX_PDF_BYTES, context);
    const { nextPage, cut, fieldsCut, ...result } = await readPdf(data, {
      pages: text(args.pages),
      maxChars: MAX_CHARS,
      signal: context.signal,
    });
    const notes = [
      result.text ? '' : 'These pages hold no text. A scanned document is only pictures.',
      cut ? 'The page is too long and was cut.' : '',
      fieldsCut ? 'Not all form fields fit; read fewer pages to see more of them.' : '',
      nextPage ? `There is more: go on with pages "${nextPage}-".` : '',
    ].filter(Boolean);
    return { ...result, ...(notes.length > 0 ? { note: notes.join(' ') } : {}) };
  },

  async create_pdf(args, { workspaceDir }) {
    const content = text(args.content);
    if (!content) throw new Error('content is required');
    if (!text(args.path)) throw new Error('path is required');
    const requested = String(args.path);
    const output = await resolveOutput(
      /\.pdf$/i.test(requested) ? requested : `${requested}.pdf`,
      workspaceDir,
      ''
    );
    const pdf = await createPdf(content, {
      format: (text(args.format) ?? 'markdown') as PdfOptions['format'],
      title: text(args.title),
      author: text(args.author),
      pageSize: (text(args.pageSize)?.toUpperCase() ?? 'A4') as PdfOptions['pageSize'],
    });
    await save(output, pdf, workspaceDir);
    return { path: displayPath(output, workspaceDir), size: pdf.length };
  },

  async get_pdf_info(args, context) {
    const { data, path } = await readSource(args.path, MAX_PDF_BYTES, context);
    return {
      size: data.length,
      fileModified: path ? (await stat(path)).mtime.toISOString() : undefined,
      ...(await readPdfInfo(data)),
    };
  },
};

/** Call it after registerAllTools(), which registers the tools. */
export function registerPdfOverrides(tools: ToolRegistry): void {
  replaceExecutors(tools, PDF_EXECUTORS);
}
