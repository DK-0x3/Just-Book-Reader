<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Book } from '../domain/library';
import Icon from './Icon.vue';
import { useBookTitleTooltip } from './use-book-title-tooltip';

const METADATA_PRELOAD_MARGIN = '180px';

const props = defineProps<{
  book: Book;
  titleTooltipEnabled: boolean;
}>();
const emit = defineEmits<{
  visibility: [path: string, visible: boolean];
  read: [path: string, trigger: HTMLButtonElement];
  details: [path: string, trigger: HTMLButtonElement];
  retry: [path: string];
}>();
const { t } = useI18n({ useScope: 'global' });

const card = ref<HTMLElement>();
const readButton = ref<HTMLButtonElement>();
const imageFailed = ref(false);
const title = ref<HTMLElement>();
const tooltip = ref<HTMLElement>();
const {
  tooltipOpen,
  tooltipPlacement,
  tooltipId,
  pointerEnter,
  pointerLeave,
  focusTitle,
  blurTitle,
  hideTooltip,
  dismissTooltip,
} = useBookTitleTooltip(
  title,
  readButton,
  tooltip,
  () => props.titleTooltipEnabled,
  () => props.book.title,
);
let observer: IntersectionObserver | undefined;

function retry(): void {
  emit('retry', props.book.path);
  readButton.value?.focus();
}

function readBook(event: MouseEvent): void {
  hideTooltip();
  emit('read', props.book.path, event.currentTarget as HTMLButtonElement);
}

function openDetails(event: MouseEvent): void {
  hideTooltip();
  emit('details', props.book.path, event.currentTarget as HTMLButtonElement);
}

watch(() => props.book.coverUrl, () => {
  imageFailed.value = false;
});

onMounted(() => {
  if (!card.value) return;
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) emit('visibility', props.book.path, entry.isIntersecting);
  }, { rootMargin: METADATA_PRELOAD_MARGIN });
  observer.observe(card.value);
});

onUnmounted(() => {
  observer?.disconnect();
  emit('visibility', props.book.path, false);
});
</script>

<template>
  <article
    ref="card"
    :class="[$style.jbrBook, { [$style.tooltipActive]: tooltipOpen }]"
    data-testid="book-card"
    :data-book-path="book.path"
    :aria-busy="book.metadataStatus === 'loading'"
    @pointerenter="pointerEnter"
    @pointerleave="pointerLeave"
  >
    <button
      ref="readButton"
      :class="$style.readButton"
      type="button"
      :aria-label="t('reader.open', { title: book.title })"
      :aria-describedby="tooltipOpen ? tooltipId : undefined"
      @focus="focusTitle"
      @blur="blurTitle"
      @keydown.esc="dismissTooltip"
      @click="readBook"
    >
      <span
        v-if="tooltipOpen"
        :id="tooltipId"
        ref="tooltip"
        :class="$style.tooltip"
        :style="tooltipPlacement"
        role="tooltip"
      >{{ book.title }}</span>
    </button>
    <div :class="$style.coverStage" aria-hidden="true">
      <div
        :class="[$style.cover, { [$style.coverFallback]: !book.coverUrl || imageFailed }]"
        data-testid="book-cover"
      >
        <img
          v-if="book.coverUrl && !imageFailed"
          :class="$style.image"
          :src="book.coverUrl"
          alt=""
          loading="lazy"
          decoding="async"
          @error="imageFailed = true"
        />
        <template v-else>
          <span :class="$style.coverAuthor">{{ book.author || 'EPUB' }}</span>
          <span :class="$style.coverTitle">{{ book.title }}</span>
          <span :class="$style.coverBottom">
            <Icon name="book" />
            <span>EPUB</span>
          </span>
        </template>
      </div>
    </div>
    <div :class="$style.info">
      <h2 ref="title" :class="$style.title">{{ book.title }}</h2>
      <p :class="$style.author" data-testid="book-author">
        {{ book.author || t('library.unknownAuthor') }}
      </p>
      <div :class="$style.meta">
        <span data-testid="book-format">EPUB</span>
        <button
          :class="$style.infoButton"
          type="button"
          :aria-label="t('library.openDetails', { title: book.title })"
          @click="openDetails"
        >
          <Icon name="info" />
        </button>
        <span
          role="img"
          :aria-label="t('library.progressUnavailable')"
          data-testid="book-progress-placeholder"
        >—</span>
      </div>
      <div :class="$style.progress" aria-hidden="true" />
    </div>
    <div v-if="book.metadataStatus === 'error'" :class="$style.bookError">
      <p :class="$style.errorMessage" role="alert">
        {{ t(book.metadataError === 'too-large' ? 'library.tooLarge' : 'library.metadataError') }}
      </p>
      <button
        :class="$style.retry"
        type="button"
        @click="retry"
      >{{ t('library.retry') }}</button>
    </div>
  </article>
</template>

<style module lang="scss">

@use './controls';

.jbrBook {
  position: relative;
  min-width: 0;
  align-self: start;
  border: 1px solid var(--jbr-card-border, color-mix(in srgb, var(--jbr-border) 70%, transparent));
  border-radius: var(--jbr-card-radius, 15px);
  background: color-mix(in srgb, var(--jbr-surface) 55%, var(--jbr-background));
  color: var(--jbr-text);
  box-shadow: none;
  transition: background var(--jbr-duration), border-color var(--jbr-duration);
}

.tooltipActive {
  z-index: 10;
}

.infoButton {
  --no-tooltip: true;
  position: relative;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 28px;
  padding: 4px;
  border: 0;
  border-radius: 5px;
  color: var(--jbr-muted);
  background: transparent;
  cursor: pointer;

  &:hover {
    background: var(--jbr-hover);
  }

  &:focus-visible {
    @include controls.focus;
  }
}

.jbrBook .readButton {
  // Obsidian otherwise adds a second tooltip from aria-label.
  --no-tooltip: true;
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: inherit;
  box-shadow: none;
  background: transparent;
  cursor: pointer;

  &:hover, &:active {
    background: transparent;
    box-shadow: none;
  }

  &:focus-visible {
    @include controls.focus;
  }
}

.coverStage {
  padding: 16px 18px 0;
}

.cover {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  width: 100%;
  aspect-ratio: 2 / 3;
  min-height: 0;
  border: var(--jbr-cover-border, 0);
  overflow: hidden;
  border-radius: var(--jbr-cover-radius, 3px 7px 7px 3px);
  background: var(--jbr-surface);
  box-shadow: none;
  transition: transform var(--jbr-duration);
}

.coverFallback {
  padding: 18px 14px;
  border: 1px solid color-mix(in srgb, var(--jbr-accent) 18%, var(--jbr-border));
  background: var(--jbr-cover-fill, var(--jbr-cover-background,
    linear-gradient(145deg, color-mix(in srgb, var(--jbr-accent) 22%, var(--jbr-surface)), var(--jbr-surface))));

  &::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 5px;
    border-left: 1px solid color-mix(in srgb, var(--jbr-text) 12%, transparent);
  }

  &::after {
    content: '';
    position: absolute;
    width: 140%;
    aspect-ratio: 1;
    left: 24%;
    top: 30%;
    border: 1px solid color-mix(in srgb, var(--jbr-accent) 24%, transparent);
    border-radius: var(--jbr-cover-decoration-radius, 50%);
    transform: var(--jbr-cover-decoration-transform, none);
    display: var(--jbr-cover-decoration-display, block);
    pointer-events: none;
  }
}

.coverAuthor {
  z-index: 1;
  max-height: 3em;
  overflow: hidden;
  overflow-wrap: anywhere;
  font-size: 10px;
  line-height: 1.5;
  text-transform: uppercase;
  letter-spacing: 1.3px;
}

.coverTitle {
  z-index: 1;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
  overflow: hidden;
  overflow-wrap: anywhere;
  font: 400 20px/1.18 Georgia, serif;
  letter-spacing: -.4px;
}

.coverBottom {
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--jbr-muted);
  font-size: 9px;
  letter-spacing: 1.3px;

  svg {
    width: 13px;
    height: 13px;
    flex: none;
  }
}

.image {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  margin: 0;
  object-fit: contain;
  filter: var(--jbr-cover-filter, none);
}

.info {
  padding: 17px 16px 13px;
}

.title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  height: 2.8em;
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--jbr-text);
  overflow-wrap: anywhere;
}

.author {
  height: 1.5em;
  margin: 5px 0 0;
  color: var(--jbr-muted);
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-top: 15px;
  color: var(--jbr-muted);
  font-size: 10px;
  line-height: 1.5;
  letter-spacing: .3px;

  > span {
    padding: 3px 6px;
    border-radius: 4px;
    background: var(--jbr-surface);
  }
}

.progress {
  height: 4px;
  margin-top: 9px;
  border-radius: 4px;
  background: var(--jbr-border);
}

.bookError {
  position: relative;
  z-index: 2;
  margin: 0 16px 13px;
}

.errorMessage {
  margin: 0;
  color: var(--jbr-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.retry {
  @include controls.control;
  margin-top: 4px;
  min-height: 36px;
  padding: 4px 8px;
}

.tooltip {
  display: block;
  position: absolute;
  z-index: 1000;
  box-sizing: border-box;
  width: max-content;
  max-width: min(360px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 9px 12px;
  border: 1px solid var(--jbr-border);
  border-radius: 8px;
  background: var(--jbr-surface);
  color: var(--jbr-text);
  box-shadow: var(--jbr-popup-shadow);
  font-size: 14px;
  line-height: 1.5;
  white-space: normal;
  text-align: start;
  overflow-wrap: anywhere;
}

@media (hover: hover) and (pointer: fine) {
  .jbrBook:hover {
    background: color-mix(in srgb, var(--jbr-accent) 6%, var(--jbr-surface));
    border-color: color-mix(in srgb, var(--jbr-accent) 40%, var(--jbr-border));

    .cover {
      transform: var(--jbr-card-transform);
    }

    .title {
      color: var(--jbr-accent);
    }
  }
}

@container jbr-gallery (max-width: 540px) {
  .coverStage {
    padding: 10px 10px 0;
  }

  .coverFallback {
    padding: 12px 10px;
  }

  .coverTitle {
    font-size: 16px;
  }

  .coverAuthor {
    font-size: 9px;
    letter-spacing: .7px;
  }

  .info {
    padding: 13px 11px 10px;
  }

  .title {
    font-size: 13px;
  }

  .meta {
    margin-top: 12px;
  }
}
</style>
