import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { ReaderArchive } from '../src/infrastructure/epub/reader-archive';
import { ReaderEngine } from '../src/infrastructure/epub/reader-engine';
import { ReadingProgressIndex } from '../src/infrastructure/epub/reader-progress';
import { MAX_EPUB_BYTES } from '../src/domain/epub-limits';
import {
  READER_CSP,
  READER_ORIGIN,
  MAX_READER_RESOURCE_BYTES,
  MAX_READER_XML_BYTES,
} from '../src/infrastructure/epub/reader-policy';
import { arrayBuffer, chapter, makeReaderEpub } from './fixtures/reader';

const resources: Array<{
  destroy(): void;
}> = [];
const blobs = new Map<string, Blob>();
let created: string[] = [];

beforeEach(() => {
  vi.stubGlobal('DOMParser', class {
    parseFromString(input: string): Document {
      const invalid = () => {
        throw new Error('invalid-xml');
      };
      return new DOMParser({ errorHandler: { warning: invalid, error: invalid, fatalError: invalid } })
        .parseFromString(input, 'application/xml') as unknown as Document;
    }
  });
  vi.stubGlobal('XMLSerializer', XMLSerializer);
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    if (!(blob instanceof Blob)) throw new Error('Unexpected media source');
    const url = `blob:test-${created.length}`;
    created.push(url);
    blobs.set(url, blob);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => {
    blobs.delete(url);
  });
  vi.stubGlobal('fetch', vi.fn(() => {
    throw new Error('unexpected-network');
  }));
});

afterEach(() => {
  for (const resource of resources.splice(0)) resource.destroy();
  expect(blobs.size).toBe(0);
  blobs.clear();
  created = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function archive(options: Parameters<typeof makeReaderEpub>[0] = {}, signal = new AbortController().signal) {
  const result = await ReaderArchive.open(arrayBuffer(await makeReaderEpub(options)), signal);
  resources.push(result);
  return result;
}

async function engine(options: Parameters<typeof makeReaderEpub>[0] = {}) {
  const result = await ReaderEngine.open(arrayBuffer(await makeReaderEpub(options)), new AbortController().signal);
  resources.push(result);
  return result;
}

describe('bounded offline EPUB archive', () => {
  it('rewrites local images and nested CSS to reused blobs and inserts CSP first', async () => {
    const book = await archive();
    const document = await book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`);
    const image = document.getElementsByTagName('img')[0];
    const stylesheet = document.getElementsByTagName('link')[0];
    expect(image?.getAttribute('src')).toMatch(/^blob:test-/);
    const cssUrl = stylesheet?.getAttribute('href') ?? '';
    expect(await blobs.get(cssUrl)?.text()).toMatch(/@import url\("blob:test-\d+"\)/);
    expect(await blobs.get(cssUrl)?.text()).toContain(image?.getAttribute('src'));
    expect(document.getElementsByTagName('head')[0]?.firstChild?.nodeName).toBe('meta');
    expect(document.getElementsByTagName('meta')[0]?.getAttribute('content')).toBe(READER_CSP);
    const count = created.length;
    await book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`);
    expect(created.length).toBe(count);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('removes active markup, event handlers, external links/resources and unsafe CSS URLs', async () => {
    const body = `
      <script>bad()</script>
      <iframe src="https://example.invalid/"/>
      <form><img src="../Images/cover.png"/></form>
      <p onclick="bad()" autofocus="autofocus">Safe</p>
      <a href="javascript:bad()">Unsafe</a>
      <a href="https://example.invalid/">External</a>
      <img src="https://example.invalid/a.png"/>
      <svg xmlns="http://www.w3.org/2000/svg">
        <foreignObject><p>Hidden</p></foreignObject>
        <animate attributeName="href"/>
      </svg>`;
    const head = `
      <meta http-equiv="refresh" content="0;url=https://example.invalid/"/>
      <base href="https://example.invalid/"/>
      <style>p { background:url(https://example.invalid/a); }</style>`;
    const stylesheet = '<?xml-stylesheet href="https://example.invalid/style.xsl"?>';
    const book = await archive({ firstChapter: stylesheet + chapter(body, head) });
    const document = await book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`);
    const html = new XMLSerializer().serializeToString(document as never);
    expect(html).not.toMatch(/<script|<iframe|<form|foreignObject|<animate|onclick|autofocus|javascript:|xml-stylesheet|example\.invalid/);
    expect(html).toContain('Safe');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps internal Unicode fragments and encoded local resource paths', async () => {
    const book = await archive();
    expect(book.resolve('chapter%20two.xhtml#%D0%B3%D0%BB%D0%B0%D0%B2%D0%B0', `${READER_ORIGIN}/OPS/Text/one.xhtml`))
      .toBe(`${READER_ORIGIN}/OPS/Text/chapter%20two.xhtml#%D0%B3%D0%BB%D0%B0%D0%B2%D0%B0`);
    expect(book.resolve('#one', `${READER_ORIGIN}/OPS/Text/one.xhtml`)).toBe(`${READER_ORIGIN}/OPS/Text/one.xhtml#one`);
    expect(() => book.resolve('../../../outside', `${READER_ORIGIN}/OPS/Text/one.xhtml`)).toThrow();
    expect(() => book.resolve('data:text/html,bad')).toThrow('external-resource');
    await expect(book.request('https://example.invalid/package.opf')).rejects.toThrow('external-resource');
    await expect(book.request(book.packageUrl, 'blob')).rejects.toThrow('unsupported-request');
  });

  it('rejects encrypted, fixed-layout and empty/invalid spine books', async () => {
    await expect(archive({ files: { 'META-INF/encryption.xml': '<encryption/>' } })).rejects.toThrow('encrypted-book');
    const zip = await JSZip.loadAsync(await makeReaderEpub());
    const opf = await zip.file('OPS/package.opf')?.async('string');
    if (!opf) throw new Error('Missing fixture package');
    await expect(archive({ opf: opf.replace('</metadata>', '<meta property="rendition:layout">pre-paginated</meta></metadata>') })).rejects.toThrow('fixed-layout');
    await expect(archive({ opf: opf.replace('<itemref idref="one"/>', '<itemref idref="one" properties="rendition:layout-pre-paginated"/>') })).rejects.toThrow('fixed-layout');
    await expect(archive({ opf: opf.replace(/<itemref[^>]*\/>/g, '') })).rejects.toThrow('empty-spine');
    await expect(archive({ opf: opf.replace('idref="one"', 'idref="missing"') })).rejects.toThrow('invalid-spine');
    await expect(archive({ opf: opf.replace('href="Text/one.xhtml"', 'href="../../outside"') })).rejects.toThrow('archive-traversal');
  });

  it('rejects oversized input, excessive entries, unsafe XML and malformed chapters', async () => {
    const load = vi.spyOn(JSZip, 'loadAsync');
    await expect(ReaderArchive.open(new ArrayBuffer(MAX_EPUB_BYTES + 1), new AbortController().signal)).rejects.toThrow('too-large');
    expect(load).not.toHaveBeenCalled();
    const many = new JSZip();
    for (let i = 0; i <= 10_000; i++) many.file(`entry-${i}`, '');
    await expect(ReaderArchive.open(arrayBuffer(await many.generateAsync({ type: 'nodebuffer' })), new AbortController().signal)).rejects.toThrow('too-many-resources');
    await expect(archive({ container: '<!DOCTYPE container [<!ENTITY x "bad">]><container>&x;</container>' })).rejects.toThrow('unsafe-xml');
    const book = await archive({ firstChapter: '<html><head/></html>' });
    await expect(book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`)).rejects.toThrow('invalid-chapter');
  });

  it('stops an oversized XML entry while inflating it', async () => {
    const book = await archive({ firstChapter: chapter('<p>' + 'x'.repeat(MAX_READER_XML_BYTES) + '</p>') });
    await expect(book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`)).rejects.toThrow('resource-too-large');
    expect(created).toHaveLength(0);
  });

  it('drops oversized optional resources and revokes URLs on close and abort', async () => {
    const controller = new AbortController();
    const book = await archive({ files: { 'OPS/Images/cover.png': new Uint8Array(MAX_READER_RESOURCE_BYTES + 1) } }, controller.signal);
    const document = await book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`);
    expect(document.getElementsByTagName('img')[0]?.hasAttribute('src')).toBe(false);
    controller.abort();
    expect(blobs.size).toBe(0);
    await expect(book.request(book.packageUrl)).rejects.toMatchObject({ name: 'AbortError' });
    book.destroy();
  });

  it('breaks concurrent CSS import cycles without deadlock or duplicate URLs', async () => {
    const book = await archive({
      files: {
        'OPS/Styles/main.css': '@import "reset.CSS";',
        'OPS/Styles/reset.CSS': '@import "main.css";',
        'OPS/Text/chapter two.xhtml': chapter('<p>Second</p>', '<link rel="stylesheet" href="../Styles/reset.CSS"/>'),
      }
    });
    await Promise.all([
      book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`),
      book.requestChapter(`${READER_ORIGIN}/OPS/Text/chapter%20two.xhtml`),
    ]);
    expect(created.length).toBeLessThanOrEqual(3);
  });

  it('bounds the aggregate size of unique resources across chapters', async () => {
    const payload = new Uint8Array(MAX_READER_RESOURCE_BYTES);
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index < 9; index++) files[`OPS/Images/large-${index}.png`] = payload;
    const body = Array.from({ length: 9 }, (_, index) => `<img src="../Images/large-${index}.png"/>`).join('');
    const book = await archive({ firstChapter: chapter(body), files });
    const document = await book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`);
    const loaded = Array.from(document.getElementsByTagName('img')).filter(image => image.hasAttribute('src'));
    expect(loaded.length).toBe(7);
    expect(created.length).toBe(7);
  }, 15_000);

  it('cancels inflation after destroy without creating late blob URLs', async () => {
    const book = await archive({ files: { 'OPS/Images/cover.png': new Uint8Array(4 * 1024 * 1024) } });
    const loading = book.requestChapter(`${READER_ORIGIN}/OPS/Text/one.xhtml`);
    book.destroy();
    await expect(loading).rejects.toThrow();
    expect(created).toHaveLength(0);
    await expect(book.request(book.packageUrl)).rejects.toThrow('reader-closed');
  });
});

describe('logical EPUB chapters', () => {
  beforeEach(() => {
    // epub.js reads HTML lists through Element.children, which xmldom omits even on cloned nodes.
    const element = new DOMParser().parseFromString('<ol/>', 'application/xml').documentElement;
    const prototype = Object.getPrototypeOf(element);
    Object.defineProperty(prototype, 'children', {
      configurable: true,
      get(this: Element) {
        return Array.from(this.childNodes).filter(node => node.nodeType === 1);
      },
    });
    return () => { delete prototype.children; };
  });

  function navigation(links: string): string {
    return chapter(`<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol>${links}</ol></nav>`);
  }

  it.each(['nav', 'ncx'] as const)('keeps nested %s sections without extra opening chapters', async navigation => {
    const book = await engine({ navigation });
    const loading = book.logicalChapters();
    expect(book.logicalChapters()).toBe(loading);
    expect(await loading).toMatchObject([
      { start: { index: 0, fragment: '' }, label: 'First chapter', last: 0, tocIndex: 0 },
      { start: { index: 1, fragment: '' }, label: 'Second chapter', last: 1, tocIndex: 1 },
    ]);
    expect(created).toHaveLength(0);
  });

  it('splits one XHTML at real anchors, keeps the introduction and merges aliases in reading order', async () => {
    const book = await engine({
      firstChapter: chapter('<p>Intro</p><h2 id="a">A</h2><a name="b"/><p id="alias">B</p>'),
      files: { 'OPS/nav.xhtml': navigation(`
        <li><a href="Text/one.xhtml#b">B</a></li>
        <li><a href="Text/one.xhtml#a">A</a></li>
        <li><a href="Text/one.xhtml#alias">Alias</a></li>
        <li><a href="Text/one.xhtml#missing">Missing</a></li>
        <li><a href="Text/one.xhtml#a">Duplicate</a></li>
        <li><a href="Text/chapter%20two.xhtml">C</a></li>`) },
    });
    expect(await book.logicalChapters()).toMatchObject([
      { start: { index: 0, fragment: '' }, label: undefined, last: 0, stop: 'a' },
      { start: { index: 0, fragment: 'a' }, label: 'A', last: 0, stop: 'b' },
      { start: { index: 0, fragment: 'b' }, label: 'B', last: 0, stop: undefined },
      { start: { index: 1, fragment: '' }, label: 'C', last: 1 },
    ]);
  });

  it('continues a chapter across files up to the next anchor without changing physical CFI addresses', async () => {
    const book = await engine({ files: {
      'OPS/nav.xhtml': navigation(`
        <li><a href="Text/one.xhtml">A</a></li>
        <li><a href="Text/chapter%20two.xhtml#next">B</a></li>`),
      'OPS/Text/chapter two.xhtml': chapter('<p>Continuation</p><h2 id="next">Next</h2>'),
    } });
    expect(await book.logicalChapters()).toMatchObject([
      { start: { index: 0, fragment: '' }, last: 1, stop: 'next' },
      { start: { index: 1, fragment: 'next' }, last: 1 },
    ]);
    const cfi = 'epubcfi(/6/4[two]!/4/2/1:1)';
    expect(book.indexFromCfi(cfi)).toBe(1);
    await book.indexProgress();
    expect(book.progress(cfi)?.percent).toBeGreaterThan(0);
    expect(await book.chapter(1)).toContain('Continuation');
    expect(await book.chapter(1)).toContain('Next');
  });

  it('stops resolving fragment boundaries when the book is closed', async () => {
    const book = await engine({ navigation: 'ncx' });
    const pending = book.logicalChapters();
    book.destroy();
    await expect(pending).rejects.toThrow('reader-closed');
  });

  it('does not open chapter documents for file-level links', async () => {
    const request = vi.spyOn(ReaderArchive.prototype, 'requestIndexBody');
    const book = await engine({ files: {
      'OPS/nav.xhtml': navigation('<li><a href="Text/one.xhtml">Entire work</a></li>'),
    } });
    expect(await book.logicalChapters()).toMatchObject([{ start: { index: 0 }, last: 1 }]);
    expect(request).not.toHaveBeenCalled();
  });

  it('falls back to the spine when every fragment is missing', async () => {
    const book = await engine({ files: {
      'OPS/nav.xhtml': navigation('<li><a href="Text/one.xhtml#absent">Unusable</a></li>'),
    } });
    expect(await book.logicalChapters()).toMatchObject([
      { start: { index: 0, fragment: '' }, last: 0 },
      { start: { index: 1, fragment: '' }, last: 1 },
    ]);
  });
});

describe('EPUB engine structure', () => {
  it('reads NCX navigation and the spine without loading chapter DOM', async () => {
    const book = await engine({ navigation: 'ncx' });
    expect(book.title).toBe('Offline test book');
    expect(book.chapters.map(chapter => chapter.label)).toEqual(['First chapter', 'Second chapter']);
    expect(book.toc.map(entry => entry.depth)).toEqual([0, 1]);
    expect(book.target(book.toc[1]?.href ?? '')).toEqual({ index: 1, fragment: 'two' });
    expect(created).toHaveLength(0);
  });

  it.each(['none', 'missing', 'broken'] as const)('falls back to reading order for %s navigation', async navigation => {
    const book = await engine({ navigation });
    expect(book.chapters.map(chapter => chapter.label)).toEqual(['1', '2']);
    expect(book.toc).toHaveLength(2);
    expect((await book.logicalChapters()).map(item => item.start.index)).toEqual([0, 1]);
  });

  it('honors abort before opening and while a chapter is queued', async () => {
    const bytes = arrayBuffer(await makeReaderEpub());
    const controller = new AbortController();
    controller.abort();
    await expect(ReaderEngine.open(bytes, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const reading = new AbortController();
    const book = await ReaderEngine.open(bytes, reading.signal);
    resources.push(book);
    const pending = book.chapter(0);
    reading.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(created).toHaveLength(0);
  });

  it('renders one chapter at a time, recovers after a failed request and rejects invalid links/positions', async () => {
    const book = await engine();
    await expect(book.chapter(-1)).rejects.toThrow('missing-chapter');
    expect(await book.chapter(0)).toContain('Alpha reading text.');
    expect(await book.chapter(1)).toContain('Beta reading text.');
    expect(book.target('chapter%20two.xhtml#two')).toEqual({ index: 1, fragment: 'two' });
    expect(() => book.target('https://example.invalid/')).toThrow('external-resource');
    expect(() => book.target('missing.xhtml')).toThrow('missing-chapter');
    expect(() => book.indexFromCfi('invalid')).toThrow('invalid-position');
    book.destroy();
    await expect(book.chapter(0)).rejects.toThrow('reader-closed');
  });

  it('indexes detached chapters on demand without opening assets', async () => {
    const request = vi.spyOn(ReaderArchive.prototype, 'requestIndexBody');
    const book = await engine({
      firstChapter: chapter(
        `<p id="one">${'a'.repeat(768)}<em>${'b'.repeat(768)}</em>${'c'.repeat(768)}</p>`,
        '<link rel="stylesheet" href="../Styles/main.css"/>',
      ),
      files: { 'OPS/Text/chapter two.xhtml': chapter(`<p id="two">${'d'.repeat(3_072)}</p>`) },
    });
    const first = 'epubcfi(/6/2[one]!/4/2[one]/1:0)';
    const inline = 'epubcfi(/6/2[one]!/4/2[one]/2/1:0)';
    const afterInline = 'epubcfi(/6/2[one]!/4/2[one]/3:0)';
    const second = 'epubcfi(/6/4[two]!/4/2[two]/1:0)';
    expect(request).not.toHaveBeenCalled();
    expect(book.progress(first)).toBeUndefined();
    const indexing = book.indexProgress();
    expect(book.indexProgress()).toBe(indexing);
    await indexing;
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${READER_ORIGIN}/OPS/Text/one.xhtml`,
      `${READER_ORIGIN}/OPS/Text/chapter%20two.xhtml`,
    ]);
    expect(created).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(book.progress(first)).toEqual({ percent: 0, page: 1, total: 4 });
    expect(book.progress(inline)).toEqual({ percent: 14, page: 1, total: 4 });
    expect(book.progress(afterInline)).toEqual({ percent: 29, page: 2, total: 4 });
    expect(book.progress(second)).toEqual({ percent: 43, page: 2, total: 4 });
    expect(book.progress(afterInline, true)).toEqual({ percent: 29, page: 2, total: 4 });
    expect(book.progress(second, true)).toEqual({ percent: 100, page: 4, total: 4 });
    expect(book.progress(first)?.percent).toBe(0);
    expect(book.progress('epubcfi(/6/2[one]!/4/unknown:0)')).toBeUndefined();
    expect(await book.chapter(0)).toContain('blob:test-');
  });

  it('keeps trailing illustrations on the last reference page at an exact page boundary', async () => {
    const book = await engine({
      firstChapter: chapter(`<p>${'a'.repeat(1_500)}</p>`),
      files: { 'OPS/Text/chapter two.xhtml': chapter('<p><img src="../Images/cover.png"/></p>') },
    });
    await book.indexProgress();
    const illustration = 'epubcfi(/6/4[two]!/4/2/1:0)';
    expect(book.progress(illustration)).toEqual({ percent: 99, page: 1, total: 1 });
    expect(book.progress(illustration, true)).toEqual({ percent: 100, page: 1, total: 1 });
  });

  it('keeps image-only and malformed progress indexes separate from chapter rendering', async () => {
    const first = 'epubcfi(/6/2[one]!/4/1:0)';
    const imageOnly = await engine({
      firstChapter: chapter('<img src="../Images/cover.png"/><style>body{color: red}</style>'),
      files: {
        'OPS/Text/chapter two.xhtml': chapter('<svg xmlns="http://www.w3.org/2000/svg"><title>Cover</title></svg>'),
      },
    });
    await imageOnly.indexProgress();
    expect(imageOnly.progress(first)).toBeUndefined();
    expect(created).toHaveLength(0);
    expect(await imageOnly.chapter(0)).toContain('<img');

    const malformed = await engine({ files: { 'OPS/Text/chapter two.xhtml': chapter('<p/>').replace('</body>', '') } });
    await malformed.indexProgress();
    expect(malformed.progress(first)).toBeUndefined();
    expect(await malformed.chapter(0)).toContain('Alpha reading text.');
  });

  it('stops progress indexing when the reader closes mid-request', async () => {
    const requestIndexBody = ReaderArchive.prototype.requestIndexBody;
    const book = await engine();
    const request = vi.spyOn(ReaderArchive.prototype, 'requestIndexBody').mockImplementation(function (this: ReaderArchive, url) {
      const body = requestIndexBody.call(this, url);
      book.destroy();
      return body;
    });
    await book.indexProgress();
    expect(request).toHaveBeenCalledTimes(1);
    expect(book.progress('epubcfi(/6/2[one]!/4/1:0)')).toBeUndefined();
    expect(created).toHaveLength(0);
  });

  it('bounds text checkpoints across chapters', () => {
    const parsed = new globalThis.DOMParser().parseFromString(chapter(''), 'application/xml');
    const body = parsed.getElementsByTagName('body')[0];
    if (!body) throw new Error('Missing fixture body');
    body.textContent = 'a'.repeat(25_000 * 256);
    const index = new ReadingProgressIndex();
    for (let chapterIndex = 0; chapterIndex < 4; chapterIndex++) index.addChapter(body);
    expect(() => index.addChapter(body)).toThrow('progress-too-large');
  });
});
