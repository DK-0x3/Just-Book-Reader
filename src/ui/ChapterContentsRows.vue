<script lang="ts">
import type { TocEntry } from '../domain/reader';

export interface ContentsRow extends TocEntry {
  index: number;
  hasChildren: boolean;
  matchesSearch?: boolean;
  children: ContentsRow[];
}
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import Icon from './Icon.vue';

withDefaults(defineProps<{
  rows: readonly ContentsRow[];
  activeIndex?: number;
  searching: boolean;
  busy: boolean;
  level?: number;
}>(), { level: 0 });

const emit = defineEmits<{
  toggle: [index: number];
  select: [href: string];
}>();
const { t } = useI18n({ useScope: 'global' });
</script>

<template>
  <ul
    :class="[$style.list, { [$style.nested]: level > 0, [$style.searchResults]: searching }]"
    :style="{ '--section-indent': `${Math.min(level, 5) * 12}px` }"
    role="list"
  >
    <li v-for="row in rows" :key="row.index">
      <div :class="$style.row">
        <button
          v-if="row.hasChildren && !searching"
          :class="$style.disclosure"
          type="button"
          :aria-expanded="Boolean(row.children.length)"
          :aria-label="t(row.children.length ? 'reader.collapseSection' : 'reader.expandSection', { title: row.label })"
          @click="emit('toggle', row.index)"
        >
          <Icon :name="row.children.length ? 'chevronDown' : 'chevronRight'" :class="$style.chevron" />
        </button>
        <button
          :class="[
            $style.sectionLink,
            { [$style.match]: row.matchesSearch, [$style.context]: searching && !row.matchesSearch },
          ]"
          type="button"
          :data-section-match="row.matchesSearch || undefined"
          :aria-current="row.index === activeIndex ? 'location' : undefined"
          :disabled="busy"
          @click="emit('select', row.href)"
        >{{ row.label }}</button>
      </div>
      <ChapterContentsRows
        v-if="row.children.length"
        :rows="row.children"
        :level="level + 1"
        :active-index="activeIndex"
        :searching="searching"
        :busy="busy"
        @toggle="emit('toggle', $event)"
        @select="emit('select', $event)"
      />
    </li>
  </ul>
</template>

<style module lang="scss">
@use './controls';

.list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.nested {
  position: relative;

  &::before {
    position: absolute;
    inset-block: 3px 5px;
    inset-inline-start: var(--section-indent);
    width: 1px;
    background: var(--jbr-border);
    pointer-events: none;
    content: '';
  }
}

.row {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr);
  align-items: start;
  gap: 4px;
  padding-inline-start: var(--section-indent);
  margin-block: 2px;
}

.row > button:is(.disclosure, .sectionLink) {
  @include controls.control;
  // Obsidian applies a fixed height and a fill to regular buttons.
  height: auto;
  min-height: 36px;
  border-radius: var(--contents-item-radius);
  border-color: transparent;
  background: transparent;

  &:hover:not(:disabled) {
    border-color: transparent;
  }
}

.row > button.disclosure {
  padding: 0;
  color: var(--jbr-muted);

  &:hover:not(:disabled) {
    color: var(--jbr-text);
  }

  .chevron {
    width: 14px;
    height: 14px;
  }
}

.row > button.sectionLink {
  grid-column: 2;
  position: relative;
  justify-content: start;
  min-width: 0;
  min-height: 39px;
  padding: 8px 10px;
  text-align: start;
  white-space: normal;
  overflow-wrap: anywhere;

  &[aria-current='location'] {
    color: color-mix(in srgb, var(--jbr-accent) 60%, var(--jbr-text));
    font-weight: 650;

    &, &:hover:not(:disabled) {
      background: color-mix(in srgb, var(--jbr-accent) 13%, var(--contents-surface));
    }

    &::before {
      position: absolute;
      inset-block: 8px;
      inset-inline-start: 1px;
      width: 2px;
      border-radius: 2px;
      background: var(--jbr-accent);
      content: '';
    }
  }
}

.searchResults {
  .row {
    grid-template-columns: minmax(0, 1fr);
  }

  .row > button.sectionLink {
    grid-column: 1;
  }
}

.row > button.match {
  font-weight: 650;
}

.row > button.context {
  color: var(--jbr-muted);
}
</style>
