<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BookFile } from '../domain/library';
import type { GalleryTheme } from '../domain/preferences';
import type { ReaderTarget } from '../domain/reader';
import type { ReaderService, ReadingSession } from '../app/reader-service';
import { ChapterRenderer } from './chapter-renderer';
import Icon from './Icon.vue';
import SelectMenu from './SelectMenu.vue';

const AUTOSAVE_DELAY_MS = 600;
const props = defineProps<{
  file: BookFile;
  title: string;
  theme: GalleryTheme;
  service: ReaderService;
}>();
const emit = defineEmits<{
  close: [];
}>();
const { t } = useI18n({ useScope: 'global' });
const frame = ref<HTMLIFrameElement>();
const back = ref<HTMLButtonElement>();
const session = shallowRef<ReadingSession>();
const chapterIndex = ref(0);
const selectedTocHref = ref('');
const loading = ref(true);
const closing = ref(false);
const saving = ref(false);
const loadError = ref<string>();
const saveError = ref(false);
const positionWarning = ref(false);
let currentCfi: string | undefined;
const tocOptions = computed(() => session.value?.book.toc.map(entry => ({ value: entry.href, label: entry.label })) ?? []);
const chapterLabel = computed(() => session.value?.book.chapters[chapterIndex.value]?.label ?? '');
let openController: AbortController | undefined;
let renderer: ChapterRenderer | undefined;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSavedCfi: string | undefined;
let pendingSave: {
  cfi: string;
  promise: Promise<boolean>;
} | undefined;
let pendingSaves = 0;
let navigationRequestId = 0;
let disposed = false;
let skipFinalSave = false;
let pendingTarget: ReaderTarget = { index: 0, fragment: '' };

function clearAutosave(): void {
  clearTimeout(autosaveTimer);
  autosaveTimer = undefined;
}

function positionChanged(cfi: string): void {
  if (disposed) return;
  currentCfi = cfi;
  clearAutosave();
  autosaveTimer = setTimeout(() => {
    void flush();
  }, AUTOSAVE_DELAY_MS);
}

function flush(): Promise<boolean> {
  clearAutosave();
  if (!loading.value) currentCfi = renderer?.capture() ?? currentCfi;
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

async function goTo(target: ReaderTarget, cfi?: string): Promise<void> {
  const requestId = ++navigationRequestId;
  if (currentCfi) await flush();
  const reading = session.value;
  if (disposed || requestId !== navigationRequestId || !renderer || !reading) return;
  pendingTarget = target;
  loading.value = true;
  loadError.value = undefined;
  try {
    const restored = await renderer.render(target, cfi);
    if (disposed || requestId !== navigationRequestId) return;
    chapterIndex.value = target.index;
    selectedTocHref.value = reading.book.toc.find(entry => {
      const destination = reading.book.target(entry.href);
      return destination.index === target.index && (!target.fragment || destination.fragment === target.fragment);
    })?.href ?? '';
    if (!restored) positionWarning.value = true;
  } catch (error) {
    if (disposed || requestId !== navigationRequestId || openController?.signal.aborted) return;
    loadError.value = error instanceof Error ? error.message : 'invalid-book';
  } finally {
    if (!disposed && requestId === navigationRequestId) loading.value = false;
  }
}

async function start(): Promise<void> {
  openController?.abort();
  renderer?.destroy();
  session.value?.destroy();
  openController = new AbortController();
  const signal = openController.signal;
  loading.value = true;
  loadError.value = undefined;
  saveError.value = false;
  positionWarning.value = false;
  currentCfi = undefined;
  lastSavedCfi = undefined;
  try {
    const reading = await props.service.open(props.file, signal);
    if (disposed || signal.aborted) {
      reading.destroy();
      return;
    }
    session.value = reading;
    if (!frame.value) throw new Error('missing-frame');
    renderer = new ChapterRenderer(frame.value, reading.book, {
      position: positionChanged,
      target: target => {
        void goTo(target);
      },
    });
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

function selectChapter(href: string): void {
  const target = session.value?.book.target(href, chapterIndex.value);
  if (target) void goTo(target);
}

async function close(): Promise<void> {
  if (closing.value) return;
  closing.value = true;
  if (await flush()) emit('close');
  closing.value = false;
}

function retry(): void {
  if (session.value && renderer) void goTo(pendingTarget);
  else void start();
}

function pageHidden(): void {
  void flush();
}

function leaveWithoutSaving(): void {
  skipFinalSave = true;
  emit('close');
}

watch(() => props.theme, () => renderer?.updateTheme());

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
    </header>
    <nav
      v-if="session"
      :class="$style.navigation"
      :aria-label="t('reader.navigation')"
    >
      <button
        :class="$style.control"
        type="button"
        :disabled="loading || chapterIndex === 0"
        @click="goTo({ index: chapterIndex - 1, fragment: '' })"
      >{{ t('reader.previous') }}</button>
      <div :class="$style.contents">
        <SelectMenu
          :model-value="selectedTocHref"
          :options="tocOptions"
          :label="t('reader.contents')"
          :disabled="loading"
          @update:model-value="selectChapter"
        />
      </div>
      <button
        :class="$style.control"
        type="button"
        :disabled="loading || chapterIndex >= session.book.chapters.length - 1"
        @click="goTo({ index: chapterIndex + 1, fragment: '' })"
      >{{ t('reader.next') }}</button>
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
      v-if="loadError"
      :class="$style.notice"
      role="alert"
    >
      <p>{{ t(loadError === 'too-large' ? 'library.tooLarge'
        : loadError === 'encrypted-book' ? 'reader.encrypted'
          : loadError === 'fixed-layout' ? 'reader.fixedLayout' : 'reader.loadError') }}</p>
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
        ref="frame"
        :class="[$style.frame, { [$style.hidden]: loading || !session }]"
        :title="t('reader.document')"
        referrerpolicy="no-referrer"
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

.contents {
  flex: 1 1 180px;
  min-width: 0;
  max-width: 500px;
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

  .contents {
    order: 3;
    flex-basis: 100%;
    max-width: none;
  }
}
</style>
