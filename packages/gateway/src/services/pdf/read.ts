/** Reads the text of PDF files. */

import { extractFormFields, extractText, getDocumentProxy, getMeta } from 'unpdf';

export const MAX_PDF_BYTES = 50 * 1024 * 1024;

type Document = Awaited<ReturnType<typeof getDocumentProxy>>;

async function withDocument<T>(data: Uint8Array, work: (pdf: Document) => Promise<T>): Promise<T> {
  let pdf: Document;
  try {
    // A copy: the reader takes the bytes away from their owner.
    pdf = await getDocumentProxy(new Uint8Array(data));
  } catch (error) {
    const name = (error as Error).name;
    if (name === 'PasswordException') throw new Error('The PDF is protected with a password');
    throw new Error(`The file is not a PDF that can be read: ${(error as Error).message}`);
  }
  try {
    return await work(pdf);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export interface PdfText {
  pageCount: number;
  text: string;
  /** What the text field of a form holds is not in the text of the page. */
  formFields?: Record<string, string>;
  /** There were more fields than fit. */
  fieldsCut?: boolean;
  /** The first page that did not fit. */
  nextPage?: number;
  /** A page was longer than all that fits. */
  cut?: boolean;
}

/** `pages`: "3", "2-5", "1,4,7-9" or "all". */
export function parsePages(pages: string | undefined, pageCount: number): number[] {
  const all = Array.from({ length: pageCount }, (_, index) => index + 1);
  if (!pages || /^\s*all\s*$/i.test(pages)) return all;
  const wanted = pages.split(',').map((part) => {
    const match = /^\s*(\d+)\s*(?:-\s*(\d*)\s*)?$/.exec(part);
    if (!match) throw new Error(`pages is not a page range: "${pages}"`);
    const first = Number(match[1]);
    // "5-" goes on to the end.
    const last = match[2] === undefined ? first : Number(match[2]) || pageCount;
    return [first, last] as const;
  });
  const found = all.filter((page) => wanted.some(([first, last]) => page >= first && page <= last));
  if (found.length === 0) throw new Error(`The PDF has ${pageCount} pages, none of "${pages}"`);
  return found;
}

export async function readPdf(
  data: Uint8Array,
  { pages, maxChars, signal }: { pages?: string; maxChars: number; signal?: AbortSignal }
): Promise<PdfText> {
  return withDocument(data, async (pdf) => {
    const wanted = parsePages(pages, pdf.numPages);
    const several = pdf.numPages > 1;
    const result: PdfText = { pageCount: pdf.numPages, text: '' };
    // One at a time: a book must not be read to the end for its first pages.
    for (const page of wanted) {
      signal?.throwIfAborted();
      const { text } = await extractText(pdf, { pages: [page], mergePages: true });
      if (!text.trim()) continue;
      const block = `${result.text && '\n\n'}${several ? `[Page ${page}]\n` : ''}${text.trim()}`;
      if (result.text.length + block.length > maxChars) {
        if (result.text) {
          result.nextPage = page;
        } else {
          result.text = block.slice(0, maxChars);
          result.cut = true;
          const next = wanted.find((other) => other > page);
          if (next) result.nextPage = next;
        }
        break;
      }
      result.text += block;
    }

    signal?.throwIfAborted();
    const fields: Array<[string, string]> = [];
    let space = maxChars - result.text.length;
    for (const { name, value } of await extractFormFields(pdf)) {
      if (!value || value === 'Off') continue;
      space -= name.length + value.length;
      if (space < 0) {
        result.fieldsCut = true;
        break;
      }
      fields.push([name, value]);
    }
    if (fields.length > 0) result.formFields = Object.fromEntries(fields);
    return result;
  });
}

export async function readPdfInfo(data: Uint8Array) {
  return withDocument(data, async (pdf) => {
    const { info } = await getMeta(pdf, { parseDates: true });
    const { Title, Author, Subject, Creator, CreationDate, ModDate } = info;
    return {
      pageCount: pdf.numPages,
      title: Title || undefined,
      author: Author || undefined,
      subject: Subject || undefined,
      creator: Creator || undefined,
      created: CreationDate || undefined,
      modified: ModDate || undefined,
    };
  });
}
