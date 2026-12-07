<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { TocEntry } from '../domain/reader';
import ChapterContentsRows, { type ContentsRow } from './ChapterContentsRows.vue';
import Icon from './Icon.vue';

const props = defineProps<{
  entries: readonly TocEntry[];
  activeIndex?: number;
  busy: boolean;
  focusSearch: boolean;
}>();
const emit = defineEmits<{
  select: [href: string];
  close: [];
}>();
const { t } = useI18n({ useScope: 'global' });
const panel = ref<HTMLElement>();
const searchInput = ref<HTMLInputElement>();
const scrollPane = ref<HTMLElement>();
const query = ref('');
const expanded = ref(new Set<number>());

function normalizeTitle(title: string): string {
  return title.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();
}

const searchTerm = computed(() => normalizeTitle(query.value));
const outline = computed(() => {
  const roots: ContentsRow[] = [];
  const parents: (number | undefined)[] = [];
  const ancestors: ContentsRow[] = [];

  props.entries.forEach((entry, index) => {
    while (ancestors.length && (ancestors.at(-1)?.depth ?? 0) >= entry.depth) ancestors.pop();
    const parent = ancestors.at(-1);
    const row: ContentsRow = { ...entry, index, hasChildren: false, children: [] };
    parents.push(parent?.index);
    if (parent) {
      parent.hasChildren = true;
      parent.children.push(row);
    } else {
      roots.push(row);
    }
    ancestors.push(row);
  });
  return { roots, parents };
});

const visibleRows = computed(() => {
  const term = searchTerm.value;
  const matches = new Set<number>();
  const included = new Set<number>();
  if (term) {
    props.entries.forEach((entry, index) => {
      if (!normalizeTitle(entry.label).includes(term)) return;
      matches.add(index);
      for (let i: number | undefined = index; i !== undefined && !included.has(i); i = outline.value.parents[i]) {
        included.add(i);
      }
    });
  }

  function filter(rows: readonly ContentsRow[]): ContentsRow[] {
    return rows.flatMap(row => {
      if (term && !included.has(row.index)) return [];
      const showChildren = Boolean(term) || expanded.value.has(row.index);
      return [{ ...row, matchesSearch: matches.has(row.index), children: showChildren ? filter(row.children) : [] }];
    });
  }
  return filter(outline.value.roots);
});

function toggle(index: number): void {
  if (expanded.value.has(index)) expanded.value.delete(index);
  else expanded.value.add(index);
}

async function revealCurrentSection(focusCurrent = false): Promise<void> {
  if (props.activeIndex === undefined || searchTerm.value) return;
  for (let parent = outline.value.parents[props.activeIndex]; parent !== undefined; parent = outline.value.parents[parent]) {
    expanded.value.add(parent);
  }
  await nextTick();
  const pane = scrollPane.value;
  const current = pane?.querySelector<HTMLElement>('[aria-current="location"]');
  if (!pane || !current || searchTerm.value) return;
  const rowBounds = current.getBoundingClientRect();
  const paneBounds = pane.getBoundingClientRect();
  if (rowBounds.top < paneBounds.top || rowBounds.bottom > paneBounds.bottom) {
    // Scrolling the row directly could move the reader along with the contents pane.
    pane.scrollTop += rowBounds.top - paneBounds.top - pane.clientHeight / 3;
  }
  if (focusCurrent) current.focus({ preventScroll: true });
}

function clearSearch(): void {
  query.value = '';
  searchInput.value?.focus({ preventScroll: true });
}

function locateCurrentSection(): void {
  query.value = '';
  void revealCurrentSection(true);
}

watch(() => props.activeIndex, () => void revealCurrentSection());
watch(searchTerm, async term => {
  if (!term) {
    void revealCurrentSection();
    return;
  }
  await nextTick();
  const pane = scrollPane.value;
  if (!pane || term !== searchTerm.value) return;
  pane.scrollTop = 0;
  const match = pane.querySelector('[data-section-match]');
  if (match) {
    pane.scrollTop = Math.max(0, match.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom);
  }
});
onMounted(() => {
  const initialFocus = props.focusSearch ? searchInput.value : panel.value;
  initialFocus?.focus({ preventScroll: true });
  void revealCurrentSection();
});
</script>

<template>
  <nav ref="panel" :class="$style.panel" :aria-label="t('reader.contents')" tabindex="-1">
    <div :class="$style.toolbar">
      <header :class="$style.heading">
        <h2>{{ t('reader.contents') }}</h2>
        <div :class="$style.actions">
          <button
            v-if="activeIndex !== undefined"
            :class="$style.iconButton"
            type="button"
            :aria-label="t('reader.locateSection')"
            :title="t('reader.locateSection')"
            @click="locateCurrentSection"
          >
            <Icon name="locate" />
          </button>
          <button
            :class="$style.iconButton"
            type="button"
            :aria-label="t('reader.closeContents')"
            @click="emit('close')"
          >
            <Icon name="close" />
          </button>
        </div>
      </header>
      <div :class="$style.searchField">
        <label :class="$style.searchLabel">
          <Icon name="search" />
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            :placeholder="t('reader.searchContents')"
            :aria-label="t('reader.searchContents')"
          />
        </label>
        <button
          v-if="query"
          :class="[$style.iconButton, $style.clearButton]"
          type="button"
          :aria-label="t('library.clearSearch')"
          @click="clearSearch"
        >
          <Icon name="close" />
        </button>
      </div>
    </div>
    <div ref="scrollPane" :class="$style.scrollPane" data-testid="contents-scroll">
      <ChapterContentsRows
        v-if="visibleRows.length"
        :rows="visibleRows"
        :active-index="activeIndex"
        :searching="Boolean(searchTerm)"
        :busy="busy"
        @toggle="toggle"
        @select="emit('select', $event)"
      />
      <p v-else :class="$style.empty" role="status">{{ t('reader.noSections') }}</p>
    </div>
  </nav>
</template>

<style module lang="scss">
@use './controls';

.panel {
  --no-tooltip: true;
  --contents-gutter: 14px;
  --contents-surface: color-mix(in srgb, var(--jbr-background) 40%, var(--jbr-surface));
  --contents-item-radius: var(--jbr-card-radius, 8px);
  position: absolute;
  z-index: 1;
  inset-block: 6px 12px;
  inset-inline-start: var(--contents-gutter);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(22rem, calc(100% - 2 * var(--contents-gutter)));
  min-height: 0;
  border: 1px solid var(--jbr-border);
  border-radius: var(--jbr-card-radius, 14px);
  outline: none;
  background: var(--contents-surface);
  box-shadow: var(--jbr-popup-shadow);
}

.toolbar {
  flex: none;
  padding: 11px 12px 12px;
}

.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  padding-inline-start: 4px;

  h2 {
    margin: 0;
    color: var(--jbr-text);
    font-size: 15px;
    font-weight: 650;
    line-height: 1.35;
  }
}

.actions {
  display: flex;
  gap: 2px;
}

.panel button.iconButton {
  @include controls.control;
  flex: none;
  width: 36px;
  height: auto;
  min-height: 36px;
  padding: 0;
  border-color: transparent;
  border-radius: var(--contents-item-radius);
  color: var(--jbr-muted);
  background: transparent;

  &:hover:not(:disabled) {
    border-color: transparent;
    color: var(--jbr-text);
  }
}

.searchField {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  min-height: 42px;
  padding: 0 5px 0 11px;
  border: 1px solid var(--jbr-border);
  border-radius: var(--contents-item-radius);
  color: var(--jbr-muted);
  background: var(--jbr-background);

  &:focus-within {
    border-color: var(--jbr-focus);
  }
}

.searchLabel {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 9px;
  min-width: 0;
  cursor: text;

  > input[type='search'] {
    appearance: none;
    flex: 1;
    width: 0;
    min-width: 0;
    height: auto;
    margin: 0;
    padding: 9px 0;
    border: 0;
    border-radius: 0;
    outline: none;
    box-shadow: none;
    color: var(--jbr-text);
    background: transparent;
    font: inherit;

    &:is(:focus, :focus-visible, :active) {
      box-shadow: none;
    }

    &::placeholder {
      color: var(--jbr-muted);
      opacity: 1;
    }

    &::-webkit-search-cancel-button {
      appearance: none;
    }
  }
}

.panel button.clearButton {
  width: 32px;
  min-height: 32px;
}

.scrollPane {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--jbr-muted) 55%, transparent) transparent;
  padding: 0 8px 10px 10px;
}

.empty {
  margin: 12px 6px;
  color: var(--jbr-muted);
}

@container jbr-gallery (max-width: 540px) {
  .panel {
    --contents-gutter: 8px;
    width: calc(100% - 2 * var(--contents-gutter));
  }
}
</style>
