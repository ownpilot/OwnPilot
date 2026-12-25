/**
 * A widget name must be known in three places: the list in
 * `@ownpilot/core/chat-widgets` (what the gateway and this UI parse), the render
 * switch in `ChatMessageWidget.tsx`, and the names the system prompt offers to
 * the model. A name missing from one of them shows up as raw JSON or not at all.
 *
 * The switch and the prompt are read from source, because neither exports a list.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { CHAT_WIDGET_TAG_NAMES } from '@ownpilot/core/chat-widgets';
import type { WidgetType } from './widget-types';

const here = dirname(fileURLToPath(import.meta.url));

function read(relative: string): string {
  return readFileSync(resolve(here, relative), 'utf-8');
}

/** The generic <widget name="..."> wrapper is not itself a widget kind. */
const parsedNames = new Set<string>(CHAT_WIDGET_TAG_NAMES.filter((name) => name !== 'widget'));

/** `case '...':` labels of the render switch (the last switch in the file). */
function dispatchedWidgetTypes(): Set<string> {
  const src = read('../ChatMessageWidget.tsx');
  // Take the final switch only — an earlier one maps tones, not widget names.
  const block = src.slice(src.lastIndexOf('switch ('));
  return new Set(block.match(/case '([a-z_]+)':/g)?.map((s) => s.slice(6, -2)) ?? []);
}

/**
 * Names the dispatcher intentionally leaves to the JSON fallback.
 *
 * `json` / `raw` are the fallback's own names. `map` is a widget kind the
 * gateway accepts but the UI has never implemented — it renders as raw JSON
 * today. Listing it here keeps that a recorded decision instead of an
 * accident; delete the entry when a MapWidget lands.
 */
// The literals are checked against WidgetType — that is what makes the union
// load-bearing; remove a name from it and this stops compiling. The variable is
// then widened to string so it can be queried with names extracted from source.
const RENDERED_AS_JSON: ReadonlySet<string> = new Set<WidgetType>(['json', 'raw', 'map']);

/**
 * Widget names the system prompt advertises to the model.
 *
 * `gateway/src/services/agent/prompt.ts` lists a curated subset on its
 * "Names: ..." lines. A name here that the gateway's parser does not recognise
 * means the model is being told to emit a tag that gets silently dropped.
 */
function promptAdvertisedNames(): Set<string> {
  const src = read('../../../../gateway/src/services/agent/prompt.ts');
  const lines = src.match(/^\s*Names: .+$/gm) ?? [];
  expect(
    lines.length,
    'no "Names:" line in the agent prompt — did the format change?'
  ).toBeGreaterThan(0);
  const names = new Set<string>();
  for (const line of lines) {
    for (const n of line.replace(/^\s*Names:\s*/, '').split(',')) {
      const trimmed = n.trim();
      if (trimmed) names.add(trimmed);
    }
  }
  return names;
}

describe('widget name parity', () => {
  it('every parsed tag is handled by the UI or a known fallback', () => {
    const unhandled = [...parsedNames].filter(
      (n) => !dispatchedWidgetTypes().has(n) && !RENDERED_AS_JSON.has(n)
    );
    expect(
      unhandled,
      'these widget tags reach the UI and render as a raw JSON dump; add a case to ChatMessageWidget or list them in RENDERED_AS_JSON'
    ).toEqual([]);
  });

  it('the UI never dispatches a name the parser does not know', () => {
    // A case here with no producer is dead render code.
    const orphaned = [...dispatchedWidgetTypes()].filter((n) => !parsedNames.has(n));
    expect(orphaned).toEqual([]);
  });

  it('lists are non-trivial, so a failed extraction cannot pass as agreement', () => {
    // Every assertion above compares two sets; two empty sets are equal. If a
    // regex silently stops matching, these guards fail instead.
    expect(parsedNames.size).toBeGreaterThan(30);
    expect(dispatchedWidgetTypes().size).toBeGreaterThan(30);
  });

  it('every widget the prompt advertises survives the pipeline', () => {
    // Advertising a subset is fine; advertising a name nothing parses is not.
    const dropped = [...promptAdvertisedNames()].filter((n) => !parsedNames.has(n));
    expect(
      dropped,
      'the system prompt tells the model to emit these, but the parser does not recognise them'
    ).toEqual([]);
  });

  it('every widget the prompt advertises actually renders', () => {
    const notRendered = [...promptAdvertisedNames()].filter((n) => !dispatchedWidgetTypes().has(n));
    expect(notRendered).toEqual([]);
  });

  it('fallback exemptions stay justified', () => {
    // If a MapWidget is added, the exemption must go with it.
    for (const name of RENDERED_AS_JSON) {
      expect(dispatchedWidgetTypes().has(name), `${name} is dispatched — drop the exemption`).toBe(
        false
      );
    }
  });
});
