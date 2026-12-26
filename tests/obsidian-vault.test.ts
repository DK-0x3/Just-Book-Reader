import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { createObsidianVault } from '../src/obsidian/vault';

function fixture(path = 'Books/book.epub') {
  return { path, basename: 'book', stat: { size: 4, mtime: 1 } };
}

describe('Obsidian binary adapter', () => {
  it('lists only EPUB files, including uppercase extensions, without reading bytes', async () => {
    const readBinary = vi.fn();
    const getFiles = () => ['Books/book.EPUB', 'note.md', 'book.epub.zip'].map(fixture);
    const vault = createObsidianVault({ vault: { getFiles, readBinary } } as unknown as App);
    expect(await vault.list()).toEqual([{ path: 'Books/book.EPUB', name: 'book', size: 4, mtime: 1 }]);
    expect(readBinary).not.toHaveBeenCalled();
  });

  it('reads the current TFile and rejects changed, missing and cancelled reads', async () => {
    const file = fixture();
    const data = new ArrayBuffer(4);
    const getAbstractFileByPath = vi.fn((): ReturnType<typeof fixture> | null => file);
    const readBinary = vi.fn(async () => data);
    const vault = createObsidianVault({ vault: { getAbstractFileByPath, readBinary } } as unknown as App);
    const book = { path: file.path, name: file.basename, size: 4, mtime: 1 };
    const signal = new AbortController().signal;
    expect(await vault.read(book, signal)).toBe(data);
    expect(getAbstractFileByPath).toHaveBeenCalledWith(book.path);
    expect(readBinary).toHaveBeenCalledWith(file);
    await expect(vault.read({ ...book, mtime: 2 }, signal)).rejects.toThrow('file-changed');
    getAbstractFileByPath.mockReturnValueOnce(null);
    await expect(vault.read(book, signal)).rejects.toThrow('file-changed');
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(vault.read(book, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(readBinary).toHaveBeenCalledOnce();
  });

  it('does not return binary data that arrives after cancellation', async () => {
    const file = fixture();
    let finish!: (data: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    const vault = createObsidianVault({ vault: {
      getAbstractFileByPath: () => file, readBinary: () => pending,
    } } as unknown as App);
    const controller = new AbortController();
    const reading = vault.read({ path: file.path, name: file.basename, size: 4, mtime: 1 }, controller.signal);
    controller.abort();
    finish(new ArrayBuffer(4));
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects bytes if the file changes while native IO is in progress', async () => {
    const file = fixture();
    const vault = createObsidianVault({ vault: {
      getAbstractFileByPath: () => file,
      readBinary: async () => { file.stat.mtime = 2; return new ArrayBuffer(4); },
    } } as unknown as App);
    await expect(vault.read({ path: file.path, name: file.basename, size: 4, mtime: 1 }, new AbortController().signal))
      .rejects.toThrow('file-changed');
  });
});
