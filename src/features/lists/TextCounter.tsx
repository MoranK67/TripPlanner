import { useTranslation } from 'react-i18next';
import { cx } from '@/components/ui';
import { nameLength } from '@/domain';

/** The counter appears once the text uses this share of its limit. */
const SHOW_FROM = 0.8;

/**
 * "250 / 300" under a title or item field, shown only near the limit (LIST-4: 60 / 300
 * characters); in the danger colour once over it. Counts characters as the DB does.
 */
export function TextCounter({ text, max, id }: { text: string; max: number; id?: string }) {
  const { t } = useTranslation();
  const count = nameLength(text.trim());
  if (count < max * SHOW_FROM) return null;
  return (
    <p
      id={id}
      className={cx(
        'mt-1 mb-0 text-end text-[12px] tabular-nums',
        count > max ? 'font-medium text-danger-ink' : 'text-ink-soft',
      )}
    >
      {t('lists.items.counter', { count, max })}
    </p>
  );
}
