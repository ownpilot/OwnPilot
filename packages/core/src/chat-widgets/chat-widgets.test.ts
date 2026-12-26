import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHAT_WIDGET_TAG_NAMES,
  chatWidgetKind,
  findIncompleteWidget,
  normalizeWidgetData,
  splitChatWidgets,
} from './index.js';

function widgets(content: string) {
  return splitChatWidgets(content).flatMap((part) => (part.type === 'widget' ? [part.widget] : []));
}

const callout = (title: string, body: string) => ({ name: 'callout', data: { title, body } });

describe('splitChatWidgets', () => {
  it('returns the text around widgets unchanged', () => {
    const tag = `<callout data='{"title":"T","body":"B"}' />`;
    expect(splitChatWidgets(`a \n${tag} b`)).toEqual([
      { type: 'text', text: 'a \n' },
      { type: 'widget', text: tag, widget: callout('T', 'B') },
      { type: 'text', text: ' b' },
    ]);
    expect(splitChatWidgets('')).toEqual([]);
  });

  it.each([
    ['named', `<widget name="callout" data='{"title":"T","body":"B"}' />`],
    ['data first', `<widget data='{"title":"T","body":"B"}' name="callout" />`],
    [
      'mixed quotes',
      `<widget data="{&quot;title&quot;:&quot;T&quot;,&quot;body&quot;:&quot;B&quot;}" name='callout' />`,
    ],
    ['unquoted', `<widget name=callout data={"title":"T","body":"B"} />`],
    ['paired', `<callout data='{"title":"T","body":"B"}'></callout>`],
    ['data as body', `<CALLOUT>{"title":"T","body":"B"}</callout>`],
    ['escaped twice', `<callout data="{\\"title\\":\\"T\\",\\"body\\":\\"B\\"}" />`],
  ])('reads a widget: %s', (_form, tag) => {
    expect(widgets(`x ${tag} y`)).toEqual([callout('T', 'B')]);
  });

  it('keeps apostrophes and tag ends inside the data', () => {
    const body = `09:00'da > x' > y /> z`;
    expect(widgets(`<callout data='{"title":"T","body":"${body}"}' /> it's`)).toEqual([
      callout('T', body),
    ]);
  });

  it('reads cut off data that contains an apostrophe', () => {
    expect(widgets(`<callout data='{"title":"T","body":"09:00'da start' /> tail`)).toEqual([
      callout('T', `09:00'da start`),
    ]);
  });

  it('keeps what follows data that is cut off after a backslash', () => {
    const tag = `<table data='{\\"headers\\":[\\"A\\"],\\"rows\\":[[\\"1\\' />`;
    const parts = splitChatWidgets(`${tag} tail <callout data='{"body":"B"}' />`);
    expect(parts.map((part) => part.text)).toEqual([
      tag,
      ' tail ',
      `<callout data='{"body":"B"}' />`,
    ]);
  });

  it('reads a cut off table whose headers look like a regular expression', () => {
    const data = `{"headers":["Price (USD","(a+)+$"],"rows":[{"Price (USD":"5","(a+)+$":"x"},{"Price (USD":`;
    expect(widgets(`<table data='${data}' />`)).toEqual([
      {
        name: 'table',
        data: {
          headers: ['Price (USD', '(a+)+$'],
          rows: [
            { 'Price (USD': '5', '(a+)+$': 'x' },
            { 'Price (USD': '', '(a+)+$': '' },
          ],
        },
      },
    ]);
  });

  it('reports a list without readable items as broken', () => {
    expect(widgets(`<cards data='{"title":"Options","items":[{"' />`)).toEqual([
      { name: 'cards', data: null, invalidSource: '{"title":"Options","items":[{"' },
    ]);
  });

  it('reads data that is closed twice', () => {
    expect(widgets(`<callout data='{"title":"T","body":"B"}'' /> it's`)).toEqual([
      { name: 'callout', data: { title: 'T', body: 'B' } },
    ]);
  });

  it('reads single-quoted data containing an apostrophe before single-quoted name', () => {
    expect(widgets(`<widget data='{"title":"Don't break"}' name='callout' />`)).toEqual([
      { name: 'callout', data: { title: "Don't break" } },
    ]);
  });

  it('finds the end of a paired tag after a character that grows in lower case', () => {
    expect(splitChatWidgets(`İİ <callout>{"body":"İ"}</callout> z`).at(-1)).toEqual({
      type: 'text',
      text: ' z',
    });
  });

  it('leaves a tag without an end as text and goes on', () => {
    const parts = splitChatWidgets(`<table> and <callout data='{"body":"B"}' />`);
    expect(parts.map((part) => part.type)).toEqual(['text', 'widget']);
  });

  it('turns broken data into a callout when only some fields are readable', () => {
    expect(widgets(`<progress data='{"message":"Half","value":' />`)).toEqual([
      { name: 'callout', data: { title: 'Recovered widget content', body: 'Half', tone: 'info' } },
    ]);
  });

  it('returns the source of data that cannot be read', () => {
    expect(widgets(`<progress data='{"value":' />`)).toEqual([
      { name: 'progress', data: null, invalidSource: '{"value":' },
    ]);
  });
});

describe('findIncompleteWidget', () => {
  it('finds the tag that is still being written', () => {
    expect(findIncompleteWidget(`ab <callout data='{"body":"it's`)).toBe(3);
    expect(findIncompleteWidget(`ab <callout data='{"body":"a /> b`)).toBe(3);
    expect(findIncompleteWidget('ab <callout>{"body":"x"}')).toBe(3);
  });

  it('ignores finished tags and code fences', () => {
    expect(findIncompleteWidget(`<callout data='{"body":"x"}' /> done`)).toBe(-1);
    expect(findIncompleteWidget("```\n<callout data='{")).toBe(-1);
    expect(findIncompleteWidget('```\nx\n``` <list ')).toBe(10);
  });
});

describe('normalizeWidgetData', () => {
  it.each([
    ['stats', { metrics: [1] }, { metrics: [1], items: [1] }],
    ['checklist', { todos: [1] }, { todos: [1], items: [1] }],
    ['plan', { steps: [1] }, { steps: [1], items: [1] }],
    ['bar', { series: [1] }, { series: [1], items: [1] }],
    ['timeline', { events: [1] }, { events: [1], items: [1] }],
    [
      'table',
      { columns: ['a'], items: [[1]] },
      { columns: ['a'], items: [[1]], headers: ['a'], rows: [[1]] },
    ],
    ['card', { title: 'A' }, { items: [{ title: 'A' }] }],
    ['cards', { title: 'A', items: [{ title: 'B' }] }, { title: 'A', items: [{ title: 'B' }] }],
    ['facts', { key: 'k', value: 0 }, { items: [{ key: 'k', value: 0 }] }],
    [
      'facts',
      { title: 'T', a: 1, b: 'x' },
      {
        title: 'T',
        items: [
          { key: 'a', value: 1 },
          { key: 'b', value: 'x' },
        ],
      },
    ],
    ['facts', { note: 'n', items: [{ key: 'k' }] }, { note: 'n', items: [{ key: 'k' }] }],
    ['note', { type: 'warning' }, { type: 'warning', tone: 'warning' }],
    ['chart', { series: [1] }, { series: [1] }],
    ['constructor', { series: [1] }, { series: [1] }],
  ])('%s %j', (name, data, expected) => {
    const once = normalizeWidgetData(name, data);
    expect(once).toEqual(expected);
    expect(normalizeWidgetData(name, once)).toEqual(expected);
  });

  it('leaves data that is no object alone', () => {
    expect(normalizeWidgetData('list', ['a'])).toEqual(['a']);
    expect(normalizeWidgetData('list', null)).toBeNull();
  });
});

describe('module', () => {
  it('knows the kind of its names only', () => {
    expect(chatWidgetKind('stats')).toBe('metric_grid');
    expect(chatWidgetKind('image')).toBeUndefined();
    expect(chatWidgetKind('toString')).toBeUndefined();
    expect(new Set(CHAT_WIDGET_TAG_NAMES).size).toBe(CHAT_WIDGET_TAG_NAMES.length);
  });

  it('imports nothing from outside, because the web UI bundles it', () => {
    const files = readdirSync(import.meta.dirname).filter((name) => !name.endsWith('.test.ts'));
    const imports = files.flatMap((name) =>
      [...readFileSync(`${import.meta.dirname}/${name}`, 'utf8').matchAll(/from '([^']+)'/g)].map(
        (match) => match[1]!
      )
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((path) => !path.startsWith('./'))).toEqual([]);
  });
});
