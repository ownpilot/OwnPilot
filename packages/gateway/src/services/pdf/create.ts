/** Writes PDF files from Markdown, HTML or plain text. */

import { existsSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { htmlToText } from '@ownpilot/core/tools';

export interface PdfOptions {
  format?: 'markdown' | 'html' | 'text';
  title?: string;
  author?: string;
  pageSize?: 'A4' | 'LETTER' | 'LEGAL';
}

/**
 * The fonts that every PDF reader has know only the letters of Western Europe,
 * not "ğ" or "ş". So a font of the system goes into the file; Docker has FreeSans.
 */
const FONTS = [
  ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
  [
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  ],
  ...['ttf', 'otf'].flatMap((type) =>
    ['freefont', 'truetype/freefont', 'opentype/freefont'].map((folder) => [
      `/usr/share/fonts/${folder}/FreeSans.${type}`,
      `/usr/share/fonts/${folder}/FreeSansBold.${type}`,
    ])
  ),
  ...['dejavu', 'truetype/dejavu', 'TTF'].map((folder) => [
    `/usr/share/fonts/${folder}/DejaVuSans.ttf`,
    `/usr/share/fonts/${folder}/DejaVuSans-Bold.ttf`,
  ]),
  ...['liberation', 'truetype/liberation', 'liberation-sans'].map((folder) => [
    `/usr/share/fonts/${folder}/LiberationSans-Regular.ttf`,
    `/usr/share/fonts/${folder}/LiberationSans-Bold.ttf`,
  ]),
] as Array<[string, string]>;

/** The characters of the built-in fonts, as far as this file relies on them. */
const WESTERN = /^[\x00-\x7f\xa0-\xff–—‘’“”•…€™]*$/;

function chooseFonts(content: string): [string, string] {
  const found = FONTS.find((pair) => pair.every((path) => existsSync(path)));
  if (found) return found;
  if (WESTERN.test(content)) return ['Helvetica', 'Helvetica-Bold'];
  throw new Error(
    'No font for these letters. Install the DejaVu or Liberation fonts on the computer of the gateway.'
  );
}

const SIZE = 11;
const HEADING_SIZES = [22, 17, 14, 12, 11, 11];

export async function createPdf(content: string, options: PdfOptions = {}): Promise<Buffer> {
  const [regular, bold] = chooseFonts(content);
  const doc = new PDFDocument({
    size: options.pageSize ?? 'A4',
    margin: 56,
    font: regular,
    // A key without a value makes the library fail.
    info: {
      ...(options.title ? { Title: options.title } : {}),
      ...(options.author ? { Author: options.author } : {}),
      Creator: 'OwnPilot',
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.registerFont('regular', regular).registerFont('bold', bold).font('regular').fontSize(SIZE);

  if (options.format === 'text') {
    doc.text(content);
  } else {
    writeMarkdown(doc, options.format === 'html' ? htmlToMarkdown(content) : content);
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

type Doc = InstanceType<typeof PDFDocument>;

function writeMarkdown(doc: Doc, markdown: string): void {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) {
      writeInline(doc, paragraph.join(' '));
      doc.moveDown(0.6);
    }
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)/.exec(line);
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!))
        code.push(lines[i]!);
      // An empty text would be no line at all.
      doc.fontSize(SIZE - 1.5).text(code.join('\n') || ' ', { indent: 12, indentAllLines: true });
      doc.fontSize(SIZE).moveDown(0.6);
    } else if (heading) {
      flush();
      doc
        .font('bold')
        .fontSize(HEADING_SIZES[heading[1]!.length - 1]!)
        .text(plain(heading[2]!));
      doc.font('regular').fontSize(SIZE).moveDown(0.4);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      const { left, right } = doc.page.margins;
      doc
        .moveTo(left, doc.y)
        .lineTo(doc.page.width - right, doc.y)
        .lineWidth(0.5)
        .stroke();
      doc.moveDown(0.6);
    } else if (
      line.includes('|') &&
      /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')
    ) {
      flush();
      const rows = [cells(line)];
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) rows.push(cells(lines[i]!));
      i--;
      writeTable(doc, rows);
    } else if (item) {
      flush();
      const depth = Math.floor(item[1]!.replace(/\t/g, '    ').length / 2);
      const marker = /\d/.test(item[2]!) ? item[2]! : '•';
      const { left } = doc.page.margins;
      const x = left + 8 + depth * 14;
      doc.text(marker, x, doc.y, { lineBreak: false });
      doc.x = x + Math.max(14, doc.widthOfString(marker) + 5);
      writeInline(doc, item[3]!);
      doc.x = left;
      doc.moveDown(0.2);
      if (!/^\s*([-*+]|\d+[.)])\s/.test(lines[i + 1] ?? '')) doc.moveDown(0.4);
    } else if (line.trim() === '') {
      flush();
    } else {
      paragraph.push(line.replace(/^\s*>\s?/, '').trim());
    }
  }
  flush();
}

/** Text in one font after the other, on the same line. */
function writeInline(doc: Doc, text: string): void {
  const parts = text
    .split(/(\*\*(?=\S).+?\*\*|(?<!\w)__(?=\S).+?__(?!\w))/)
    .filter(Boolean)
    .map((part) =>
      /^(\*\*.+\*\*|__.+__)$/s.test(part)
        ? { font: 'bold', text: plain(part.slice(2, -2)) }
        : { font: 'regular', text: plain(part) }
    )
    .filter((part) => part.text !== '');
  if (parts.length === 0) parts.push({ font: 'regular', text: ' ' });
  parts.forEach((part, index) => {
    doc.font(part.font).text(part.text, { continued: index < parts.length - 1 });
  });
  doc.font('regular');
}

function plain(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, label: string, url: string) =>
      !label || label === url ? url : `${label} (${url})`
    )
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(?<![\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])/g, '$1')
    .replace(/(?<!\w)_(?=\S)(.+?)(?<=\S)_(?!\w)/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => plain(cell.trim()));
}

function writeTable(doc: Doc, rows: string[][]): void {
  const columns = Math.max(...rows.map((row) => row.length));
  doc.table({
    defaultStyle: { padding: 4, border: 0.5 },
    data: rows.map((row, rowIndex) =>
      Array.from({ length: columns }, (_, index) => ({
        text: row[index] ?? '',
        font: { src: rowIndex === 0 ? 'bold' : 'regular' },
      }))
    ),
  });
  doc.x = doc.page.margins.left;
  doc.moveDown(0.8);
}

/** What the HTML of a report or a letter uses. */
function htmlToMarkdown(html: string): string {
  // Marks that no text has, because htmlToText joins all white space.
  const LINE = '\u0001';
  const marked = html
    .replace(
      /<(h[1-6])\b[^>]*>/gi,
      (_, tag: string) => `${LINE}${LINE}${'#'.repeat(Number(tag[1]))} `
    )
    .replace(/<li\b[^>]*>/gi, `${LINE}- `)
    .replace(/<hr\b[^>]*>/gi, `${LINE}${LINE}---${LINE}${LINE}`)
    .replace(/<br\b[^>]*>|<\/(tr|li)>/gi, LINE)
    .replace(/<\/?(p|div|section|article|ul|ol|table|h[1-6])\b[^>]*>/gi, `${LINE}${LINE}`)
    .replace(/<\/(td|th)>/gi, '  ')
    .replace(/<(b|strong)\b[^>]*>\s*([^<]+?)\s*<\/\1>/gi, '**$2**');
  return htmlToText(marked)
    .split(LINE)
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}
