import { describe, expect, it } from 'vitest';
import type { ToolContext } from '../types.js';
import { extractTableDataExecutor } from './data-extraction-tools.js';

const ctx = {} as ToolContext;

describe('extract_table_data single-column CSV', () => {
  it('keeps a quoted empty record but skips blank lines', async () => {
    const result = await extractTableDataExecutor(
      { content: 'name\n""\nBob\n\n  \n', format: 'csv' },
      ctx
    );
    expect(result.content).toMatchObject({
      tables: [{ headers: ['name'], rows: [[''], ['Bob']] }],
    });
  });

  it('keeps a quoted empty final record without headers or a trailing newline', async () => {
    const result = await extractTableDataExecutor(
      { content: 'Bob\r\n""', format: 'csv', hasHeader: false },
      ctx
    );
    expect(result.content).toMatchObject({ tables: [{ rows: [['Bob'], ['']] }] });
  });
});
