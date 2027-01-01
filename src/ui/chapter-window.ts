import type { LogicalChapter, ReaderBook, ReaderTarget } from '../domain/reader';

export function findAnchor(document: Document, fragment: string): HTMLElement | undefined {
  return document.getElementById(fragment)
    ?? Array.from(document.getElementsByName(fragment)).find(element => element.localName === 'a');
}

function hide(node: Node): void {
  if (node.nodeType === 1) (node as Element).setAttribute('style', 'display:none!important');
  else if (node.nodeType === 3) node.nodeValue = '';
}

// Keep the original sibling indices used by EPUB CFI. Each frame owns a fresh copy.
function trimAt(body: HTMLElement, boundary: HTMLElement, before: boolean): void {
  if (!body.contains(boundary) || boundary === body) return;
  if (!before) hide(boundary);
  for (let node: Node | null = boundary; node && node !== body; node = node.parentNode) {
    const direction = before ? 'previousSibling' : 'nextSibling';
    for (let sibling = node[direction]; sibling; sibling = sibling[direction]) hide(sibling);
  }
}

export class ChapterWindow {
  private selectedIndex?: number;

  constructor(
    private readonly chapters: readonly LogicalChapter[],
    private readonly target: ReaderTarget,
    private readonly cfi?: string,
  ) {}

  get current(): LogicalChapter | undefined {
    return this.selectedIndex === undefined ? undefined : this.chapters[this.selectedIndex];
  }

  get index(): number {
    return this.selectedIndex ?? 0;
  }

  private resolve(book: ReaderBook, document: Document): number {
    const { index, fragment } = this.target;
    let point: Node | undefined = fragment ? findAnchor(document, fragment) : undefined;
    if (this.cfi) {
      try {
        point = book.range(this.cfi, document).startContainer;
      } catch {
        // The renderer reports a failed restore and opens the start of this section.
      }
    }
    let low = 0;
    let high = this.chapters.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      const { start } = this.chapters[middle]!;
      let reached = start.index <= index;
      if (start.index === index && start.fragment) {
        const anchor = findAnchor(document, start.fragment);
        reached = !!point && !!anchor && (anchor === point
          || Boolean(anchor.compareDocumentPosition(point) & Node.DOCUMENT_POSITION_FOLLOWING));
      }
      if (reached) low = middle;
      else high = middle;
    }
    return low;
  }

  prepare(book: ReaderBook, document: Document, index: number): void {
    this.selectedIndex ??= this.resolve(book, document);
    const { start, last, stop } = this.chapters[this.selectedIndex]!;
    if (start.index === index && start.fragment) {
      const anchor = findAnchor(document, start.fragment);
      if (anchor) trimAt(document.body, anchor, true);
    }
    if (last === index && stop) {
      const anchor = findAnchor(document, stop);
      if (anchor) trimAt(document.body, anchor, false);
    }
  }
}
