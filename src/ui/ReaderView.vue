<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BookFile } from '../domain/library';
import type { GalleryTheme } from '../domain/preferences';
import type { LogicalChapter, ReaderTarget } from '../domain/reader';
import type { ReaderSettings } from '../domain/reader-settings';
import type { ReaderService, ReadingSession } from '../app/reader-service';
import ChapterContents from './ChapterContents.vue';
import { ChapterRenderer, readerHostStyle, type ReaderViewport, type RendererEvents } from './chapter-renderer';
import { ChapterWindow } from './chapter-window';
import { ContinuousRenderer } from './continuous-renderer';
import { bindReaderTaps, readerTapAction } from './reader-tap';
import Icon from './Icon.vue';

const AUTOSAVE_DELAY_MS = 400;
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
const viewport = ref<HTMLElement>();
const titleId = useId();
const controlsHidden = ref(false);
const frame = ref<HTMLIFrameElement>();
const scrollport = ref<HTMLElement>();
const back = ref<HTMLButtonElement>();
const contentsToggle = ref<HTMLButtonElement>();
const contentsId = useId();
const contentsOpen = ref(false);
const focusContentsSearch = ref(false);
const session = shallowRef<ReadingSession>();
const spineIndex = ref(0);
const logicalChapters = shallowRef<readonly LogicalChapter[]>([]);
const logicalIndex = ref(0);
const currentChapter = computed(() => logicalChapters.value[logicalIndex.value]);
const displayedSettings = shallowRef(props.settings);
const textWidthStyle = computed(() => readerHostStyle(displayedSettings.value, props.mobile));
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
let removeTaps: (() => void) | undefined;
let openController: AbortController | undefined;
let renderer: ReaderViewport | undefined;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let latestWrite: Promise<void> | undefined;
let navigationRequestId = 0;
let navigationQueue = Promise.resolve();
let disposed = false;
let skipFinalSave = false;
let pendingNavigation: { target: ReaderTarget; cfi?: string; end?: boolean } = { target: { index: 0, fragment: '' } };

const contents = computed(() => {
  const book = session.value?.book;
  if (!book) return [];
  if (!logicalChapters.value.length) return book.toc;
  return logicalChapters.value.map(({ start, tocIndex, label }) => {
    const entry = tocIndex === undefined ? undefined : book.toc[tocIndex];
    return entry ?? { href: book.chapters[start.index]!.href, label: label ?? t('reader.frontMatter'), depth: 0 };
  });
});
const chapterLabel = computed(() => currentChapter.value
  ? contents.value[logicalIndex.value]?.label
  : session.value?.book.chapters[spineIndex.value]?.label ?? '');
const wholeBook = computed(() => displayedSettings.value.scope === 'book');
const paginated = computed(() => displayedSettings.value.navigation === 'pages');
const continuous = computed(() => !paginated.value && (wholeBook.value
  || logicalChapters.value.some(chapter => chapter.last > chapter.start.index)));
const toolbarUsesPages = computed(() => wholeBook.value && paginated.value);
const previousLabel = computed(() => t(toolbarUsesPages.value ? 'reader.previousPage' : 'reader.previous'));
const nextLabel = computed(() => t(toolbarUsesPages.value ? 'reader.nextPage' : 'reader.next'));
const chapterNumber = computed(() => wholeBook.value ? spineIndex.value : logicalIndex.value);
const chapterCount = computed(() => wholeBook.value ? session.value?.book.chapters.length ?? 0 : logicalChapters.value.length);
const hasPreviousChapter = computed(() => chapterNumber.value > 0);
const hasNextChapter = computed(() => chapterNumber.value + 1 < chapterCount.value);
const hasPreviousPage = computed(() => pageIndex.value > 0
  || spineIndex.value > (currentChapter.value?.start.index ?? 0));
const hasNextPage = computed(() => pageIndex.value + 1 < pageCount.value
  || spineIndex.value < (currentChapter.value?.last ?? chapterCount.value - 1));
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
  // Hidden workspace tabs have no viewport from which to compute a CFI or the book end.
  const cfi = root.value?.clientHeight ? renderer?.capture() : undefined;
  if (cfi) recordPosition(cfi);
  return currentPosition.value?.cfi;
}

function positionChanged(cfi: string, chapter: number): void {
  if (disposed || !root.value?.clientHeight) return;
  recordPosition(cfi);
  spineIndex.value = chapter;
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

async function flush(final = false): Promise<boolean> {
  clearAutosave();
  const reading = session.value;
  if (disposed || skipFinalSave) return true;
  if (final) skipFinalSave = true;
  if (!reading) return true;
  let write: Promise<void> | undefined;
  try {
    if (!loading.value && !props.settingsVisible) capturePosition();
    const cfi = currentPosition.value?.cfi;
    if (!cfi) return true;
    write = reading.save(cfi, progress.value?.percent);
    if (write !== latestWrite) {
      latestWrite = write;
      saving.value = true;
    }
    await write;
    if (!disposed && write === latestWrite) saveError.value = false;
    return true;
  } catch {
    if (!disposed && (!write || write === latestWrite)) saveError.value = true;
    return false;
  } finally {
    if (!disposed && write === latestWrite) saving.value = false;
  }
}

const rendererEvents: RendererEvents = {
  tap: props.mobile ? onTap : undefined,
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

async function mountRenderer(
  reading: ReadingSession,
  settings: ReaderSettings,
  chapterWindow?: ChapterWindow,
): Promise<void> {
  if (!chapterWindow && renderer && displayedSettings.value === settings) return;
  renderer?.destroy();
  renderer = undefined;
  displayedSettings.value = settings;
  await nextTick();
  if (disposed) return;
  if (!frame.value || !scrollport.value) throw new Error('missing-reader-viewport');
  renderer = continuous.value
    ? new ContinuousRenderer(scrollport.value, reading.book, rendererEvents, settings, titleId, chapterWindow)
    : new ChapterRenderer(frame.value, reading.book, rendererEvents, settings, false, chapterWindow);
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
      const settings = props.settings;
      const plan = settings.scope === 'chapters' ? await reading.book.logicalChapters() : [];
      if (disposed || requestId !== navigationRequestId) return;
      logicalChapters.value = plan;
      const chapterWindow = plan.length ? new ChapterWindow(plan, target, cfi) : undefined;
      await mountRenderer(reading, settings, chapterWindow);
      if (disposed || requestId !== navigationRequestId || !renderer) return;
      const restored = await renderer.render(target, cfi, end);
      if (disposed || requestId !== navigationRequestId) return;
      spineIndex.value = target.index;
      logicalIndex.value = chapterWindow?.index ?? 0;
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

function stepChapter(direction: -1 | 1): void {
  if (loading.value) return;
  const next = chapterNumber.value + direction;
  if (next < 0 || next >= chapterCount.value) return;
  void goTo(logicalChapters.value[next]?.start ?? { index: next, fragment: '' });
}

function stepPage(direction: -1 | 1): void {
  if (loading.value || !paginated.value || !renderer) return;
  if (renderer.turnPage?.(direction)) return;
  if (direction < 0 ? !hasPreviousPage.value : !hasNextPage.value) return;
  const index = spineIndex.value + direction;
  const start = currentChapter.value?.start;
  void goTo(start?.index === index ? start : { index, fragment: '' }, undefined, direction < 0);
}

function stepFromToolbar(direction: -1 | 1): void {
  if (toolbarUsesPages.value) stepPage(direction);
  else stepChapter(direction);
}

function onTap(x: number, y: number): void {
  if (disposed || !session.value || !root.value || loading.value || closing.value
    || contentsOpen.value || props.settingsVisible || loadError.value || saveError.value) return;
  const action = readerTapAction(x, y, root.value.getBoundingClientRect(), controlsHidden.value, paginated.value);
  if (action === 'toggle') controlsHidden.value = !controlsHidden.value;
  if (action === 'previous' && !previousEdgeDisabled.value) stepPage(-1);
  if (action === 'next' && !nextEdgeDisabled.value) stepPage(1);
}

function closePanels(): void {
  contentsOpen.value = false;
  controlsHidden.value = false;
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
    const index = cfi ? book.indexFromCfi(cfi) : spineIndex.value;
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
  logicalChapters.value = [];
  logicalIndex.value = 0;
  openController = new AbortController();
  const signal = openController.signal;
  loading.value = true;
  loadError.value = undefined;
  saveError.value = false;
  positionWarning.value = false;
  currentPosition.value = undefined;
  progressIndex.value = 'pending';
  settingsCfi = undefined;
  latestWrite = undefined;
  saving.value = false;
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

function selectSection(index: number): void {
  const entry = contents.value[index];
  if (!entry) return;
  const target = logicalChapters.value[index]?.start ?? session.value?.book.target(entry.href, spineIndex.value);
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
    if (closeContents() || controlsHidden.value) {
      controlsHidden.value = false;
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
  const saved = await flush();
  if (disposed) return;
  closing.value = false;
  if (saved) emit('close');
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

function visibilityChanged(): void {
  if (root.value?.ownerDocument.visibilityState === 'hidden') void flush();
}

function leaveWithoutSaving(): void {
  skipFinalSave = true;
  emit('close');
}

watch(() => props.theme, () => renderer?.updateTheme(), { flush: 'post' });

watch([loadError, saveError], ([load, save]) => {
  if (load || save) closePanels();
});

onMounted(() => {
  if (props.mobile && viewport.value) removeTaps = bindReaderTaps(viewport.value, onTap);
  back.value?.focus();
  const document = root.value?.ownerDocument;
  document?.addEventListener('visibilitychange', visibilityChanged);
  document?.defaultView?.addEventListener('pagehide', pageHidden);
  void start();
});

onBeforeUnmount(() => {
  void flush();
  disposed = true;
  removeTaps?.();
  navigationRequestId++;
  const document = root.value?.ownerDocument;
  document?.removeEventListener('visibilitychange', visibilityChanged);
  document?.defaultView?.removeEventListener('pagehide', pageHidden);
  openController?.abort();
  renderer?.destroy();
  session.value?.destroy();
});

defineExpose({ flush, closePanels });
</script>

<template>
  <section
    ref="root"
    :class="[$style.reader, { [$style.immersive]: mobile, [$style.compact]: controlsHidden }]"
    :aria-labelledby="titleId"
    :aria-busy="loading"
    tabindex="-1"
    @keydown="onReaderKey"
  >
    <header :class="$style.header" :inert="controlsHidden">
      <button
        ref="back"
        :class="$style.control"
        type="button"
        :aria-label="mobile ? t('reader.back') : undefined"
        :disabled="closing"
        @click="close"
      >
        <Icon name="back" /><span v-if="!mobile">{{ t('reader.back') }}</span>
      </button>
      <h1 :id="titleId" :class="$style.title">{{ session?.book.title || title }}</h1>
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
      :inert="controlsHidden"
      :aria-label="t('reader.navigation')"
    >
      <button
        :class="$style.control"
        type="button"
        :aria-label="mobile ? previousLabel : undefined"
        :aria-disabled="previousDisabled"
        :aria-keyshortcuts="toolbarUsesPages ? 'ArrowLeft' : 'Alt+ArrowLeft'"
        :tabindex="previousDisabled ? -1 : undefined"
        @click="stepFromToolbar(-1)"
      >
        <Icon v-if="mobile" name="chevronRight" />
        <span v-else>{{ previousLabel }}</span>
      </button>
      <button
        ref="contentsToggle"
        :class="$style.control"
        type="button"
        :aria-expanded="contentsOpen"
        :aria-controls="contentsOpen ? contentsId : undefined"
        :disabled="!contents.length"
        @click="toggleContents"
      >
        <Icon name="list" />{{ t('reader.contents') }}
      </button>
      <button
        :class="$style.control"
        type="button"
        :aria-label="mobile ? nextLabel : undefined"
        :aria-disabled="nextDisabled"
        :aria-keyshortcuts="toolbarUsesPages ? 'ArrowRight' : 'Alt+ArrowRight'"
        :tabindex="nextDisabled ? -1 : undefined"
        @click="stepFromToolbar(1)"
      >
        <Icon v-if="mobile" name="chevronRight" />
        <span v-else>{{ nextLabel }}</span>
      </button>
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
        @click="flush()"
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
    <div
      ref="viewport"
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
        :style="textWidthStyle"
        :class="[$style.frame, { [$style.hidden]: loading || !session, [$style.paginated]: paginated }]"
        :aria-labelledby="titleId"
        referrerpolicy="no-referrer"
      />
      <div
        v-show="continuous"
        ref="scrollport"
        :style="textWidthStyle"
        :class="[$style.scrollport, { [$style.hidden]: loading || !session }]"
        role="region"
        :aria-label="t('reader.document')"
        tabindex="0"
      />
      <template v-if="session && paginated && !loadError && !contentsOpen && !controlsHidden">
        <button
          :class="[$style.edge, $style.previousEdge, { [$style.edgeVisible]: mobile || hoveredEdge === -1 }]"
          type="button"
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
        :class="$style.contents"
        :entries="contents"
        :active-index="wholeBook ? activeTocIndex : logicalIndex"
        :busy="loading"
        :focus-search="focusContentsSearch"
        @select="selectSection"
        @close="closeContents"
      />
    </div>
    <div
      v-if="progress"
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
    <footer v-if="session && (!loadError || currentPosition)" :class="$style.footer">
      <span :class="$style.chapter">{{ chapterLabel }}</span>
      <div :class="$style.positionDetails">
        <span v-if="!wholeBook && !controlsHidden">
          {{ t('reader.chapterCount', { current: chapterNumber + 1, total: chapterCount }) }}
        </span>
        <span v-if="progress" aria-hidden="true">
          {{ controlsHidden ? t('reader.compactPage', { ...progress }) : progressLabel }}
        </span>
        <span v-else role="status">
          {{ t(progressIndex === 'complete' ? 'reader.progressUnavailable' : 'reader.progressIndexing') }}
        </span>
      </div>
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

.reader button.control {
  @include controls.control;

  &[aria-disabled='true'] {
    opacity: .6;
    pointer-events: none;
  }
}

.settingsButton {
  --no-tooltip: true;
}

.notice {
  flex: none;
  padding: 12px 20px;
  border-bottom: 1px solid var(--jbr-border);

  p {
    margin: 0 0 8px;
  }

  button.control {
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

  &::after {
    display: block;
    height: max(0px, 100% - var(--jbr-last-chapter-height, 100%));
    content: '';
  }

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
  grid-template-columns: minmax(0, 1fr);
  gap: 5px;
  padding: 6px 20px;
  color: var(--jbr-muted);
  font-size: 12px;
  line-height: 1.4;
  text-align: center;
}

.chapter {
  color: var(--jbr-text);
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.positionDetails {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 4px 18px;
}

.progress {
  flex: none;
  height: 3px;
  margin: 6px 20px 0;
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

  .progress {
    margin-inline: 12px;
  }
}

.immersive {
  --panel-background: color-mix(in srgb, var(--jbr-background) 90%, transparent);
  --panel-blur: blur(12px);
  position: relative;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 0;

  [data-theme='eink'] & {
    --panel-background: var(--jbr-background);
    --panel-blur: none;
  }

  .viewport {
    position: absolute;
    inset: 0;
    min-height: 0;
  }

  .frame, .scrollport, .scrollport > iframe {
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
  }

  .scrollport {
    scrollbar-gutter: auto;
  }

  .progress {
    position: absolute;
    z-index: 3;
    inset: 0 0 auto;
    margin: 0;
    border-radius: 0;
    pointer-events: none;
  }

  .header, .navigation, .footer, .notice {
    z-index: 2;
    background: var(--panel-background);
    -webkit-backdrop-filter: var(--panel-blur);
    backdrop-filter: var(--panel-blur);
  }

  .header, .navigation {
    flex-wrap: nowrap;
    gap: 8px;
    padding: 8px 12px;
    border: 0;
  }

  .header {
    padding-top: max(10px, env(safe-area-inset-top));
  }

  .title {
    flex-basis: 0;
    font-size: 15px;
    text-align: center;
  }

  .settingsButton span {
    display: none;
  }

  button.control {
    flex: none;
    min-width: 42px;
    padding: 9px;
  }

  .navigation {
    order: 1;
    margin-top: auto;
    justify-content: space-between;
    padding-bottom: 0;

    button:first-child svg {
      transform: rotate(180deg);
    }
  }

  .footer {
    order: 2;
    padding: 6px 12px max(8px, env(safe-area-inset-bottom));
  }

  .contents {
    z-index: 4;
    inset: calc(68px + env(safe-area-inset-top)) 8px calc(110px + env(safe-area-inset-bottom));
    width: auto;

    @media (max-height: 480px) {
      inset-block: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-bottom));
    }
  }

  &.compact {
    .header, .navigation {
      visibility: hidden;
      pointer-events: none;
    }

    .chapter, .notice {
      display: none;
    }

    .footer {
      padding-block: 4px max(4px, env(safe-area-inset-bottom));
      pointer-events: none;
    }
  }
}
</style>
