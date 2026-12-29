/**
 * Every address that the interface calls exists on the server, and every link inside of it leads
 * to a page. Both fail without a sound: the call shows "Failed to ...", the link goes home.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..');
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|test-harness/.test(file))
  .map((file) => ({
    file: relative(src, join(src, file)).replaceAll('\\', '/'),
    code: readFileSync(join(src, file), 'utf8'),
  }));

const pattern = (path: string) =>
  new RegExp(
    `^${path
      .replace(/\/:\w+\{\.\+\}/g, '/.+')
      .replace(/:\w+/g, '[^/]+')
      .replace(/\/\*$/, '/.*')}/?$`
  );
/** `${...}` stands for one part of the path, or for a query at its end. */
const plain = (path: string) =>
  path
    .split('?')[0]!
    .replace(/\/\$\{(?:[^{}]|\{[^}]*\})*\}/g, '/X')
    .replace(/\$\{(?:[^{}]|\{[^}]*\})*(?:\}|$)/g, '');

// Generated from the routes of the gateway by `pnpm docs:reference`.
const routes = [
  ...readFileSync(join(src, '..', '..', '..', 'docs', 'API_ROUTES.md'), 'utf8').matchAll(
    /^- `(\w+) \/api\/v1(\/[^`]*)`/gm
  ),
].map(([, method, path]) => ({ method, path: pattern(path!) }));

/** The last part is a variable with a few known values. */
const CHOICES: Record<string, string[]> = {
  '/custom-tools/${id}/${action}': ['approve', 'reject'],
  '/autonomy/approvals/${actionId}/${decision}': ['approve', 'reject'],
  '/plugins/${plugin.id}/${action}': ['enable', 'disable'],
  '/db/${endpoint}': ['backup', 'restore', 'maintenance'],
};

describe('what the interface asks for', () => {
  it('is on the server', () => {
    const missing: string[] = [];
    let checked = 0;
    const check = (file: string, method: string | null, path: string) => {
      const choices = CHOICES[path];
      const paths = choices
        ? choices.map((choice) => plain(path).replace(/X$/, choice))
        : [plain(path)];
      for (const one of paths) {
        checked++;
        const known = routes.some(
          (route) => (!method || route.method === method) && route.path.test(one)
        );
        if (!known) missing.push(`${file}: ${method ?? 'any'} ${path}`);
      }
    };

    for (const { file, code } of sources) {
      for (const [, method, quoted] of code.matchAll(
        /\bapiClient\s*\.\s*(get|post|put|patch|delete)\s*(?:<[^()]*?>)?\(\s*(`[^`]*`|'[^']*')/g
      )) {
        const path = quoted!.slice(1, -1);
        if (path.startsWith('/')) check(file, method!.toUpperCase(), path);
      }
      for (const [, quoted] of code.matchAll(/(`\/api\/v1\/[^`]*`|'\/api\/v1\/[^']*')/g)) {
        const path = quoted!.slice(1 + '/api/v1'.length, -1);
        // An example in a comment has dots or an ellipsis.
        if (!/^\/\.\.\.|…/.test(path)) check(file, null, path);
      }
    }
    expect(routes.length).toBeGreaterThan(500);
    expect(checked).toBeGreaterThan(300);
    expect(missing).toEqual([]);
  });
});

describe('the links of the interface', () => {
  it('lead to a page', () => {
    const app = sources.find(({ file }) => file === 'App.tsx')!.code;
    const paths: string[] = ['/'];
    const [before, agents, after] = app.split(/(<Route path="agents"[\s\S]*?\n {8}<\/Route>)/);
    for (const [code, base] of [
      [before! + after!, '/'],
      [agents!, '/agents/'],
    ] as const) {
      for (const [, path] of code.matchAll(/\bpath="([^"*]+)"/g)) {
        paths.push(path === 'agents' ? '/agents' : base + path!.replace(/^\//, ''));
      }
    }
    const pages = paths.map(pattern);
    expect(pages.length).toBeGreaterThan(60);

    const nowhere = sources.flatMap(({ file, code }) =>
      [...code.matchAll(/(?:\bnavigate\(|\bto=\{?)\s*([`'"])(\/[^`'"]*)\1/g)]
        .map(([, , path]) => path!)
        .filter((path) => !pages.some((page) => page.test(plain(path.split('#')[0]!))))
        .map((path) => `${file}: ${path}`)
    );
    expect(nowhere).toEqual([]);
  });
});
