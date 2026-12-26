import type { TocEntry } from '../domain/reader';

export interface ContentsRow extends TocEntry {
  index: number;
  hasChildren: boolean;
  matchesSearch?: boolean;
  children: ContentsRow[];
}

export function normalizeTitle(title: string): string {
  return title.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();
}

export function buildOutline(entries: readonly TocEntry[]) {
  const roots: ContentsRow[] = [];
  const parents: (number | undefined)[] = [];
  const ancestors: ContentsRow[] = [];

  entries.forEach((entry, index) => {
    while (ancestors.length && (ancestors.at(-1)?.depth ?? 0) >= entry.depth) ancestors.pop();
    const parent = ancestors.at(-1);
    const row: ContentsRow = { ...entry, index, hasChildren: false, children: [] };
    parents.push(parent?.index);
    if (parent) {
      parent.hasChildren = true;
      parent.children.push(row);
    } else {
      roots.push(row);
    }
    ancestors.push(row);
  });
  return { entries, roots, parents };
}

export function visibleContents(
  outline: ReturnType<typeof buildOutline>,
  term: string,
  expanded: ReadonlySet<number>,
): ContentsRow[] {
  const matches = new Set<number>();
  const included = new Set<number>();
  if (term) {
    outline.entries.forEach((entry, index) => {
      if (!normalizeTitle(entry.label).includes(term)) return;
      matches.add(index);
      for (let i: number | undefined = index; i !== undefined && !included.has(i); i = outline.parents[i]) {
        included.add(i);
      }
    });
  }

  function filter(rows: readonly ContentsRow[]): ContentsRow[] {
    return rows.flatMap(row => {
      if (term && !included.has(row.index)) return [];
      const showChildren = Boolean(term) || expanded.has(row.index);
      return [{ ...row, matchesSearch: matches.has(row.index), children: showChildren ? filter(row.children) : [] }];
    });
  }
  return filter(outline.roots);
}
