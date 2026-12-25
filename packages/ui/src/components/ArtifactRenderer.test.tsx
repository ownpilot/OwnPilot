// @vitest-environment happy-dom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArtifactRenderer } from './ArtifactRenderer';
import type { DataBinding } from '../api/endpoints/artifacts';

/** The srcdoc the iframe would load, as a raw string. */
function srcdoc(el: React.ReactElement): string {
  const outer = new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html');
  return outer.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
}

function cspDirective(doc: string, name: string): string | undefined {
  const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(doc)?.[1] ?? '';
  return policy
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${name} `));
}

/**
 * The data script's JS exactly as the HTML tokenizer splits it: script data ends at the
 * first "</script" followed by whitespace, "/" or ">".
 */
function dataScriptJs(doc: string): string {
  const start = doc.indexOf('<script>window.__DATA__');
  const body = start + '<script>'.length;
  const end = /<\/script[\s/>]/i.exec(doc.slice(body));
  return doc.slice(body, body + (end?.index ?? 0));
}

function binding(variableName: string, lastValue: unknown): DataBinding {
  return {
    id: variableName,
    variableName,
    source: { type: 'query', entity: 'tasks' },
    lastValue,
  } as DataBinding;
}

describe('ArtifactRenderer iframe document', () => {
  it('blocks remote images when personal data is bound into window.__DATA__ (F610)', () => {
    const doc = srcdoc(
      <ArtifactRenderer type="html" content="<p>x</p>" dataBindings={[binding('tasks', [])]} />
    );
    expect(doc).toContain('window.__DATA__');
    // `img-src https:` would let artifact script beacon __DATA__ to any host.
    expect(cspDirective(doc, 'img-src')).toBe('img-src data: blob:');
    expect(cspDirective(doc, 'default-src')).toBe("default-src 'none'");
  });

  it('keeps remote images for artifacts without bound data', () => {
    const doc = srcdoc(<ArtifactRenderer type="html" content="<img src='https://x/y.png'>" />);
    expect(doc).not.toContain('window.__DATA__');
    expect(cspDirective(doc, 'img-src')).toBe('img-src data: https:');
  });

  it('escapes "</script" in bound data so it cannot end the data script early (F611)', () => {
    const hostile = { note: 'a </script><script>window.__PWN__=1</script> <!--<script> b' };
    const doc = srcdoc(
      <ArtifactRenderer type="html" content="<p>x</p>" dataBindings={[binding('memo', hostile)]} />
    );
    const js = dataScriptJs(doc);
    const win: { __DATA__?: unknown } = {};
    // Evaluate the generated script the way the iframe would (fixed test input only).
    new Function('window', js)(win);
    expect(win.__DATA__).toEqual({ memo: hostile });
    expect(doc).not.toContain('window.__PWN__=1</script>');
  });
});
