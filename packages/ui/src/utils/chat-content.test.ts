import { describe, expect, it } from 'vitest';
import {
  stripHiddenBlocks,
  cleanStreamingChatContent,
  hideIncompleteStreamingWidgets,
  parseMarkers,
  stripChatInternalTags,
  stripMarkerTags,
} from './chat-content';

describe('chat content cleanup', () => {
  it('strips closed and unclosed suggestions at the end of content', () => {
    expect(
      stripChatInternalTags('Answer\n<suggestions>[{"title":"A","detail":"B"}]</suggestions>')
    ).toBe('Answer');

    expect(stripChatInternalTags('Answer\n<suggestions>[{"title":"A","detail":"B"}]')).toBe(
      'Answer'
    );
  });

  it('strips closed and unclosed memories without leaking following suggestions', () => {
    expect(
      stripChatInternalTags(
        'Answer\n<memories>[{"type":"fact","content":"x"}]</memories>\n<suggestions>[]'
      )
    ).toBe('Answer');

    expect(stripChatInternalTags('Answer\n<memories>[{"type":"fact","content":"x"}]')).toBe(
      'Answer'
    );
  });

  it('hides incomplete widgets while streaming', () => {
    expect(hideIncompleteStreamingWidgets('Before\n<cards data=\'{"items":[{"title":"A"}]')).toBe(
      'Before'
    );
  });

  it('handles paired widget tags while streaming', () => {
    expect(hideIncompleteStreamingWidgets('Before\n<callout data=\'{"title":"A"}\'>')).toBe(
      'Before'
    );

    expect(
      hideIncompleteStreamingWidgets('Before\n<callout data=\'{"title":"A"}\'></callout>\nAfter')
    ).toBe('Before\n<callout data=\'{"title":"A"}\'></callout>\nAfter');
  });

  it('combines internal tag cleanup and streaming widget hiding', () => {
    expect(
      cleanStreamingChatContent(
        'Before\n<widget name="table" data=\'{"headers":["A"],"rows":[["B"]]}\'>'
      )
    ).toBe('Before');

    expect(cleanStreamingChatContent('Answer\n<suggestions>[{"title":"A","detail":"B"}]')).toBe(
      'Answer'
    );
  });

  it('hides incomplete widgets after multi-unit-lowercase prose (round 65)', () => {
    // Turkish 'İ' lowercases to TWO code units ('i̇'), so tag positions
    // computed on a lowercased copy drifted past the start of the later
    // incomplete <callout> tag, leaking it into the visible stream.
    const content = 'İİ Ok <metric data=\'{"v":1}\'></metric>\n<callout data=\'{"t":1}';
    const result = hideIncompleteStreamingWidgets(content);
    expect(result).not.toContain('<callout');
    expect(result).toContain('<metric data=\'{"v":1}\'></metric>');
  });

  it('CONTROL: ASCII prose with the same structure truncates normally (round 65)', () => {
    const content = 'AA Ok <metric data=\'{"v":1}\'></metric>\n<callout data=\'{"t":1}';
    const result = hideIncompleteStreamingWidgets(content);
    expect(result).not.toContain('<callout');
  });

  it('CONTROL: a complete widget after Turkish prose is preserved (round 65)', () => {
    const content = 'İİ Ok <metric data=\'{"v":1}\'></metric>';
    expect(hideIncompleteStreamingWidgets(content)).toBe(content);
  });
});

describe('parseMarkers', () => {
  it('parses widget markers', () => {
    const { widgets, suggestions } = parseMarkers(
      'Hello\n<!--WIDGET#1#table#{"headers":["A"],"rows":[["B"]]}<!--WIDGET#1#END-->\nWorld'
    );
    expect(widgets).toHaveLength(1);
    expect(widgets[0]!.id).toBe(1);
    expect(widgets[0]!.name).toBe('table');
    expect(widgets[0]!.data).toEqual({ headers: ['A'], rows: [['B']] });
    expect(suggestions).toHaveLength(0);
  });

  it('parses multiple widget markers', () => {
    const { widgets } = parseMarkers(
      '<!--WIDGET#1#metric#{"title":"CPU","value":"95%"}<!--WIDGET#1#END-->\n' +
        'Text\n' +
        '<!--WIDGET#2#table#{"headers":["X"]}<!--WIDGET#2#END-->'
    );
    expect(widgets).toHaveLength(2);
    expect(widgets[0]!.id).toBe(1);
    expect(widgets[1]!.id).toBe(2);
  });

  it('parses suggestion markers', () => {
    const { widgets, suggestions } = parseMarkers(
      'Answer\n<!--SUGGESTIONS#START-->[{"title":"View","detail":"view details"},{"title":"Dismiss","detail":""}]<!--SUGGESTIONS#END-->'
    );
    expect(widgets).toHaveLength(0);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.items).toHaveLength(2);
    expect(suggestions[0]!.items[0]).toEqual({ title: 'View', detail: 'view details' });
    expect(suggestions[0]!.items[1]).toEqual({ title: 'Dismiss', detail: '' });
  });

  it('returns empty for content without markers', () => {
    const { widgets, suggestions } = parseMarkers('Just plain text');
    expect(widgets).toHaveLength(0);
    expect(suggestions).toHaveLength(0);
  });

  it('strips marker tags cleanly', () => {
    expect(
      stripMarkerTags(
        'Text\n<!--WIDGET#1#table#{"x":1}<!--WIDGET#1#END-->\n<!--SUGGESTIONS#START-->[{"title":"A","detail":"B"}]<!--SUGGESTIONS#END-->'
      )
    ).toBe('Text');
  });

  it('drops null items instead of garbage-falling-back (round 64)', () => {
    // A null item made the array map throw inside parseMarkerData's try, so
    // the whole array fell back to line-parsing: one garbage suggestion whose
    // title was the raw JSON text (`[null]`), replacing every real suggestion.
    const { widgets, suggestions } = parseMarkers(
      '<!--SUGGESTIONS#START-->[null]<!--SUGGESTIONS#END-->'
    );
    expect(widgets).toHaveLength(0);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.items).toEqual([]);
  });

  it('drops null items but keeps real siblings in a mixed array (round 64)', () => {
    const { suggestions } = parseMarkers(
      '<!--SUGGESTIONS#START-->[null,"Do X"]<!--SUGGESTIONS#END-->'
    );
    expect(suggestions[0]!.items).toEqual([{ title: 'Do X', detail: '' }]);
  });

  it('parses string-array suggestions (round 64 CONTROL)', () => {
    const { suggestions } = parseMarkers('<!--SUGGESTIONS#START-->["A","B"]<!--SUGGESTIONS#END-->');
    expect(suggestions[0]!.items).toEqual([
      { title: 'A', detail: '' },
      { title: 'B', detail: '' },
    ]);
  });
});

describe('stripHiddenBlocks', () => {
  it('shows what the user wrote, without files and context', () => {
    const files =
      '[File "a.pdf", 2 pages, saved as uploads/a.pdf]\nPage\n\ntext\n[End of file]\n\n[File "b.csv"]\n1;2\n[End of file]\n\n';
    expect(stripHiddenBlocks(`${files}sum it up\n---\n[ATTACHED CONTEXT - x]\ny`)).toBe(
      'sum it up'
    );
    expect(stripHiddenBlocks('plain [File "x"] text')).toBe('plain [File "x"] text');
  });

  it('names a file that came without a word', () => {
    expect(stripHiddenBlocks('[File "a.pdf", 1 page]\ntext\n[End of file]')).toBe(
      '[File "a.pdf", 1 page]'
    );
  });
});
