import type { App, TAbstractFile, TFile } from 'obsidian';
import { isEpubPath, type BookFile, type BookVault, type VaultChange } from '../domain/library';

function isFile(file: TAbstractFile | null): file is TFile {
  return file !== null && 'stat' in file && 'basename' in file;
}

export function describeBook(file: TFile): BookFile {
  return { path: file.path, name: file.basename, size: file.stat.size, mtime: file.stat.mtime };
}

export function createObsidianVault(app: App): BookVault {
  return {
    async list() {
      return app.vault.getFiles().filter(file => isEpubPath(file.path)).map(describeBook);
    },
    async read(book, signal) {
      signal.throwIfAborted();
      const file = app.vault.getAbstractFileByPath(book.path);
      if (!isFile(file) || file.stat.size !== book.size || file.stat.mtime !== book.mtime) {
        throw new Error('file-changed');
      }
      const data = await app.vault.readBinary(file);
      signal.throwIfAborted();
      if (app.vault.getAbstractFileByPath(book.path) !== file || file.stat.size !== book.size || file.stat.mtime !== book.mtime) {
        throw new Error('file-changed');
      }
      return data;
    },
    subscribe(listener: (change: VaultChange) => void) {
      const changed = (file: TFile) => {
        if (isEpubPath(file.path)) listener({ type: 'upsert', file: describeBook(file) });
      };
      const refs = [
        app.vault.on('create', file => {
          if (isFile(file)) changed(file);
        }),
        app.vault.on('modify', file => {
          if (isFile(file)) changed(file);
        }),
        app.vault.on('delete', file => {
          if (isFile(file)) listener({ type: 'remove', path: file.path });
          else listener({ type: 'reset' });
        }),
        app.vault.on('rename', (file, oldPath) => {
          if (!isFile(file)) listener({ type: 'reset' });
          else if (isEpubPath(file.path)) listener({ type: 'rename', oldPath, file: describeBook(file) });
          else listener({ type: 'remove', path: oldPath });
        }),
      ];
      return () => {
        for (const ref of refs) app.vault.offref(ref);
      };
    },
  };
}
