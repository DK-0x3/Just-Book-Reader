import {
  ItemView,
  Notice,
  TFile,
  moment,
  type ViewStateResult,
  type WorkspaceLeaf,
} from 'obsidian';
import { createApp, type App as VueApp } from 'vue';
import { isRecord } from '../app/preferences';
import type { PreferencesService } from '../app/preferences-service';
import type { ReaderService } from '../app/reader-service';
import { isEpubPath } from '../domain/library';
import { createLocalization, type Localization } from '../i18n';
import ReaderPage from '../ui/ReaderPage.vue';
import { describeBook } from './vault';

export const READER_TYPE = 'just-book-reader-book';
let viewId = 0;

export class BookReaderView extends ItemView {
  private vue?: VueApp;
  private page?: InstanceType<typeof ReaderPage>;
  private state = { path: '', title: '', author: '' };
  private revision = 0;
  private clearing?: Promise<void>;
  private closed = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: ReaderService,
    private readonly preferences: PreferencesService,
    private readonly localization: Localization,
    private readonly back: () => void,
    private readonly syncReader: () => void,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return READER_TYPE;
  }

  getDisplayText(): string {
    return this.state.title || 'Just Book Reader';
  }

  getIcon(): string {
    return 'book-open';
  }

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  get ready(): boolean {
    return !!this.page;
  }

  setActive(active: boolean): void {
    this.page?.setActive(active);
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    if (this.closed) return;
    const revision = ++this.revision;
    const data = isRecord(state) ? state : {};
    const path = typeof data.path === 'string' ? data.path : '';
    if (path !== this.state.path || !this.vue || this.clearing) {
      await this.clear();
      if (this.closed || revision !== this.revision) return;
      const file = isEpubPath(path) ? this.app.vault.getAbstractFileByPath(path) : null;
      const fallback = file instanceof TFile ? file.basename : path.split('/').pop() ?? '';
      this.state = {
        path,
        title: typeof data.title === 'string' && data.title.trim() ? data.title.slice(0, 2048) : fallback,
        author: typeof data.author === 'string' ? data.author.slice(0, 2048) : '',
      };
      if (file instanceof TFile) {
        this.contentEl.addClass('jbr-view-content');
        this.vue = createApp(ReaderPage, {
          book: { ...describeBook(file), title: this.state.title },
          service: this.service,
          preferences: this.preferences,
          hostBody: this.contentEl.ownerDocument.body,
          onClose: this.back,
        });
        this.vue.config.idPrefix = `jbr-reader-${++viewId}`;
        this.vue.use(createLocalization(moment.locale()));
        this.page = this.vue.mount(this.contentEl) as InstanceType<typeof ReaderPage>;
        this.syncReader();
      } else {
        this.contentEl.setText(this.localization.global.t('reader.missingFile'));
      }
    }
    await super.setState(this.getState(), result);
  }

  flush(final = false): Promise<boolean> {
    return this.page?.flush(final) ?? Promise.resolve(true);
  }

  private clear(): Promise<void> {
    if (this.clearing) return this.clearing;
    const saving = this.flush(true);
    if (this.page) {
      this.page.setActive(false);
      this.page = undefined;
      this.syncReader();
    }
    return this.clearing = saving.then(saved => {
      if (!saved) new Notice(this.localization.global.t('reader.saveError'));
    }).finally(() => {
      this.vue?.unmount();
      this.vue = undefined;
      this.contentEl.removeClass('jbr-view-content');
      this.contentEl.empty();
      this.clearing = undefined;
    });
  }

  onClose(): Promise<void> {
    this.closed = true;
    return this.clear();
  }
}
