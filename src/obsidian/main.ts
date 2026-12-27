import { ItemView, Notice, Platform, Plugin, moment, type WorkspaceLeaf } from 'obsidian';
import { createApp, type App as VueApp } from 'vue';
import GalleryApp from '../ui/GalleryApp.vue';
import { createLocalization, type Localization } from '../i18n';
import './styles.scss';
import { LibraryService } from '../app/library-service';
import { createObsidianVault } from './vault';
import { readEpubMetadata } from '../infrastructure/epub/metadata';
import { PersistentLibraryCache } from '../infrastructure/cache/library-cache';
import { createObsidianCacheStorage } from './cache';
import { LibraryWorkBudget } from '../app/library-work-budget';
import { PreferencesService } from '../app/preferences-service';
import { createObsidianPreferencesStorage } from './preferences';
import { ReaderService } from '../app/reader-service';
import { ReaderEngine } from '../infrastructure/epub/reader-engine';
import { affectsBook, type Book } from '../domain/library';
import { BookReaderView, READER_TYPE } from './book-reader-view';

const VIEW_TYPE = 'just-book-reader-library';

class GalleryView extends ItemView {
  private vue?: VueApp;
  private service?: LibraryService;
  private gallery?: InstanceType<typeof GalleryApp>;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly cache: PersistentLibraryCache,
    private readonly budget: LibraryWorkBudget,
    private readonly preferences: PreferencesService,
    private readonly openBook: (book: Book) => void,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Just Book Reader';
  }

  getIcon(): string {
    return 'book-open';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('jbr-view-content');
    const vault = createObsidianVault(this.app);
    this.service = new LibraryService(vault, readEpubMetadata, this.cache, this.budget);
    this.vue = createApp(GalleryApp, {
      service: this.service,
      preferences: this.preferences,
      openBook: this.openBook,
    });
    this.vue.use(createLocalization(moment.locale()));
    this.gallery = this.vue.mount(this.contentEl) as InstanceType<typeof GalleryApp>;
  }

  refresh(): void {
    void this.gallery?.refreshPreferences();
  }

  async onClose(): Promise<void> {
    this.service?.destroy();
    this.vue?.unmount();
    this.vue = undefined;
    this.service = undefined;
    this.gallery = undefined;
    this.contentEl.removeClass('jbr-view-content');
    this.contentEl.empty();
  }
}

export default class JustBookReader extends Plugin {
  private cache?: PersistentLibraryCache;
  private budget = new LibraryWorkBudget();
  private galleryOpening?: Promise<void>;
  private bookOpenings = new Map<string, Promise<void>>();
  private activeReader?: BookReaderView;
  private unloading = false;
  private localization?: Localization;
  private preferences?: PreferencesService;

  async onload(): Promise<void> {
    const localization = this.localization = createLocalization(moment.locale());
    const directory = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const cache = this.cache = new PersistentLibraryCache(createObsidianCacheStorage(this.app.vault.adapter, directory));
    const preferences = this.preferences = new PreferencesService(createObsidianPreferencesStorage(this.app.vault.adapter, directory),
      Platform.isMobile ? 'mobile' : 'desktop');
    await preferences.load();
    if (this.unloading) return;
    const reader = new ReaderService(
      createObsidianVault(this.app), preferences.readingStore, ReaderEngine.open, this.budget,
    );
    this.registerView(VIEW_TYPE, leaf => new GalleryView(
      leaf, cache, this.budget, preferences, book => {
        void this.openBook(book).catch(() => {
          if (!this.unloading) new Notice(localization.global.t('reader.loadError'));
        });
      },
    ));
    this.registerView(READER_TYPE, leaf => new BookReaderView(
      leaf, reader, preferences, localization, () => this.returnToGallery(leaf),
      () => this.syncReader(),
    ));
    const { workspace, vault } = this.app;
    this.registerEvent(workspace.on('active-leaf-change', () => this.activeViewChanged()));
    workspace.onLayoutReady(() => this.activeViewChanged());
    this.registerEvent(vault.on('modify', file => this.closeChangedBooks(file.path)));
    this.registerEvent(vault.on('delete', file => this.closeChangedBooks(file.path)));
    this.registerEvent(vault.on('rename', (file, oldPath) => this.closeChangedBooks(oldPath, file.path)));
    const open = () => {
      void this.openGallery().catch(error => {
        console.error('Just Book Reader: unable to open library', error);
        new Notice(localization.global.t('errors.openLibrary'));
      });
    };
    this.addRibbonIcon('book-open', 'Just Book Reader', open);
    const command = this.addCommand({
      id: 'open-library',
      name: localization.global.t('commands.openLibrary'),
      callback: open,
    });
    const hostLocale = localization.global.locale.value;
    this.register(preferences.subscribe(({ language }) => {
      const locale = language === 'auto' ? hostLocale : language;
      if (localization.global.locale.value === locale) return;
      localization.global.locale.value = locale;
      command.name = localization.global.t('commands.openLibrary');
    }));
  }

  async openGallery(): Promise<void> {
    if (this.unloading) return;
    if (this.galleryOpening) return this.galleryOpening;
    this.galleryOpening = this.activateGallery();
    try {
      await this.galleryOpening;
    } finally {
      this.galleryOpening = undefined;
    }
  }

  private async activateGallery(): Promise<void> {
    let leaf: WorkspaceLeaf | undefined = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (this.unloading) {
      if (this.app.workspace.getLeavesOfType(VIEW_TYPE).includes(leaf)) leaf.detach();
      return;
    }
    await this.app.workspace.revealLeaf(leaf);
  }

  openBook(book: Book): Promise<void> {
    if (this.unloading) return Promise.resolve();
    const pending = this.bookOpenings.get(book.path);
    if (pending) return pending;
    const opening = this.activateBook(book).finally(() => {
      this.bookOpenings.delete(book.path);
    });
    this.bookOpenings.set(book.path, opening);
    return opening;
  }

  private async activateBook(book: Book): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(READER_TYPE).find(item => item.getViewState().state?.path === book.path);
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      try {
        await leaf.setViewState({
          type: READER_TYPE,
          active: true,
          state: { path: book.path, title: book.title, author: book.author ?? '' },
        });
      } catch (error) {
        leaf.detach();
        throw error;
      }
    }
    if (!workspace.getLeavesOfType(READER_TYPE).includes(leaf)) return;
    if (this.unloading) leaf.detach();
    else await workspace.revealLeaf(leaf);
  }

  private async returnToGallery(leaf: WorkspaceLeaf, fileChanged = false): Promise<void> {
    const path = leaf.getViewState().state?.path;
    try {
      await this.openGallery();
    } catch {
      if (!this.unloading && this.localization) new Notice(this.localization.global.t('errors.openLibrary'));
      if (!fileChanged) return;
    }
    if (!this.unloading && this.app.workspace.getLeavesOfType(READER_TYPE).includes(leaf)
      && leaf.getViewState().state?.path === path) leaf.detach();
  }

  private closeChangedBooks(...paths: string[]): void {
    if (this.unloading) return;
    const { workspace } = this.app;
    for (const leaf of workspace.getLeavesOfType(READER_TYPE)) {
      const path = leaf.getViewState().state?.path;
      if (typeof path !== 'string' || !paths.some(item => affectsBook(path, item))) continue;
      if (workspace.getActiveViewOfType(BookReaderView) === leaf.view) void this.returnToGallery(leaf, true);
      else leaf.detach();
    }
  }

  private activeViewChanged(): void {
    if (this.unloading) return;
    this.syncReader();
    this.app.workspace.getActiveViewOfType(GalleryView)?.refresh();
  }

  private syncReader(): void {
    if (this.unloading) return;
    const { workspace } = this.app;
    const view = workspace.getActiveViewOfType(BookReaderView);
    const reader = view?.ready ? view : undefined;
    if (this.activeReader && this.activeReader !== reader) {
      void this.activeReader.flush();
      this.activeReader.setActive(false);
    }
    this.activeReader = reader;
    reader?.setActive(true);
    workspace.containerEl.ownerDocument.body.classList.toggle('jbr-mobile-reader-active', Platform.isMobile && !!reader);
  }

  onunload(): void {
    this.unloading = true;
    this.activeReader = undefined;
    const { workspace } = this.app;
    workspace.containerEl.ownerDocument.body.classList.remove('jbr-mobile-reader-active');
    const closing = workspace.getLeavesOfType(READER_TYPE).map(leaf =>
      leaf.view instanceof BookReaderView ? leaf.view.onClose() : Promise.resolve());
    workspace.detachLeavesOfType(READER_TYPE);
    workspace.detachLeavesOfType(VIEW_TYPE);
    void Promise.allSettled(closing).then(async () => {
      await Promise.allSettled([this.preferences?.flush(), this.cache?.flush()]);
      this.preferences?.dispose();
      this.localization?.dispose();
      this.localization = undefined;
    });
  }
}
