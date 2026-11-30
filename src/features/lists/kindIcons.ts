import type { ListKind } from '@/domain';

/** Decorative icon per list kind (hidden from screen readers; the kind is also written out). */
export const KIND_ICONS: Readonly<Record<ListKind, string>> = {
  todo: '📋',
  packing: '🧳',
  notes: '📌',
};
