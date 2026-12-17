<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BookFile } from '../domain/library';
import type { GalleryTheme } from '../domain/preferences';
import type { ReaderTarget } from '../domain/reader';
import type { ReaderSettings } from '../domain/reader-settings';
import type { ReaderService, ReadingSession } from '../app/reader-service';
import ChapterContents from './ChapterContents.vue';
import { ChapterRenderer, type ReaderViewport, type RendererEvents } from './chapter-renderer';
import { ContinuousRenderer } from './continuous-renderer';
import Icon from './Icon.vue';

const AUTOSAVE_DELAY_MS = 600;
const PAGE_EDGE_WIDTH_PX = 64;
const props = defineProps<{
  file: BookFile;
  title: string;
  theme: GalleryTheme;
  settings: ReaderSettings;
  settingsVisible: boolean;
  mobile: boolean;
  service: ReaderService;
}>();
const emit = defineEmits<{
  close: [];
  settings: [trigger: HTMLButtonElement];
}>();
const { t } = useI18n({ useScope: 'global' });
const root = ref<HTMLElement>();
const frame = ref<HTMLIFrameElement>();
const scrollport = ref<HTMLElement>();
const back = ref<HTMLButtonElement>();
const contentsToggle = ref<HTMLButtonElement>();
const contentsId = useId();
const contentsOpen = ref(false);
const focusContentsSearch = ref(false);
const session = shallowRef<ReadingSession>();
const chapterIndex = ref(0);
const displayedSettings = shallowRef(props.settings);
const pageIndex = ref(0);
const pageCount = ref(1);
const hoveredEdge = ref<-1 | 1>();
const activeTocIndex = ref<number>();
const loading = ref(true);
const closing = ref(false);
const saving = ref(false);
const loadError = ref<string>();
const saveError = ref(false);
const positionWarning = ref(false);
const currentPosition = shallowRef<{ cfi: string; atEnd: boolean }>();
const progressIndex = ref<'pending' | 'indexing' | 'complete'>('pending');
let settingsCfi: string | undefined;
let openController: AbortController | undefined;
let renderer: ReaderViewport | undefined;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSavedCfi: string | undefined;
let lastSaveHadProgress = false;
let pendingSave: {
  cfi: string;
  hasProgress: boolean;
  promise: Promise<boolean>;
} | undefined;
let pendingSaves = 0;
let navigationRequestId = 0;
let navigationQueue = Promise.resolve();
let disposed = false;
let skipFinalSave = false;
let pendingNavigation: { target: ReaderTarget; cfi?: string; end?: boolean } = { target: { index: 0, fragment: '' } };

const chapterLabel = computed(() => session.value?.book.chapters[chapterIndex.value]?.label ?? '');
const wholeBook = computed(() => displayedSettings.value.scope === 'book');
const paginated = computed(() => displayedSettings.value.navigation === 'pages');
const continuous = computed(() => wholeBook.value && !paginated.value);
const toolbarUsesPages = computed(() => wholeBook.value && paginated.value);
const hasPreviousChapter = computed(() => chapterIndex.value > 0);
const hasNextChapter = computed(() => chapterIndex.value + 1 < (session.value?.book.chapters.length ?? 0));
const hasPreviousPage = computed(() => pageIndex.value > 0 || (wholeBook.value && hasPreviousChapter.value));
const hasNextPage = computed(() => pageIndex.value + 1 < pageCount.value || (wholeBook.value && hasNextChapter.value));
const previousDisabled = computed(() => loading.value
  || !(toolbarUsesPages.value ? hasPreviousPage.value : hasPreviousChapter.value));
const nextDisabled = computed(() => loading.value
  || !(toolbarUsesPages.value ? hasNextPage.value : hasNextChapter.value));
const previousEdgeDisabled = computed(() => loading.value || !hasPreviousPage.value);
const nextEdgeDisabled = computed(() => loading.value || !hasNextPage.value);
const progress = computed(() => {
  const position = currentPosition.value;
  if (!position || progressIndex.value !== 'complete') return undefined;
  return session.value?.book.progress(position.cfi, position.atEnd);
});
const progressLabel = computed(() => {
  const value = progress.value;
  if (!value) return undefined;
  return t('reader.bookPage', { page: value.page, total: value.total, percent: value.percent });
});
const loadErrorMessage = computed(() => {
  if (!loadError.value) return undefined;
  switch (loadError.value) {
    case 'too-large': return t('library.tooLarge');
    case 'encrypted-book': return t('reader.encrypted');
    case 'fixed-layout': return t('reader.fixedLayout');
    default: return t('reader.loadError');
  }
});

function clearAutosave(): void {
  clearTimeout(autosaveTimer);
  autosaveTimer = undefined;
}

function scheduleAutosave(): void {
  clearAutosave();
  autosaveTimer = setTimeout(() => {
    void flush();
  }, AUTOSAVE_DELAY_MS);
}

function recordPosition(cfi: string): void {
  currentPosition.value = { cfi, atEnd: renderer?.atBookEnd() ?? false };
}

function capturePosition(): string | undefined {
  const cfi = renderer?.capture();
  if (cfi) recordPosition(cfi);
  return currentPosition.value?.cfi;
}

function positionChanged(cfi: string, chapter: number): void {
  if (disposed) return;
  recordPosition(cfi);
  chapterIndex.value = chapter;
  scheduleAutosave();
}

function startProgressIndex(reading: ReadingSession): void {
  if (progressIndex.value !== 'pending') return;
  progressIndex.value = 'indexing';
  void reading.book.indexProgress().catch(() => {}).then(() => {
    if (disposed || session.value !== reading || openController?.signal.aborted) return;
    progressIndex.value = 'complete';
    if (progress.value && !saveError.value && !closing.value) scheduleAutosave();
  });
}

function flush(): Promise<boolean> {
  clearAutosave();
  if (!loading.value && !props.settingsVisible) capturePosition();
  const cfi = currentPosition.value?.cfi;
  const reading = session.value;
  if (!cfi || !reading) return Promise.resolve(true);
  const percent = progress.value?.percent;
  const hasProgress = percent !== undefined;
  // An index that finishes after the initial save can add progress to the same CFI once.
  if (pendingSave?.cfi === cfi && (pendingSave.hasProgress || !hasProgress)) return pendingSave.promise;
  if (!pendingSave && cfi === lastSavedCfi && (lastSaveHadProgress || !hasProgress)) return Promise.resolve(true);
  pendingSaves++;
  saving.value = true;
  const write = (async () => {
    try {
      await reading.save(cfi, percent);
      lastSavedCfi = cfi;
      lastSaveHadProgress = hasProgress;
      if (!disposed) saveError.value = false;
      return true;
    } catch {
      if (!disposed) saveError.value = true;
      return false;
    } finally {
      pendingSaves--;
      if (!disposed) saving.value = pendingSaves > 0;
    }
  })();
  pendingSave = { cfi, hasProgress, promise: write };
  void write.then(() => {
    if (pendingSave?.promise === write) pendingSave = undefined;
  });
  return write;
}

const rendererEvents: RendererEvents = {
  position: positionChanged,
  activeSection: index => {
    activeTocIndex.value = index;
  },
  keydown: onReaderKey,
  pointerMove: event => {
    updateHoveredEdge(event.pointerType, event.clientX, frame.value?.clientWidth ?? 0);
  },
  target: target => {
    void goTo(target);
  },
  page: (index, count) => {
    pageIndex.value = index;
    pageCount.value = count;
  },
};

async function mountRenderer(reading: ReadingSession, settings: ReaderSettings): Promise<void> {
  if (renderer && displayedSettings.value === settings) return;
  renderer?.destroy();
  renderer = undefined;
  displayedSettings.value = settings;
  await nextTick();
  if (disposed) return;
  if (!frame.value || !scrollport.value) throw new Error('missing-reader-viewport');
  renderer = continuous.value
    ? new ContinuousRenderer(scrollport.value, reading.book, rendererEvents, settings, t('reader.document'))
    : new ChapterRenderer(frame.value, reading.book, rendererEvents, settings);
}

function goTo(target: ReaderTarget, cfi?: string, end?: boolean): Promise<void> {
  const requestId = ++navigationRequestId;
  pendingNavigation = { target, cfi, end };
  const navigation = navigationQueue.then(async () => {
    const reading = session.value;
    if (disposed || requestId !== navigationRequestId || !reading) return;
    if (currentPosition.value && !loading.value) void flush();
    const focused = root.value?.ownerDocument.activeElement;
    if (focused && (focused === frame.value || scrollport.value?.contains(focused))) {
      root.value?.focus({ preventScroll: true });
    }
    loading.value = true;
    loadError.value = undefined;
    try {
      await mountRenderer(reading, props.settings);
      if (disposed || requestId !== navigationRequestId || !renderer) return;
      const restored = await renderer.render(target, cfi, end);
      if (disposed || requestId !== navigationRequestId) return;
      chapterIndex.value = target.index;
      if (!restored) positionWarning.value = true;
      startProgressIndex(reading);
    } catch (error) {
      if (disposed || requestId !== navigationRequestId || openController?.signal.aborted) return;
      loadError.value = error instanceof Error ? error.message : 'invalid-book';
    } finally {
      if (!disposed && requestId === navigationRequestId) loading.value = false;
    }
  });
  navigationQueue = navigation.catch(() => {});
  return navigation;
}

function stepChapter(direction: -1 | 1, end = false): void {
  if (loading.value) return;
  const next = chapterIndex.value + direction;
  if (next < 0 || next >= (session.value?.book.chapters.length ?? 0)) return;
  void goTo({ index: next, fragment: '' }, undefined, end);
}

function stepPage(direction: -1 | 1): void {
  if (loading.value || !paginated.value || !renderer) return;
  if (renderer.turnPage?.(direction)) return;
  if (wholeBook.value) stepChapter(direction, direction < 0);
}

function stepFromToolbar(direction: -1 | 1): void {
  if (toolbarUsesPages.value) stepPage(direction);
  else stepChapter(direction);
}

function updateHoveredEdge(pointerType: string, x: number, width: number): void {
  if (!paginated.value || props.mobile || pointerType === 'touch') return;
  hoveredEdge.value = x < PAGE_EDGE_WIDTH_PX ? -1 : width - x < PAGE_EDGE_WIDTH_PX ? 1 : undefined;
}

function hoverViewport(event: PointerEvent): void {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  updateHoveredEdge(event.pointerType, event.clientX - bounds.left, bounds.width);
}

function blockPageScroll(event: Event): void {
  if (paginated.value && !contentsOpen.value) event.preventDefault();
}

watch(() => props.settings, () => {
  const book = session.value?.book;
  if (!book) return;
  if (loading.value || !renderer) {
    const { target, cfi, end } = pendingNavigation;
    void goTo(target, cfi, end);
  } else {
    const cfi = props.settingsVisible ? settingsCfi ?? currentPosition.value?.cfi : capturePosition();
    const index = cfi ? book.indexFromCfi(cfi) : chapterIndex.value;
    void goTo({ index, fragment: '' }, cfi);
  }
});

async function start(): Promise<void> {
  navigationRequestId++;
  openController?.abort();
  renderer?.destroy();
  renderer = undefined;
  session.value?.destroy();
  session.value = undefined;
  openController = new AbortController();
  const signal = openController.signal;
  loading.value = true;
  loadError.value = undefined;
  saveError.value = false;
  positionWarning.value = false;
  currentPosition.value = undefined;
  progressIndex.value = 'pending';
  settingsCfi = undefined;
  lastSavedCfi = undefined;
  lastSaveHadProgress = false;
  try {
    const reading = await props.service.open(props.file, signal);
    if (disposed || signal.aborted) {
      reading.destroy();
      return;
    }
    session.value = reading;
    positionWarning.value = reading.positionError;
    let savedCfi = reading.position?.cfi;
    let initialChapterIndex = 0;
    if (savedCfi) {
      try {
        initialChapterIndex = reading.book.indexFromCfi(savedCfi);
      } catch {
        savedCfi = undefined;
        positionWarning.value = true;
      }
    }
    await goTo({ index: initialChapterIndex, fragment: '' }, savedCfi);
  } catch (error) {
    if (disposed || signal.aborted) return;
    loadError.value = error instanceof Error ? error.message : 'invalid-book';
    loading.value = false;
  }
}

function selectSection(href: string): void {
  const target = session.value?.book.target(href, chapterIndex.value);
  if (!target) return;
  closeContents();
  void goTo(target);
}

function toggleContents(event: MouseEvent): void {
  if (closeContents()) return;
  renderer?.updateActiveSection();
  focusContentsSearch.value = event.detail === 0;
  contentsOpen.value = true;
}

function closeContents(): boolean {
  if (!contentsOpen.value) return false;
  contentsOpen.value = false;
  void nextTick(() => contentsToggle.value?.focus({ preventScroll: true }));
  return true;
}

function onReaderKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || props.settingsVisible) return;
  if (event.key === 'Escape') {
    if (closeContents()) {
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  if (contentsOpen.value || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if ((event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable], [role="combobox"]')) return;
  if (!event.altKey && !paginated.value) return;
  event.preventDefault();
  event.stopPropagation();
  const direction = event.key === 'ArrowLeft' ? -1 : 1;
  if (event.altKey) stepChapter(direction);
  else stepPage(direction);
}

async function close(): Promise<void> {
  if (closing.value) return;
  closing.value = true;
  if (await flush()) emit('close');
  closing.value = false;
}

function retry(): void {
  if (session.value && renderer) {
    const { target, cfi, end } = pendingNavigation;
    void goTo(target, cfi, end);
  } else {
    void start();
  }
}

function openSettings(event: MouseEvent): void {
  contentsOpen.value = false;
  settingsCfi = loading.value ? pendingNavigation.cfi : capturePosition();
  emit('settings', event.currentTarget as HTMLButtonElement);
}

function pageHidden(): void {
  void flush();
}

function leaveWithoutSaving(): void {
  skipFinalSave = true;
  emit('close');
}

watch(() => props.theme, () => renderer?.updateTheme(), { flush: 'post' });

onMounted(() => {
  back.value?.focus();
  frame.value?.ownerDocument.defaultView?.addEventListener('pagehide', pageHidden);
  void start();
});

onBeforeUnmount(() => {
  if (!skipFinalSave) void flush();
  disposed = true;
  navigationRequestId++;
  clearAutosave();
  frame.value?.ownerDocument.defaultView?.removeEventListener('pagehide', pageHidden);
  openController?.abort();
  renderer?.destroy();
  session.value?.destroy();
});

defineExpose({ flush });
</script>

<template>
  <section
    ref="root"
    :class="$style.reader"
    data-testid="reader"
    :aria-label="t('reader.label')"
    :aria-busy="loading"
    tabindex="-1"
    @keydown="onReaderKey"
  >
    <header :class="$style.header">
      <button
        ref="back"
        :class="$style.control"
        type="button"
        :disabled="closing"
        @click="close"
      >
        <Icon name="back" />{{ t('reader.back') }}
      </button>
      <h1 :class="$style.title">{{ session?.book.title || title }}</h1>
      <span v-if="saving" role="status">{{ t('reader.saving') }}</span>
      <button
        :class="[$style.control, $style.settingsButton]"
        :aria-label="t('settings.title')"
        type="button"
        @click="openSettings"
      >
        <Icon name="settings" /><span>{{ t('settings.title') }}</span>
      </button>
    </header>
    <nav
      v-if="session"
      :class="$style.navigation"
      :aria-label="t('reader.navigation')"
    >
      <button
        :class="$style.control"
        type="button"
        :aria-disabled="previousDisabled"
        :aria-keyshortcuts="toolbarUsesPages ? 'ArrowLeft' : 'Alt+ArrowLeft'"
        :tabindex="previousDisabled ? -1 : undefined"
        @click="stepFromToolbar(-1)"
      >{{ t(toolbarUsesPages ? 'reader.previousPage' : 'reader.previous') }}</button>
      <button
        ref="contentsToggle"
        :class="$style.control"
        type="button"
        :aria-expanded="contentsOpen"
        :aria-controls="contentsOpen ? contentsId : undefined"
        :disabled="!session.book.toc.length"
        @click="toggleContents"
      >
        <Icon name="list" />{{ t('reader.contents') }}
      </button>
      <button
        :class="$style.control"
        type="button"
        :aria-disabled="nextDisabled"
        :aria-keyshortcuts="toolbarUsesPages ? 'ArrowRight' : 'Alt+ArrowRight'"
        :tabindex="nextDisabled ? -1 : undefined"
        @click="stepFromToolbar(1)"
      >{{ t(toolbarUsesPages ? 'reader.nextPage' : 'reader.next') }}</button>
    </nav>
    <div
      v-if="positionWarning"
      :class="$style.notice"
      role="status"
    >{{ t('reader.positionWarning') }}</div>
    <div
      v-if="saveError"
      :class="$style.notice"
      role="alert"
    >
      <p>{{ t('reader.saveError') }}</p>
      <button
        :class="$style.control"
        type="button"
        @click="flush"
      >{{ t('reader.retrySave') }}</button>
      <button
        :class="$style.control"
        type="button"
        @click="leaveWithoutSaving"
      >{{ t('reader.leaveWithoutSaving') }}</button>
    </div>
    <div
      v-if="loadErrorMessage"
      :class="$style.notice"
      role="alert"
    >
      <p>{{ loadErrorMessage }}</p>
      <button
        :class="$style.control"
        type="button"
        @click="retry"
      >{{ t('reader.retry') }}</button>
    </div>
    <p
      v-if="session"
      :class="$style.chapter"
      data-testid="reader-chapter"
    >{{ chapterLabel }}</p>
    <div
      :class="$style.viewport"
      @pointermove="hoverViewport"
      @pointerleave="hoveredEdge = undefined"
      @wheel="blockPageScroll"
      @touchmove="blockPageScroll"
    >
      <p
        v-if="loading"
        :class="$style.loading"
        role="status"
      >{{ t('reader.loading') }}</p>
      <iframe
        v-show="!continuous"
        ref="frame"
        :class="[$style.frame, { [$style.hidden]: loading || !session, [$style.paginated]: paginated }]"
        :title="t('reader.document')"
        referrerpolicy="no-referrer"
      />
      <div
        v-show="continuous"
        ref="scrollport"
        :class="[$style.scrollport, { [$style.hidden]: loading || !session }]"
        role="region"
        :aria-label="t('reader.document')"
        tabindex="0"
        data-testid="continuous-scroll"
      />
      <template v-if="session && paginated && !loadError && !contentsOpen">
        <button
          :class="[$style.edge, $style.previousEdge, { [$style.edgeVisible]: mobile || hoveredEdge === -1 }]"
          type="button"
          data-testid="reader-previous-edge"
          :aria-label="t('reader.previousPage')"
          :aria-disabled="previousEdgeDisabled"
          aria-keyshortcuts="ArrowLeft"
          :tabindex="previousEdgeDisabled ? -1 : undefined"
          @click="stepPage(-1)"
        >
          <Icon name="chevronRight" />
        </button>
        <button
          :class="[$style.edge, $style.nextEdge, { [$style.edgeVisible]: mobile || hoveredEdge === 1 }]"
          type="button"
          data-testid="reader-next-edge"
          :aria-label="t('reader.nextPage')"
          :aria-disabled="nextEdgeDisabled"
          aria-keyshortcuts="ArrowRight"
          :tabindex="nextEdgeDisabled ? -1 : undefined"
          @click="stepPage(1)"
        >
          <Icon name="chevronRight" />
        </button>
      </template>
      <ChapterContents
        v-if="contentsOpen && session"
        :id="contentsId"
        :entries="session.book.toc"
        :active-index="activeTocIndex"
        :busy="loading"
        :focus-search="focusContentsSearch"
        @select="selectSection"
        @close="closeContents"
      />
    </div>
    <footer v-if="session && !loadError" :class="$style.footer">
      <template v-if="progress">
        <div
          :class="$style.progress"
          role="progressbar"
          :aria-label="t('reader.progress')"
          :aria-valuenow="progress.percent"
          :aria-valuetext="progressLabel"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div :class="$style.progressValue" :style="{ width: `${progress.percent}%` }" />
        </div>
        <p aria-hidden="true">{{ progressLabel }}</p>
      </template>
      <p v-else role="status">{{ t(progressIndex === 'complete' ? 'reader.progressUnavailable' : 'reader.progressIndexing') }}</p>
    </footer>
  </section>
</template>

<style module lang="scss">
@use './controls';

.reader {
  display: flex;
  flex-direction: column;
  height: 100%;
  max-height: 100%;
  min-height: 320px;
  min-width: 0;
  color: var(--jbr-text);
  background: var(--jbr-background);
}

.header, .navigation {
  display: flex;
  flex: none;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--jbr-border);
}

.title {
  flex: 1 1 180px;
  min-width: 0;
  margin: 0;
  font-size: 18px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.control {
  @include controls.control;

  &[aria-disabled='true'] {
    opacity: .6;
    pointer-events: none;
  }
}

.settingsButton {
  --no-tooltip: true;
}

.chapter {
  flex: none;
  margin: 8px 20px;
  color: var(--jbr-muted);
  font-size: 12px;
}

.notice {
  flex: none;
  padding: 12px 20px;
  border-bottom: 1px solid var(--jbr-border);

  p {
    margin: 0 0 8px;
  }

  button {
    margin: 0 8px 4px 0;
  }
}

.viewport {
  position: relative;
  flex: 1;
  min-height: 180px;
}

.frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}

.paginated {
  touch-action: none;
}

.viewport button.edge {
  @include controls.control;
  position: absolute;
  top: 50%;
  width: 44px;
  height: 64px;
  padding: 0;
  transform: translateY(-50%);
  opacity: 0;
  pointer-events: none;

  &:focus-visible {
    opacity: .6;
  }

  &:is(.edgeVisible, :focus-visible):not([aria-disabled='true']) {
    opacity: 1;
    pointer-events: auto;
  }
}

.previousEdge {
  left: 6px;

  svg {
    transform: rotate(180deg);
  }
}

.nextEdge {
  right: 6px;
}

.scrollport {
  position: relative;
  box-sizing: border-box;
  height: 100%;
  overflow: auto;
  overflow-anchor: none;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;

  > iframe {
    display: block;
    width: 100%;
    border: 0;
  }
}

.hidden {
  visibility: hidden;
}

.loading {
  position: absolute;
  inset: 20px;
  color: var(--jbr-muted);
}

.footer {
  display: grid;
  flex: none;
  grid-template-rows: 3px auto;
  gap: 5px;
  padding: 6px 20px;
  border-top: 1px solid var(--jbr-border);
  color: var(--jbr-muted);
  font-size: 12px;
  line-height: 1.4;

  p {
    grid-row: 2;
    margin: 0;
    text-align: center;
  }
}

.progress {
  overflow: hidden;
  border-radius: 2px;
  background-color: var(--jbr-border);
}

.progressValue {
  height: 100%;
  background-color: var(--jbr-accent);
}

@container jbr-gallery (max-width: 540px) {
  .header, .navigation {
    padding: 12px;
    gap: 8px;
  }

  .settingsButton span {
    display: none;
  }

  .footer {
    padding-inline: 12px;
  }
}
</style>
