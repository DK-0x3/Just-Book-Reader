import { DOMParser } from '@xmldom/xmldom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogicalChapter, ReaderBook } from '../src/domain/reader';
import { defaultReaderSettings, textWidths } from '../src/domain/reader-settings';
import { readerHostStyle } from '../src/ui/chapter-renderer';
import { ChapterWindow } from '../src/ui/chapter-window';

describe('reader host width', () => {
  it('uses the selected font metrics, adds both margins and leaves mobile unconstrained', () => {
    for (const textWidth of [...textWidths, 87]) {
      const settings = { ...defaultReaderSettings, textWidth, margin: 20, font: 'mono' as const };
      expect(readerHostStyle(settings, false)).toEqual({
        fontFamily: 'ui-monospace, monospace',
        fontSize: '18px',
        maxWidth: `calc(${textWidth}ch + 40px)`,
        marginInline: 'auto',
      });
      expect(readerHostStyle(settings, true)).toBeUndefined();
    }
  });
});

describe('logical chapter display', () => {
  const chapters: LogicalChapter[] = [
    { start: { index: 0, fragment: '' }, last: 0, stop: 'a' },
    { start: { index: 0, fragment: 'a' }, last: 1, stop: 'b' },
    { start: { index: 1, fragment: 'b' }, last: 1 },
  ];

  function section(html: string): Document {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'application/xml') as unknown as Document;
    const elements = Array.from(doc.getElementsByTagName('*'));
    Object.assign(doc, { body: doc.documentElement });
    doc.body.contains = node => elements.includes(node as Element);
    for (const element of elements) {
      element.compareDocumentPosition = node => elements.indexOf(node as Element) > elements.indexOf(element) ? 4 : 2;
    }
    vi.stubGlobal('Node', class { static readonly DOCUMENT_POSITION_FOLLOWING = 4; });
    return doc;
  }

  afterEach(() => vi.unstubAllGlobals());

  it('limits both ends across files without renumbering siblings or losing the selected paragraph', () => {
    const first = section('<p>Before</p><div>Prefix<h2 id="a">A</h2><p id="here">Text</p></div>');
    const second = section('<p>Continuation</p><h2 id="b">B</h2><p>After</p>');
    const paragraph = first.getElementById('here')!;
    const range = vi.fn(() => ({ startContainer: paragraph }));
    const book = { range } as unknown as ReaderBook;
    const window = new ChapterWindow(chapters, { index: 0, fragment: '' }, 'saved');
    window.prepare(book, first, 0);
    window.prepare(book, second, 1);
    expect(range).toHaveBeenCalledOnce();
    expect(window.index).toBe(1);
    expect(first.body.firstChild).toHaveProperty('textContent', 'Before');
    expect(first.getElementsByTagName('p')[0]?.getAttribute('style')).toContain('display:none');
    expect(first.getElementsByTagName('div')[0]?.firstChild?.nodeValue).toBe('');
    expect(paragraph.previousSibling).toBe(first.getElementById('a'));
    expect(paragraph.textContent).toBe('Text');
    expect(second.getElementsByTagName('p')[0]?.hasAttribute('style')).toBe(false);
    expect(second.getElementById('b')?.getAttribute('style')).toContain('display:none');
    expect(second.getElementsByTagName('p')[1]?.getAttribute('style')).toContain('display:none');
  });

  it.each([['', 1], ['b', 2], ['inside', 2]] as const)('resolves an internal link to #%s', (fragment, index) => {
    const doc = section('<p>Continuation</p><h2 id="b">B</h2><p id="inside">Text</p>');
    const window = new ChapterWindow(chapters, { index: 1, fragment });
    window.prepare({} as ReaderBook, doc, 1);
    expect(window.index).toBe(index);
    expect(doc.getElementById('b')?.hasAttribute('style')).toBe(index === 1);
  });
});
