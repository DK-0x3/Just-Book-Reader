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
const props = defineProps<{
  file: BookFile;
  title: string;
  theme: GalleryTheme;
  settings: ReaderSettings;
  settingsVisible: boolean;
  service: ReaderService;
}>();
const emit = defineEmits<{
  close: [];
  settings: [trigger: HTMLButtonElement];
}>();
const { t } = useI18n({ useScope: 'global' });
const frame = ref<HTMLIFrameElement>();
const scrollport = ref<HTMLElement>();
const back = ref<HTMLButtonElement>();
const contentsToggle = ref<HTMLButtonElement>();
const contentsId = useId();
const contentsOpen = ref(false);
const focusContentsSearch = ref(false);
const session = shallowRef<ReadingSession>();
const chapterIndex = ref(0);
const displayedMode = ref<ReaderSettings['mode']>(props.settings.mode);
const pageIndex = ref(0);
const pageCount = ref(1);
const activeTocIndex = ref<number>();
const loading = ref(true);
const closing = ref(false);
const saving = ref(false);
const loadError = ref<string>();
const saveError = ref(false);
const positionWarning = ref(false);
let currentCfi: string | undefined;
let settingsCfi: string | undefined;
let openController: AbortController | undefined;
let renderer: ReaderViewport | undefined;
let rendererSettings: ReaderSettings | undefined;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSavedCfi: string | undefined;
let pendingSave: {
  cfi: string;
  promise: Promise<boolean>;
} | undefined;
let pendingSaves = 0;
let navigationRequestId = 0;
let navigationQueue = Promise.resolve();
let disposed = false;
let skipFinalSave = false;
let pendingNavigation: { target: ReaderTarget; cfi?: string; end?: boolean } = { target: { index: 0, fragment: '' } };

const chapterLabel = computed(() => session.value?.book.chapters[chapterIndex.value]?.label ?? '');
const atBeginning = computed(() => chapterIndex.value === 0
  && (displayedMode.value !== 'pages' || pageIndex.value === 0));
const atEnd = computed(() => chapterIndex.value >= (session.value?.book.chapters.length ?? 0) - 1
  && (displayedMode.value !== 'pages' || pageIndex.value >= pageCount.value - 1));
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

function positionChanged(cfi: string, chapter: number): void {
  if (disposed) return;
  currentCfi = cfi;
  chapterIndex.value = chapter;
  clearAutosave();
  autosaveTimer = setTimeout(() => {
    void flush();
  }, AUTOSAVE_DELAY_MS);
}

function flush(): Promise<boolean> {
  clearAutosave();
  if (!loading.value && !props.settingsVisible) currentCfi = renderer?.capture() ?? currentCfi;
  const cfi = currentCfi;
  const reading = session.value;
  if (!cfi || !reading) return Promise.resolve(true);
  if (pendingSave?.cfi === cfi) return pendingSave.promise;
  if (!pendingSave && cfi === lastSavedCfi) return Promise.resolve(true);
  pendingSaves++;
  saving.value = true;
  const write = (async () => {
    try {
      await reading.save(cfi);
      lastSavedCfi = cfi;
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
  pendingSave = { cfi, promise: write };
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
  escape: closeContents,
  target: target => {
    void goTo(target);
  },
  page: (index, count) => {
    pageIndex.value = index;
    pageCount.value = count;
  },
};

async function mountRenderer(reading: ReadingSession, settings: ReaderSettings): Promise<void> {
  if (renderer && rendererSettings === settings) return;
  renderer?.destroy();
  renderer = undefined;
  displayedMode.value = settings.mode;
  await nextTick();
  if (disposed) return;
  if (!frame.value || !scrollport.value) throw new Error('missing-reader-viewport');
  renderer = settings.mode === 'scroll'
    ? new ContinuousRenderer(scrollport.value, reading.book, rendererEvents, settings, t('reader.document'))
    : new ChapterRenderer(frame.value, reading.book, rendererEvents, settings);
  rendererSettings = settings;
}

function goTo(target: ReaderTarget, cfi?: string, end?: boolean): Promise<void> {
  const requestId = ++navigationRequestId;
  pendingNavigation = { target, cfi, end };
  const navigation = navigationQueue.then(async () => {
    const reading = session.value;
    if (disposed || requestId !== navigationRequestId || !reading) return;
    if (currentCfi && !loading.value) void flush();
    loading.value = true;
    loadError.value = undefined;
    try {
      await mountRenderer(reading, props.settings);
      if (disposed || requestId !== navigationRequestId || !renderer) return;
      const restored = await renderer.render(target, cfi, end);
      if (disposed || requestId !== navigationRequestId) return;
      chapterIndex.value = target.index;
      if (!restored) positionWarning.value = true;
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

function step(direction: -1 | 1): void {
  if (loading.value) return;
  if (displayedMode.value === 'pages' && renderer?.turnPage?.(direction)) return;
  const next = chapterIndex.value + direction;
  if (next < 0 || next >= (session.value?.book.chapters.length ?? 0)) return;
  void goTo({ index: next, fragment: '' }, undefined, displayedMode.value === 'pages' && direction < 0);
}

watch(() => props.settings, () => {
  const book = session.value?.book;
  if (!book) return;
  if (loading.value || !renderer) {
    const { target, cfi, end } = pendingNavigation;
    void goTo(target, cfi, end);
  } else {
    const cfi = (props.settingsVisible ? settingsCfi : renderer.capture()) ?? currentCfi;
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
  currentCfi = undefined;
  settingsCfi = undefined;
  lastSavedCfi = undefined;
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

function onEscape(event: KeyboardEvent): void {
  if (closeContents()) {
    event.preventDefault();
    event.stopPropagation();
  }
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
  settingsCfi = loading.value ? pendingNavigation.cfi : renderer?.capture() ?? currentCfi;
  if (settingsCfi) currentCfi = settingsCfi;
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
    :class="$style.reader"
    data-testid="reader"
    :aria-label="t('reader.label')"
    :aria-busy="loading"
    :data-reading-mode="displayedMode"
    @keydown.esc="onEscape"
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
        :disabled="loading || atBeginning"
        @click="step(-1)"
      >{{ t(displayedMode === 'pages' ? 'reader.previousPage' : 'reader.previous') }}</button>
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
        :disabled="loading || atEnd"
        @click="step(1)"
      >{{ t(displayedMode === 'pages' ? 'reader.nextPage' : 'reader.next') }}</button>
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
    <div :class="$style.viewport">
      <p
        v-if="loading"
        :class="$style.loading"
        role="status"
      >{{ t('reader.loading') }}</p>
      <iframe
        v-show="displayedMode !== 'scroll'"
        ref="frame"
        :class="[$style.frame, { [$style.hidden]: loading || !session }]"
        :title="t('reader.document')"
        referrerpolicy="no-referrer"
      />
      <div
        v-show="displayedMode === 'scroll'"
        ref="scrollport"
        :class="[$style.scrollport, { [$style.hidden]: loading || !session }]"
        role="region"
        :aria-label="t('reader.document')"
        tabindex="0"
        data-testid="continuous-scroll"
      />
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

@container jbr-gallery (max-width: 540px) {
  .header, .navigation {
    padding: 12px;
    gap: 8px;
  }

  .settingsButton span {
    display: none;
  }
}
</style>
