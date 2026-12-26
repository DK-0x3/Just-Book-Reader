import { describe, expect, it } from 'vitest';
import { buildOutline, normalizeTitle, visibleContents } from '../src/ui/chapter-contents';

describe('chapter contents', () => {
  const outline = buildOutline([
    { depth: 0, label: 'Part one', href: 'one' },
    { depth: 1, label: 'Section', href: 'one#a' },
    { depth: 2, label: 'Ёжик', href: 'one#b' },
    { depth: 1, label: 'Other', href: 'one#c' },
    { depth: 0, label: 'Part two', href: 'two' },
  ]);

  it('reveals matching descendants with ancestors and preserves the collapsed branches after search', () => {
    const expanded = new Set([0]);
    const results = visibleContents(outline, normalizeTitle('  ЕЖИК '), expanded);
    expect(results).toHaveLength(1);
    expect(results[0]?.children).toHaveLength(1);
    expect(results[0]?.children[0]?.children[0]).toMatchObject({ index: 2, href: 'one#b', matchesSearch: true });
    const restored = visibleContents(outline, '', expanded);
    expect(restored.map(row => row.index)).toEqual([0, 4]);
    expect(restored[0]?.children.map(row => row.index)).toEqual([1, 3]);
    expect(restored[0]?.children[0]?.children).toEqual([]);
  });

  it('keeps the active entry parent chain and excludes unrelated search results', () => {
    expect(outline.parents).toEqual([undefined, 0, 1, 0, undefined]);
    expect(visibleContents(outline, 'missing', new Set([0, 1]))).toEqual([]);
  });
});
