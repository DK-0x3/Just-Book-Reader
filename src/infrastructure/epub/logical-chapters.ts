import type { LogicalChapter, ReaderBook, ReaderTarget } from '../../domain/reader';

interface Boundary extends ReaderTarget {
  readonly tocIndex: number;
}

// Count reading content between anchors so aliases and empty headings do not create empty chapters.
function anchorOffsets(body: Element, fragments: Set<string>): Map<string, number> {
  const offsets = new Map<string, number>([['', 0]]);
  let offset = 0;
  let node: Node | null = body;
  while (node) {
    let skipChildren = false;
    if (node.nodeType === 1) {
      const element = node as Element;
      skipChildren = ['style', 'title', 'desc', 'template'].includes(element.localName);
      for (const key of [element.getAttribute('id'), element.localName === 'a' && element.getAttribute('name')]) {
        if (key && fragments.has(key) && !offsets.has(key)) offsets.set(key, offset);
      }
      if (['img', 'svg', 'image', 'math', 'hr'].includes(element.localName)) offset++;
    } else if (node.nodeType === 3 && node.nodeValue?.trim()) offset++;
    if (!skipChildren && node.firstChild) {
      node = node.firstChild;
      continue;
    }
    while (node && node !== body && !node.nextSibling) node = node.parentNode;
    node = node && node !== body ? node.nextSibling : null;
  }
  for (const [key, value] of offsets) {
    if (key && value === offset && offset > 0) offsets.delete(key);
  }
  return offsets;
}

export async function logicalChapters(
  book: Pick<ReaderBook, 'chapters' | 'toc' | 'target'>,
  readBody: (index: number) => Promise<Element>,
): Promise<readonly LogicalChapter[]> {
  const groups = new Map<number, Boundary[]>();
  book.toc.forEach(({ href }, tocIndex) => {
    const target = book.target(href);
    const group = groups.get(target.index) ?? [];
    group.push({ ...target, tocIndex });
    groups.set(target.index, group);
  });

  const starts: Boundary[] = [];
  for (const { index } of book.chapters) {
    const group = groups.get(index);
    if (!group) continue;
    const fragments = new Set(group.map(entry => entry.fragment).filter(Boolean));
    const offsets = fragments.size ? anchorOffsets(await readBody(index), fragments) : new Map([['', 0]]);
    const unique = new Map<number, Boundary>();
    for (const entry of group) {
      const offset = offsets.get(entry.fragment);
      if (offset === undefined || unique.has(offset)) continue;
      unique.set(offset, offset === 0 ? { ...entry, fragment: '' } : entry);
    }
    for (const offset of [...unique.keys()].sort((a, b) => a - b)) starts.push(unique.get(offset)!);
  }

  if (!starts.length) return spineChapters(book.chapters);
  if (starts[0]?.index !== 0 || starts[0].fragment) {
    starts.unshift({ index: 0, fragment: '', tocIndex: -1 });
  }
  return starts.map(({ index, fragment, tocIndex }, number) => {
    const next = starts[number + 1];
    return {
      start: { index, fragment },
      last: next ? next.index - (next.fragment ? 0 : 1) : book.chapters.length - 1,
      stop: next?.fragment || undefined,
      tocIndex: tocIndex >= 0 ? tocIndex : undefined,
      label: book.toc[tocIndex]?.label,
    };
  });
}

export function spineChapters(chapters: ReaderBook['chapters']): LogicalChapter[] {
  return chapters.map(({ index, label }) => ({ start: { index, fragment: '' }, last: index, label }));
}
