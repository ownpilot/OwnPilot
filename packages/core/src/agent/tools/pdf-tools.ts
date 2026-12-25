/**
 * PDF Tools
 * Read and create PDF documents
 */

import type { ToolContext, ToolDefinition, ToolExecutor, ToolExecutionResult } from '../tools.js';
import { tryImport } from './module-resolver.js';
import { isPathAllowedAsync, resolveFilePath } from './file-system.js';

/** Return type of the pdf-parse library (dynamically imported, no type declarations) */
interface PdfParseResult {
  text: string;
  numpages: number;
  info?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** Accepts ArrayBuffer (browser) or Uint8Array/Buffer (Node.js fs.readFile) */
type PdfParseBuffer = ArrayBuffer | Uint8Array;

/** Short-circuit when the caller's AbortSignal has fired */
function cancelledResult(context: ToolContext | undefined): ToolExecutionResult | null {
  if (context?.signal?.aborted) {
    return { content: { error: 'Tool execution cancelled' }, isError: true };
  }
  return null;
}

// ============================================================================
// READ PDF TOOL
// ============================================================================

export const readPdfTool: ToolDefinition = {
  name: 'read_pdf',
  brief: 'Extract text from a PDF file',
  description:
    'Extract text content from a PDF file. Supports multi-page PDFs with page selection.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Path to the PDF file',
      },
      pages: {
        type: 'string',
        description: 'Page range to extract (e.g., "1-5", "1,3,5", "all"). Default: "all"',
      },
      extractImages: {
        type: 'boolean',
        description: 'Whether to extract image descriptions (requires Vision API)',
      },
      extractTables: {
        type: 'boolean',
        description: 'Attempt to extract tables as structured data',
      },
    },
    required: ['path'],
  },
};

export const readPdfExecutor: ToolExecutor = async (
  params,
  context
): Promise<ToolExecutionResult> => {
  const cancelled = cancelledResult(context);
  if (cancelled) return cancelled;

  const rawPath = params.path as string;
  const pages = (params.pages as string) || 'all';
  const extractTables = params.extractTables === true;

  // Confine to the workspace sandbox, same as the file-system tools.
  const filePath = resolveFilePath(rawPath, context.workspaceDir);
  if (!(await isPathAllowedAsync(filePath, context.workspaceDir))) {
    return { content: { error: `Access denied to path: ${rawPath}` }, isError: true };
  }

  try {
    // Dynamic import for PDF parsing
    const fs = await import('node:fs/promises');

    // Check if file exists
    try {
      await fs.access(filePath);
    } catch {
      return {
        content: { error: `PDF file not found: ${rawPath}` },
        isError: true,
      };
    }

    const fileBuffer = await fs.readFile(filePath);

    // Use pdf-parse library if available, otherwise basic extraction
    let pdfParse:
      ((buffer: PdfParseBuffer, options?: { max: number }) => Promise<PdfParseResult>) | null =
      null;
    try {
      pdfParse =
        (
          (await tryImport('pdf-parse')) as {
            default?: (
              buffer: PdfParseBuffer,
              options?: { max: number }
            ) => Promise<PdfParseResult>;
          }
        )?.default ?? null;
    } catch {
      // pdf-parse not installed, use basic extraction
    }

    if (pdfParse) {
      const data = await pdfParse(fileBuffer);

      const result: Record<string, unknown> = {
        text: data.text,
        pageCount: data.numpages,
        info: data.info,
        metadata: data.metadata,
      };

      // Note: pdf-parse extracts all text as one block without per-page offsets.
      // Page-range filtering is not supported; the full text is returned regardless.
      if (pages !== 'all' && data.text) {
        result.note = `Page filtering (${pages}) is not supported by the pdf-parse library — full text returned.`;
      }

      if (extractTables) {
        // Basic table extraction using heuristics
        result.tables = extractTablesFromText(data.text);
      }

      return { content: result, isError: false };
    }

    // Fallback: Return file info only
    const stats = await fs.stat(filePath);
    return {
      content: {
        warning: 'pdf-parse library not installed. Install with: pnpm add pdf-parse',
        path: filePath,
        size: stats.size,
        modified: stats.mtime.toISOString(),
      },
      isError: false,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      content: { error: `Failed to read PDF: ${err.message}` },
      isError: true,
    };
  }
};

/**
 * Basic table extraction from text
 */
function extractTablesFromText(text: string): Array<{ rows: string[][] }> {
  const tables: Array<{ rows: string[][] }> = [];
  const lines = text.split('\n');

  let currentTable: string[][] = [];
  let inTable = false;

  for (const line of lines) {
    // Detect table-like patterns (multiple whitespace-separated columns)
    const columns = line.split(/\s{2,}/).filter((c) => c.trim());

    if (columns.length >= 2) {
      if (!inTable) {
        inTable = true;
        currentTable = [];
      }
      currentTable.push(columns);
    } else if (inTable) {
      if (currentTable.length >= 2) {
        tables.push({ rows: currentTable });
      }
      currentTable = [];
      inTable = false;
    }
  }

  // Don't forget the last table
  if (inTable && currentTable.length >= 2) {
    tables.push({ rows: currentTable });
  }

  return tables;
}

// ============================================================================
// CREATE PDF TOOL
// ============================================================================

export const createPdfTool: ToolDefinition = {
  name: 'create_pdf',
  brief: 'Create a PDF from text, HTML, or markdown',
  description: 'Create a PDF document from text, HTML, or markdown content',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Output path for the PDF file',
      },
      content: {
        type: 'string',
        description: 'Text content for the PDF',
      },
      format: {
        type: 'string',
        description: 'Content format: "text", "html", or "markdown"',
        enum: ['text', 'html', 'markdown'],
      },
      title: {
        type: 'string',
        description: 'PDF document title',
      },
      author: {
        type: 'string',
        description: 'PDF document author',
      },
      pageSize: {
        type: 'string',
        description: 'Page size: "A4", "Letter", "Legal"',
        enum: ['A4', 'Letter', 'Legal'],
      },
      margins: {
        type: 'object',
        description: 'Page margins in points {top, right, bottom, left}',
      },
    },
    required: ['path', 'content'],
  },
};

export const createPdfExecutor: ToolExecutor = async (
  params,
  context
): Promise<ToolExecutionResult> => {
  const cancelled = cancelledResult(context);
  if (cancelled) return cancelled;

  const rawOutputPath = params.path as string;
  const content = params.content as string;
  const format = (params.format as string) || 'text';
  const title = params.title as string | undefined;
  const author = params.author as string | undefined;
  const pageSize = (params.pageSize as string) || 'A4';

  // Confine writes to the workspace sandbox, same as the file-system tools.
  const outputPath = resolveFilePath(rawOutputPath, context.workspaceDir);
  if (!(await isPathAllowedAsync(outputPath, context.workspaceDir))) {
    return { content: { error: `Access denied to path: ${rawOutputPath}` }, isError: true };
  }

  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    // Ensure output directory exists
    const dir = path.dirname(outputPath);
    await fs.mkdir(dir, { recursive: true });

    interface PDFKitDocument {
      on(event: 'data', listener: (chunk: Buffer) => void): this;
      on(event: 'end', listener: () => void): this;
      fontSize(size: number): this;
      text(content: string, options?: { align?: 'left' | 'center' | 'right' | 'justify' }): this;
      end(): void;
    }

    type PDFKitConstructor = new (options: {
      size: 'A4' | 'LETTER' | 'LEGAL';
      info: { Title?: string; Author?: string; Creator: string };
    }) => PDFKitDocument;
    type PDFKitImport = { default?: PDFKitConstructor } | PDFKitConstructor | null;

    // Try to use pdfkit if available
    let PDFDocument: PDFKitConstructor | null = null;
    try {
      const imported = (await tryImport('pdfkit')) as PDFKitImport;
      PDFDocument = typeof imported === 'function' ? imported : (imported?.default ?? null);
    } catch {
      // pdfkit not installed
    }

    if (PDFDocument) {
      const doc = new PDFDocument({
        size: pageSize as 'A4' | 'LETTER' | 'LEGAL',
        info: {
          Title: title,
          Author: author,
          Creator: 'OwnPilot',
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));

      // Process content based on format
      if (format === 'markdown') {
        // Basic markdown to text conversion
        const processedContent = convertMarkdownToText(content);
        doc.fontSize(12).text(processedContent, { align: 'left' });
      } else if (format === 'html') {
        // Strip HTML tags for basic support
        const textContent = content.replace(/<[^>]+>/g, '');
        doc.fontSize(12).text(textContent, { align: 'left' });
      } else {
        doc.fontSize(12).text(content, { align: 'left' });
      }

      doc.end();

      // Wait for PDF generation to complete
      await new Promise<void>((resolve) => {
        doc.on('end', resolve);
      });

      const pdfBuffer = Buffer.concat(chunks);
      await fs.writeFile(outputPath, pdfBuffer);

      return {
        content: {
          success: true,
          path: outputPath,
          size: pdfBuffer.length,
          pageSize,
          title,
          author,
        },
        isError: false,
      };
    }

    // Fallback: Create a simple text file with .pdf extension
    // (Not a real PDF, but indicates the library is missing)
    return {
      content: {
        error: 'pdfkit library not installed. Install with: pnpm add pdfkit',
        suggestion: 'Run: pnpm add pdfkit @types/pdfkit',
      },
      isError: true,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      content: { error: `Failed to create PDF: ${err.message}` },
      isError: true,
    };
  }
};

/**
 * Basic markdown to text conversion
 */
function convertMarkdownToText(markdown: string): string {
  let text = markdown;

  // Headers
  text = text.replace(/^#{1,6}\s+(.+)$/gm, '\n$1\n');

  // Bold (an underscore pair only counts at a word boundary, so snake_case survives)
  text = text.replace(/\*\*(.+?)\*\*/g, '$1');
  text = text.replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/g, '$1');

  // Italic (delimiters must hug the emphasized text: "2 * 3 * 4" is arithmetic, not emphasis)
  text = text.replace(/\*(?=\S)(.+?)(?<=\S)\*/g, '$1');
  text = text.replace(/(?<!\w)_(?=\S)(.+?)(?<=\S)_(?!\w)/g, '$1');

  // Links
  text = text.replace(/\[(.+?)\]\((.+?)\)/g, '$1 ($2)');

  // Lists
  text = text.replace(/^\s*[-*+]\s+/gm, '• ');
  text = text.replace(/^\s*\d+\.\s+/gm, '  ');

  // Code blocks
  text = text.replace(/```[\s\S]*?```/g, (match) => {
    return match.replace(/```\w*\n?/g, '').trim();
  });

  // Inline code
  text = text.replace(/`(.+?)`/g, '$1');

  // Blockquotes
  text = text.replace(/^>\s+/gm, '  ');

  // Horizontal rules
  text = text.replace(/^[-*_]{3,}$/gm, '\n---\n');

  return text;
}

// ============================================================================
// PDF INFO TOOL
// ============================================================================

export const pdfInfoTool: ToolDefinition = {
  name: 'get_pdf_info',
  brief: 'Get PDF page count, title, author metadata',
  description:
    'Get metadata and information about a PDF file without reading its full content. Returns file size, page count, title, author, and other document properties.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Path to the PDF file',
      },
    },
    required: ['path'],
  },
};

export const pdfInfoExecutor: ToolExecutor = async (
  params,
  context
): Promise<ToolExecutionResult> => {
  const rawPath = params.path as string;

  // Confine to the workspace sandbox, same as the file-system tools.
  const pdfPath = resolveFilePath(rawPath, context.workspaceDir);
  if (!(await isPathAllowedAsync(pdfPath, context.workspaceDir))) {
    return { content: { error: `Access denied to path: ${rawPath}` }, isError: true };
  }

  try {
    const fs = await import('node:fs/promises');

    // Check if file exists
    const stats = await fs.stat(pdfPath);

    const fileBuffer = await fs.readFile(pdfPath);

    // Try to use pdf-parse for metadata
    let pdfParse:
      ((buffer: PdfParseBuffer, options?: { max: number }) => Promise<PdfParseResult>) | null =
      null;
    try {
      const imported = await tryImport('pdf-parse');
      pdfParse =
        (
          imported as {
            default?: (
              buffer: PdfParseBuffer,
              options?: { max: number }
            ) => Promise<PdfParseResult>;
          }
        )?.default ?? null;
    } catch {
      // pdf-parse not installed
    }

    if (pdfParse) {
      const data = await pdfParse(fileBuffer, { max: 1 }); // Only parse first page for speed

      return {
        content: {
          path: pdfPath,
          size: stats.size,
          modified: stats.mtime.toISOString(),
          pageCount: data.numpages,
          info: data.info,
          metadata: data.metadata,
        },
        isError: false,
      };
    }

    // Basic info without pdf-parse
    return {
      content: {
        path: pdfPath,
        size: stats.size,
        modified: stats.mtime.toISOString(),
        warning: 'Install pdf-parse for full PDF metadata: pnpm add pdf-parse',
      },
      isError: false,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      content: { error: `Failed to get PDF info: ${err.message}` },
      isError: true,
    };
  }
};

// ============================================================================
// EXPORT ALL PDF TOOLS
// ============================================================================

export const PDF_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> = [
  { definition: readPdfTool, executor: readPdfExecutor },
  { definition: createPdfTool, executor: createPdfExecutor },
  { definition: pdfInfoTool, executor: pdfInfoExecutor },
];

export const PDF_TOOL_NAMES = PDF_TOOLS.map((t) => t.definition.name);
