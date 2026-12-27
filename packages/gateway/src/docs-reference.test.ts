/**
 * Writes the reference documents from the code, and fails when they no longer say the same.
 * After a change of a tool, a route or a table: `pnpm docs:reference`.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getGroupsForTool } from '@ownpilot/core/agent';
import {
  DYNAMIC_TOOL_DEFINITIONS,
  ToolRegistry,
  registerAllTools,
  registerCoreTools,
  type ToolDefinition,
} from '@ownpilot/core/tools';

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasToolService: () => false,
}));

const { createApp } = await import('./app.js');
const { registerGatewayTools } = await import('./tools/registry/core-registration.js');
const { registerAllGatewayProviders } = await import('./tools/provider-manifest.js');
const { decideToolCall } = await import('./services/permission/ask.js');

const docs = join(import.meta.dirname, '../../../docs');
const GENERATED =
  '<!-- Written by packages/gateway/src/docs-reference.test.ts. Do not edit it: run `pnpm docs:reference`. -->';
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

function grouped<T>(items: T[], key: (item: T) => string): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return [...groups].sort(([a], [b]) => byName(a, b));
}

function builtInTools(): ToolDefinition[] {
  const registry = new ToolRegistry();
  registerAllTools(registry);
  registerCoreTools(registry);
  registerGatewayTools(registry, 'default');
  registerAllGatewayProviders(registry, 'default');
  const tools = new Map<string, ToolDefinition>();
  for (const tool of [...registry.getDefinitions(), ...DYNAMIC_TOOL_DEFINITIONS]) {
    const name = tool.name.replace(/^core\./, '');
    if (!tools.has(name)) tools.set(name, { ...tool, name });
  }
  return [...tools.values()].sort((a, b) => byName(a.name, b.name));
}

/** What the chat does with the tool in a new installation. */
async function inTheChat(name: string): Promise<string> {
  const ask = vi.fn(async () => true);
  const { approved } = await decideToolCall('user', { id: 'c', name, arguments: '{}' }, {}, ask);
  return ask.mock.calls.length > 0 ? 'asks' : approved ? '' : 'depends';
}

const firstSentence = (text: string) => /^.*?[.!?](?=\s|$)/s.exec(text.trim())?.[0] ?? text;

async function toolsDocument(): Promise<string> {
  const tools = await Promise.all(
    builtInTools().map(async (tool) => ({ ...tool, chat: await inTheChat(tool.name) }))
  );
  const parameters = ({ parameters: { properties = {}, required = [] } }: ToolDefinition) =>
    Object.keys(properties)
      .map((name) => `\`${name}\`${required.includes(name) ? '' : '?'}`)
      .join(', ');
  return grouped(tools, (tool) => getGroupsForTool(tool.name)[0]?.name ?? tool.category ?? 'Other')
    .map(([category, list]) =>
      [
        `## ${category}`,
        '',
        '| Tool | What it does | Parameters | In the chat |',
        '| --- | --- | --- | --- |',
        ...list.map(
          (tool) =>
            `| \`${tool.name}\` | ${cell(firstSentence(tool.description))} | ${parameters(tool)} | ${tool.chat} |`
        ),
      ].join('\n')
    )
    .join('\n\n');
}

function routesDocument(): string {
  const routes = [
    ...new Set(
      createApp({})
        .routes.filter(({ method, path }) => method !== 'ALL' && path !== '/*')
        .map(({ method, path }) => `${path.replace(/(.)\/$/, '$1')} ${method}`)
    ),
  ]
    .filter((route) => !route.startsWith('/api/v2'))
    .sort(byName)
    .map((route) => route.split(' ') as [string, string]);
  const group = (path: string) =>
    path.startsWith('/api/v1/') ? path.split('/')[3]! : 'Outside of /api';
  return grouped(routes, ([path]) => group(path))
    .map(([name, list]) =>
      [`## ${name}`, '', ...list.map(([path, method]) => `- \`${method} ${path}\``)].join('\n')
    )
    .join('\n\n');
}

function tablesDocument(): string {
  const schema = join(import.meta.dirname, 'db/schema');
  const tables = new Map<string, { file: string; columns: Map<string, string> }>();
  const files = readdirSync(schema)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort(byName);
  const sources = files.map((file) => ({
    file: file.replace('.ts', ''),
    sql: readFileSync(join(schema, file), 'utf8').replace(/--.*$/gm, ''),
  }));
  for (const { file, sql } of sources) {
    for (const [, table, body] of sql.matchAll(
      /CREATE TABLE IF NOT EXISTS (\w+) \(\n([\s\S]*?)\n\s*\);/g
    )) {
      const columns = tables.get(table!)?.columns ?? new Map<string, string>();
      for (const [, column, type] of body!.matchAll(
        /^\s*"?(?!(?:PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT|EXCLUDE)\b)([a-z]\w*)"?\s+([A-Za-z]+(?:\([\d, ]+\))?(?:\[\])?)/gm
      )) {
        columns.set(column!, type!.toUpperCase());
      }
      tables.set(table!, { file: tables.get(table!)?.file ?? file, columns });
    }
  }
  for (const { sql } of sources) {
    for (const [, table, column, type] of sql.matchAll(
      /ALTER TABLE (?:IF EXISTS )?(\w+)\s+ADD COLUMN (?:IF NOT EXISTS )?(\w+)\s+([A-Za-z]+(?:\([\d, ]+\))?(?:\[\])?)/g
    )) {
      const columns = tables.get(table!)?.columns;
      if (columns && !columns.has(column!)) columns.set(column!, type!.toUpperCase());
    }
  }
  return grouped([...tables], ([, { file }]) => file)
    .map(([file, list]) =>
      [
        `## ${file}`,
        ...list
          .sort(([a], [b]) => byName(a, b))
          .map(
            ([table, { columns }]) =>
              `### \`${table}\`\n\n${[...columns].map(([c, type]) => `\`${c}\` ${type}`).join(', ')}`
          ),
      ].join('\n\n')
    )
    .join('\n\n');
}

/** The text above the lists is written by hand, in `docs/intro/`. */
const page = (intro: string, body: string) =>
  `${GENERATED}\n\n${readFileSync(join(docs, 'intro', intro), 'utf8').trim()}\n\n${body}\n`;

describe('the reference documents', () => {
  it.each([
    ['TOOLS.md', toolsDocument],
    ['API_ROUTES.md', routesDocument],
    ['DATABASE.md', tablesDocument],
  ])('%s says what the code has', async (file, write) => {
    await expect(page(file, await write())).toMatchFileSnapshot(join(docs, file));
  });
});
