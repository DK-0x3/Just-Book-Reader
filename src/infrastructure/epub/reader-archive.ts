import JSZip from 'jszip';
import { MAX_EPUB_BYTES } from '../../domain/epub-limits';
import { boundedEntry, parseXml, resolveArchivePath } from './metadata';
import {
  MAX_CSS_IMPORT_DEPTH,
  MAX_CSS_REFERENCES,
  MAX_READER_ENTRIES,
  MAX_READER_RESOURCE_BYTES,
  MAX_READER_TOTAL_BYTES,
  MAX_READER_XML_BYTES,
  MAX_READER_XML_ELEMENTS,
  READER_CSP,
  READER_ORIGIN,
} from './reader-policy';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const ACTIVE_ELEMENTS = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'form', 'input', 'button', 'textarea', 'select', 'meta', 'base',
  'audio', 'video', 'source', 'track', 'foreignobject', 'animate',
  'animatemotion', 'animatetransform', 'set', 'include',
]);
const REMOVED_ATTRIBUTES = new Set([
  'srcdoc', 'srcset', 'ping', 'target', 'action', 'formaction', 'codebase',
  'archive', 'data', 'manifest', 'autofocus', 'is', 'download',
]);
const RESOURCE_ATTRIBUTES = new Set(['src', 'href', 'poster', 'background']);
const RESOURCE_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', css: 'text/css', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf',
};

function elements(parent: Document | Element, name = '*'): Element[] {
  return Array.from(parent.getElementsByTagNameNS('*', name));
}

function xml(text: string): XMLDocument {
  const document = parseXml(text.replace(/<!DOCTYPE\s+html\s*>/i, ''));
  const nodes = elements(document);
  if (nodes.length > MAX_READER_XML_ELEMENTS) throw new Error('too-many-elements');
  for (const node of [document, ...nodes]) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 7) node.removeChild(child);
    }
  }
  return document;
}

function tokens(element: Element, name: string): string[] {
  return (element.getAttribute(name) ?? '').trim().split(/\s+/).filter(Boolean);
}

function normalizeTableGroups(body: Element): void {
  for (const table of elements(body, 'table')) {
    if (table.namespaceURI && table.namespaceURI !== XHTML_NAMESPACE) continue;
    let group: Element | undefined;
    let child = table.firstChild;
    while (child) {
      const next = child.nextSibling;
      const name = child.nodeType === 1 ? (child as Element).localName : '';
      const groupName = name === 'tr' ? 'tbody' : name === 'col' ? 'colgroup' : undefined;
      if (groupName) {
        if (group?.localName !== groupName) {
          group = table.ownerDocument.createElementNS(table.namespaceURI, groupName);
          table.insertBefore(group, child);
        }
        group.appendChild(child);
      } else if (group && (child.nodeType === 8
        || (child.nodeType === 3 && /^[\t\n\r\f ]*$/.test(child.nodeValue ?? '')))) {
        group.appendChild(child);
      } else {
        group = undefined;
      }
      child = next;
    }
  }
}

function chapterStructure(document: XMLDocument): { head: Element; body: Element } {
  const root = document.documentElement;
  if (root.localName !== 'html') throw new Error('invalid-chapter');
  const head = elements(root, 'head').find(element => element.parentNode === root);
  const body = elements(root, 'body').find(element => element.parentNode === root);
  if (!head || !body) throw new Error('invalid-chapter');
  for (const element of elements(document)) {
    if (ACTIVE_ELEMENTS.has(element.localName.toLowerCase())) {
      element.parentNode?.removeChild(element);
    }
  }
  normalizeTableGroups(body);
  body.normalize();
  return { head, body };
}

/** All requests resolve to entries in this ZIP, including EPUB's virtual absolute URLs. */
export class ReaderArchive {
  readonly packageUrl: string;
  private readonly controller = new AbortController();
  private readonly urls = new Map<string, string>();
  private readonly assetJobs = new Map<string, Promise<string>>();
  private readonly byteJobs = new Map<string, Promise<Uint8Array>>();
  private readonly cssDependencies = new Map<string, Set<string>>();
  private readonly sizes = new Map<string, number>();
  private readonly metadata = new Map<string, XMLDocument>();
  private readonly abort = () => this.destroy();
  private usedBytes = 0;
  private readonly indexedBytes = { progress: 0, navigation: 0 };
  private disposed = false;

  private constructor(private zip: JSZip, private readonly signal: AbortSignal, packagePath: string) {
    this.packageUrl = this.url(packagePath);
    signal.addEventListener('abort', this.abort, { once: true });
  }

  static async open(data: ArrayBuffer, signal: AbortSignal): Promise<ReaderArchive> {
    signal.throwIfAborted();
    if (data.byteLength > MAX_EPUB_BYTES) throw new Error('too-large');
    const zip = await JSZip.loadAsync(data);
    signal.throwIfAborted();
    if (Object.keys(zip.files).length > MAX_READER_ENTRIES) throw new Error('too-many-resources');
    if (zip.file('META-INF/encryption.xml')) throw new Error('encrypted-book');
    const containerBytes = await boundedEntry(zip, 'META-INF/container.xml', MAX_READER_XML_BYTES, signal);
    const container = xml(new TextDecoder().decode(containerBytes));
    if (container.documentElement.localName !== 'container') throw new Error('invalid-container');
    const roots = elements(container, 'rootfile');
    const root = roots.find(element => element.getAttribute('media-type') === 'application/oebps-package+xml') ?? roots[0];
    const reference = root?.getAttribute('full-path');
    if (!reference) throw new Error('missing-package');
    const path = resolveArchivePath('', reference);
    const archive = new ReaderArchive(zip, signal, path);
    archive.sizes.set('META-INF/container.xml', containerBytes.length);
    archive.usedBytes = containerBytes.length;
    try {
      const document = xml(await archive.text(path));
      archive.validatePackage(document, path);
      await archive.prepareNavigation(document, path);
      archive.metadata.set(path, document);
      archive.check();
      return archive;
    } catch (error) {
      archive.destroy();
      throw error;
    }
  }

  private check(): void {
    this.signal.throwIfAborted();
    if (this.disposed) throw new Error('reader-closed');
  }

  private url(path: string): string {
    return `${READER_ORIGIN}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  private path(url: string): string {
    const parsed = new URL(url, READER_ORIGIN);
    if (parsed.origin !== READER_ORIGIN || parsed.username || parsed.password) throw new Error('external-resource');
    return resolveArchivePath('', parsed.pathname.slice(1));
  }

  resolve(reference: string, base = this.packageUrl): string {
    this.check();
    const fragment = reference.includes('#') ? decodeURIComponent(reference.slice(reference.indexOf('#') + 1)) : '';
    const path = reference.startsWith('#') ? this.path(base)
      : /^[a-z][a-z\d+.-]*:|^\//i.test(reference) ? this.path(reference)
        : resolveArchivePath(this.path(base), reference);
    return this.url(path) + (fragment ? `#${encodeURIComponent(fragment)}` : '');
  }

  private async bytes(path: string, limit: number): Promise<Uint8Array> {
    this.check();
    let job = this.byteJobs.get(path);
    if (!job) {
      job = boundedEntry(this.zip, path, limit, this.controller.signal).then(bytes => {
        this.check();
        if (!this.sizes.has(path)) {
          if (this.usedBytes + bytes.length > MAX_READER_TOTAL_BYTES) throw new Error('resource-too-large');
          this.usedBytes += bytes.length;
          this.sizes.set(path, bytes.length);
        }
        return bytes;
      });
      this.byteJobs.set(path, job);
    }
    try {
      const bytes = await job;
      if (bytes.length > limit) throw new Error('resource-too-large');
      return bytes;
    } finally {
      if (this.byteJobs.get(path) === job) this.byteJobs.delete(path);
    }
  }

  private async text(path: string): Promise<string> {
    return new TextDecoder().decode(await this.bytes(path, MAX_READER_XML_BYTES));
  }

  private validatePackage(document: XMLDocument, path: string): void {
    if (document.documentElement.localName !== 'package') throw new Error('invalid-package');
    const fixed = elements(document, 'meta').some(element =>
      (element.getAttribute('property') === 'rendition:layout' && element.textContent?.trim() === 'pre-paginated')
      || (element.getAttribute('name') === 'fixed-layout' && element.getAttribute('content') === 'true'));
    if (fixed) throw new Error('fixed-layout');
    const manifest = elements(document, 'manifest')[0];
    const items = manifest ? elements(manifest, 'item') : [];
    const ids = new Map<string, Element>();
    for (const item of items) {
      const id = item.getAttribute('id');
      const href = item.getAttribute('href');
      if (!id || !href || ids.has(id)) throw new Error('invalid-manifest');
      resolveArchivePath(path, href);
      ids.set(id, item);
    }
    const spine = elements(document, 'spine')[0];
    const references = spine ? elements(spine, 'itemref') : [];
    if (!references.length) throw new Error('empty-spine');
    for (const reference of references) {
      const item = ids.get(reference.getAttribute('idref') ?? '');
      if (!item || !['application/xhtml+xml', 'text/html'].includes(item.getAttribute('media-type') ?? '')) {
        throw new Error('invalid-spine');
      }
      if (tokens(reference, 'properties').includes('rendition:layout-pre-paginated')) throw new Error('fixed-layout');
    }
  }

  private async prepareNavigation(document: XMLDocument, packagePath: string): Promise<void> {
    const items = elements(document, 'item');
    const nav = items.find(item => tokens(item, 'properties').includes('nav'));
    const spine = elements(document, 'spine')[0];
    const ncx = items.find(item => item.getAttribute('id') === spine?.getAttribute('toc'));
    for (const item of [nav, ncx]) {
      const href = item?.getAttribute('href');
      if (!item || !href) continue;
      const path = resolveArchivePath(packagePath, href);
      try {
        this.metadata.set(path, xml(await this.text(path)));
        return;
      } catch (error) {
        this.check();
        if (!(error instanceof Error) || !['missing-resource', 'invalid-xml'].includes(error.message)) throw error;
        if (item === nav) item.setAttribute('properties', tokens(item, 'properties').filter(token => token !== 'nav').join(' '));
        else spine?.removeAttribute('toc');
      }
    }
  }

  request = async (url: string, type?: string | null): Promise<XMLDocument> => {
    this.check();
    if (type && !['xml', 'xhtml', 'html'].includes(type)) throw new Error('unsupported-request');
    const path = this.path(url);
    const cached = this.metadata.get(path);
    const document = cached ? cached.cloneNode(true) as XMLDocument : xml(await this.text(path));
    this.check();
    return document;
  };

  requestChapter = async (url: string): Promise<XMLDocument> => {
    const document = await this.request(url);
    await this.prepareChapter(document, this.path(url));
    this.check();
    return document;
  };

  async requestIndexBody(url: string, purpose: 'progress' | 'navigation' = 'progress'): Promise<Element> {
    this.check();
    // Indexing has its own budget so scanning later chapters cannot limit rendering.
    const remaining = MAX_READER_TOTAL_BYTES - this.indexedBytes[purpose];
    const bytes = await boundedEntry(this.zip, this.path(url), Math.min(remaining, MAX_READER_XML_BYTES), this.controller.signal);
    this.check();
    this.indexedBytes[purpose] += bytes.length;
    const document = xml(new TextDecoder().decode(bytes));
    return chapterStructure(document).body;
  }

  private async asset(base: string, reference: string, trail: readonly string[] = []): Promise<string> {
    this.check();
    if (reference.startsWith('#')) return reference;
    const path = resolveArchivePath(base, reference);
    if (trail.includes(path) || trail.length >= MAX_CSS_IMPORT_DEPTH) throw new Error('recursive-css');
    if (/\.css$/i.test(base) && /\.css$/i.test(path)) this.cssDependency(base, path);
    const existing = this.urls.get(path);
    if (existing) return existing;
    let job = this.assetJobs.get(path);
    if (!job) {
      job = this.createAsset(path, trail);
      this.assetJobs.set(path, job);
    }
    try {
      return await job;
    } finally {
      if (this.assetJobs.get(path) === job) this.assetJobs.delete(path);
    }
  }

  private cssDependency(base: string, path: string): void {
    // Concurrent loads can form a cycle across otherwise independent import chains.
    const pending = [path];
    const visited = new Set<string>();
    while (pending.length) {
      const next = pending.pop();
      if (!next || visited.has(next)) continue;
      if (next === base) throw new Error('recursive-css');
      visited.add(next);
      pending.push(...(this.cssDependencies.get(next) ?? []));
    }
    const dependencies = this.cssDependencies.get(base) ?? new Set<string>();
    dependencies.add(path);
    this.cssDependencies.set(base, dependencies);
  }

  private async createAsset(path: string, trail: readonly string[]): Promise<string> {
    const extension = path.split('.').pop()?.toLowerCase() ?? '';
    const mime = RESOURCE_MIMES[extension];
    if (!mime) throw new Error('unsupported-resource');
    const bytes = await this.bytes(path, MAX_READER_RESOURCE_BYTES);
    const body = extension === 'css'
      ? await this.css(new TextDecoder().decode(bytes), path, [...trail, path])
      : bytes.slice().buffer;
    this.check();
    const url = URL.createObjectURL(new Blob([body], { type: mime }));
    this.urls.set(path, url);
    return url;
  }

  private async css(text: string, base: string, trail: readonly string[] = []): Promise<string> {
    const pattern = /url\(\s*(['"]?)([^'"()]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/g;
    let output = '';
    let start = 0;
    let count = 0;
    for (const match of text.matchAll(pattern)) {
      if (++count > MAX_CSS_REFERENCES) throw new Error('too-many-css-references');
      output += text.slice(start, match.index);
      let url = '';
      try {
        url = await this.asset(base, (match[2] ?? match[4] ?? '').trim(), trail);
      } catch {
        this.check();
      }
      output += match[4] ? `@import url("${url}")` : `url("${url}")`;
      start = match.index + match[0].length;
    }
    return output + text.slice(start);
  }

  private async prepareChapter(document: XMLDocument, path: string): Promise<void> {
    const { head } = chapterStructure(document);
    for (const element of elements(document)) {
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.localName.toLowerCase();
        if (/^on/.test(name) || name.startsWith('data-jbr-') || REMOVED_ATTRIBUTES.has(name)) {
          element.removeAttributeNode(attribute);
          continue;
        }
        if (RESOURCE_ATTRIBUTES.has(name)) {
          try {
            const tag = element.localName.toLowerCase();
            if (tag === 'a' && name === 'href') {
              attribute.value = this.resolve(attribute.value, this.url(path));
            } else if (tag === 'link' && element.getAttribute('rel') !== 'stylesheet') {
              element.removeAttributeNode(attribute);
              continue;
            } else {
              attribute.value = await this.asset(path, attribute.value);
            }
            if (!attribute.value) element.removeAttributeNode(attribute);
          } catch {
            this.check();
            element.removeAttributeNode(attribute);
          }
        }
      }
      if (element.hasAttribute('style')) element.setAttribute('style', await this.css(element.getAttribute('style') ?? '', path));
      if (element.localName.toLowerCase() === 'style') element.textContent = await this.css(element.textContent ?? '', path);
    }
    const policy = document.createElementNS(XHTML_NAMESPACE, 'meta');
    policy.setAttribute('http-equiv', 'Content-Security-Policy');
    policy.setAttribute('content', READER_CSP);
    head.insertBefore(policy, head.firstChild);
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    this.signal.removeEventListener('abort', this.abort);
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.assetJobs.clear();
    this.byteJobs.clear();
    this.metadata.clear();
    this.cssDependencies.clear();
    this.sizes.clear();
    this.zip = new JSZip();
  }
}
