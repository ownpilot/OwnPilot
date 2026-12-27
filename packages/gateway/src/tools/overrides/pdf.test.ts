/** The PDF tools with real files. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PDF_TOOLS, ToolRegistry, registerAllTools } from '@ownpilot/core/tools';
import { parsePages, readPdf } from '../../services/pdf/read.js';
import { PDF_EXECUTORS, registerPdfOverrides } from './pdf.js';

let workspace: string;
let tools: ToolRegistry;

const run = async (name: string, args: Record<string, unknown>) => {
  const { content, isError } = await tools
    .get(name)!
    .executor(args, { workspaceDir: workspace } as never);
  return { ...(content as Record<string, any>), isError };
};

async function book(pages: string[], options: object = {}): Promise<Buffer> {
  const doc = new PDFDocument({ autoFirstPage: false, ...options });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise((finished) => doc.on('end', finished));
  for (const page of pages) doc.addPage().text(page || ' ');
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'pdf-tools-'));
  tools = new ToolRegistry();
  registerAllTools(tools);
  registerPdfOverrides(tools);
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

it('has an executor for each tool that the model sees', () => {
  expect(Object.keys(PDF_EXECUTORS).sort()).toEqual(
    PDF_TOOLS.map((tool) => tool.definition.name).sort()
  );
});

it.each([' https:a.pdf', 'https:/../a.pdf', 'HTTP:a.pdf'])(
  'takes %s for a web address, as the permission check does, and not for a file',
  async (path) => {
    await writeFile(join(workspace, 'a.pdf'), await book(['secret']));
    const result = await run('read_pdf', { path });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/secret|File not found|Access denied to path/);
  }
);

describe('create_pdf', () => {
  it('writes Markdown with Turkish letters, and read_pdf reads them', async () => {
    const content = [
      '# Şubat Raporu',
      'İyi günler **ığüşöç ĞİŞÖÇÜ**, 2 * 3 * 4 = 24',
      '',
      '- ilk',
      '- [site](https://a.test)',
      '',
      '| Ad | Tutar |',
      '|---|---:|',
      '| Çiğdem | 5 |',
      '',
      '```',
      'a_b_c = 1',
      '```',
    ].join('\n');
    const made = await run('create_pdf', { path: 'out/rapor', content, title: 'Şubat' });
    expect(made).toMatchObject({ isError: false, path: 'out/rapor.pdf' });
    expect((await run('read_pdf', { path: made.path })).text.split('\n')).toEqual([
      'Şubat Raporu',
      'İyi günler ığüşöç ĞİŞÖÇÜ, 2 * 3 * 4 = 24',
      '• ilk',
      '• site (https://a.test)',
      'Ad Tutar',
      'Çiğdem 5',
      'a_b_c = 1',
    ]);
    expect(await run('get_pdf_info', { path: made.path })).toMatchObject({
      pageCount: 1,
      title: 'Şubat',
      creator: 'OwnPilot',
    });
  });

  it('takes the structure of HTML, and leaves plain text as it is', async () => {
    const html = '<h2>Bir &amp; iki</h2><p>a <b>b</b><br>c</p><ul><li>x</li></ul>';
    await run('create_pdf', { path: 'a.pdf', content: html, format: 'html' });
    expect((await run('read_pdf', { path: 'a.pdf' })).text).toBe('Bir & iki\na b c\n• x');
    await run('create_pdf', { path: 'b.pdf', content: '# not **bold**', format: 'text' });
    expect((await run('read_pdf', { path: 'b.pdf' })).text).toBe('# not **bold**');
  });

  it('breaks a long document into pages', async () => {
    await run('create_pdf', { path: 'a.pdf', content: '- line\n'.repeat(200), pageSize: 'Letter' });
    expect((await run('get_pdf_info', { path: 'a.pdf' })).pageCount).toBeGreaterThan(2);
  });

  it.each([
    [{ path: 'a.pdf' }, /content is required/],
    [{ content: 'x' }, /path is required/],
    [{ path: resolve(homedir(), 'ownpilot-outside.pdf'), content: 'x' }, /Access denied/],
  ])('refuses %j', async (args, message) => {
    expect((await run('create_pdf', args)).error).toMatch(message);
  });
});

describe('read_pdf', () => {
  it('reads the pages that were asked for', async () => {
    await writeFile(join(workspace, 'a.pdf'), await book(['one', 'two', '', 'four']));
    expect((await run('read_pdf', { path: 'a.pdf' })).text).toBe(
      '[Page 1]\none\n\n[Page 2]\ntwo\n\n[Page 4]\nfour'
    );
    expect((await run('read_pdf', { path: 'a.pdf', pages: '2,4-' })).text).toBe(
      '[Page 2]\ntwo\n\n[Page 4]\nfour'
    );
    expect((await run('read_pdf', { path: 'a.pdf', pages: '9' })).error).toMatch(/has 4 pages/);
    expect((await run('read_pdf', { path: 'a.pdf', pages: 'last' })).error).toMatch(/not a page/);
    expect((await run('read_pdf', { path: 'a.pdf', pages: '3' })).note).toMatch(/hold no text/);
  });

  it('names the page to go on with', async () => {
    const pdf = await book(['a'.repeat(50), 'b'.repeat(50)]);
    expect(await readPdf(pdf, { maxChars: 80 })).toMatchObject({ nextPage: 2, pageCount: 2 });
    expect(await readPdf(pdf, { maxChars: 20 })).toMatchObject({ nextPage: 2, cut: true });
    expect((await readPdf(pdf, { maxChars: 80, pages: '2-' })).nextPage).toBeUndefined();
    // The caller can still use its bytes.
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('reads the fields of a form', async () => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise((finished) => doc.on('end', finished));
    doc.font('Helvetica').initForm();
    doc.formText('name', 10, 10, 200, 20, { value: 'Ada' });
    doc.formText('empty', 10, 40, 200, 20);
    doc.end();
    await done;
    expect((await readPdf(Buffer.concat(chunks), { maxChars: 100 })).formFields).toEqual({
      name: 'Ada',
    });
  });

  it('counts the fields of a form against the limit', async () => {
    const document = new PDFDocument();
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise((resolve) => document.on('end', resolve));
    document.font('Helvetica').initForm();
    document.formText('first', 50, 50, 200, 20, { value: 'short' });
    document.formText('second', 50, 90, 200, 20, { value: 'x'.repeat(500) });
    document.end();
    await done;
    const result = await readPdf(Buffer.concat(chunks), { maxChars: 100 });
    expect(result.formFields).toEqual({ first: 'short' });
    expect(result.fieldsCut).toBe(true);
  });

  it('says why a file cannot be read', async () => {
    await writeFile(join(workspace, 'a.pdf'), 'no pdf');
    await writeFile(join(workspace, 'b.pdf'), await book(['x'], { userPassword: 'secret' }));
    expect((await run('read_pdf', { path: 'a.pdf' })).error).toMatch(/not a PDF/);
    expect((await run('read_pdf', { path: 'b.pdf' })).error).toMatch(/password/);
    expect((await run('read_pdf', { path: 'c.pdf' })).error).toMatch(/not found/);
    expect(await readFile(join(workspace, 'a.pdf'), 'utf8')).toBe('no pdf');
  });
});

describe('parsePages', () => {
  it.each([
    [undefined, [1, 2, 3, 4]],
    ['all', [1, 2, 3, 4]],
    ['3, 1', [1, 3]],
    ['2-3', [2, 3]],
    ['3-', [3, 4]],
    ['2-99', [2, 3, 4]],
  ])('%s', (pages, expected) => {
    expect(parsePages(pages, 4)).toEqual(expected);
  });
});
