import { MAX_EPUB_BYTES } from '../domain/epub-limits';

export const MAX_LIBRARY_JOBS = 2;
export const MAX_ACTIVE_EPUB_BYTES = MAX_EPUB_BYTES;

export interface WorkLease {
  release(): void;
  promote(): void;
}

/** Shared by views so cancelled native reads still count during a reopen. */
export class LibraryWorkBudget {
  private leases = new Set<{
    bytes: number;
    background: boolean;
  }>();
  private listeners = new Set<() => void>();
  private readerWaiters = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  acquire(bytes: number, background: boolean): WorkLease | undefined {
    // Let requested books claim capacity before indexing starts more reads.
    if (this.readerWaiters.size) return;
    return this.reserve(bytes, background);
  }

  private reserve(bytes: number, background: boolean): WorkLease | undefined {
    const reserved = Math.min(bytes, MAX_EPUB_BYTES);
    const used = [...this.leases].reduce((total, lease) => total + lease.bytes, 0);
    if (this.leases.size >= MAX_LIBRARY_JOBS || (this.leases.size && used + reserved > MAX_ACTIVE_EPUB_BYTES)
      || (background && [...this.leases].some(lease => lease.background))) return;
    const lease = { bytes: reserved, background };
    this.leases.add(lease);
    return {
      release: () => {
        if (this.leases.delete(lease)) this.notify();
      },
      promote: () => {
        if (lease.background) {
          lease.background = false;
          this.notify();
        }
      },
    };
  }

  waitForReader(bytes: number, signal: AbortSignal): Promise<WorkLease> {
    signal.throwIfAborted();
    const available = this.acquire(bytes, false);
    if (available) return Promise.resolve(available);
    return new Promise((resolve, reject) => {
      const attempt = () => {
        const lease = this.reserve(bytes, false);
        if (!lease) return;
        cleanup();
        resolve(lease);
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
        this.notify();
      };
      const cleanup = () => {
        this.readerWaiters.delete(attempt);
        signal.removeEventListener('abort', abort);
      };
      this.readerWaiters.add(attempt);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  private notify(): void {
    queueMicrotask(() => {
      for (const attempt of this.readerWaiters) attempt();
      for (const listener of this.listeners) listener();
    });
  }
}
