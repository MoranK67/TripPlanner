import { useIsMutating } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useDeferredValue, useId, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Field,
  FormError,
  MenuButton,
  Modal,
  MODAL_FORM_CLASS,
  ModalActions,
  OfflineNote,
  PALETTE_COLOR_KEYS,
  Textarea,
  useCanEdit,
  useToast,
} from '@/components/ui';
import {
  buildListAiPrompt,
  countParsedItems,
  defaultCheckable,
  LIST_IMPORT_KINDS,
  nextListColors,
  PALETTE,
  parseListImport,
  type HexColor,
  type ListImportKind,
  type Trip,
  type TripListImportInput,
} from '@/domain';
import { AiPromptCopy, useDebouncedValue } from '@/features/import';
import { isAppError } from '@/data';
import { isAbortedError } from '@/i18n/errors';
import { listMutationKeys, useImportLists } from './hooks';
import { KIND_ICONS } from './kindIcons';
import { LIST_IMPORT_REASON_KEYS, LIST_MESSAGE_PARAMS, listErrorMessage } from './listMessages';

/** Delay before the preview summary is announced, so typing is not interrupted. */
const ANNOUNCE_DELAY_MS = 500;

export interface ListImportDialogProps {
  open: boolean;
  onClose: () => void;
  /** The trip: its name, dates and length go into the AI message. */
  trip: Pick<Trip, 'id' | 'name' | 'window'>;
  /** Lists the trip already has (they count against the 30-list limit and the colours). */
  existingListCount: number;
}

/**
 * "ייבוא מ-AI" (LIST-8): choose the kind of list, copy a ready-made message for ChatGPT / Claude,
 * paste the answer, see the lists found (title, kind, item count, a colour per list) and the lines
 * that will not be imported, then add every list in one atomic call. Follows the activity import
 * dialog (FR-6, FEAT-2); it cannot be closed while saving.
 */
export function ListImportDialog({
  open,
  onClose,
  trip,
  existingListCount,
}: ListImportDialogProps) {
  const { t } = useTranslation();
  const saving = useIsMutating({ mutationKey: listMutationKeys.importLists(trip.id) }) > 0;
  return (
    <Modal
      open={open}
      onClose={saving ? noop : onClose}
      closeOnBackdrop={!saving}
      showCloseButton={!saving}
      size="wide"
      title={t('lists.ai.title')}
      description={t('lists.ai.description')}
    >
      {open && <ImportForm trip={trip} existingListCount={existingListCount} onDone={onClose} />}
    </Modal>
  );
}

function noop() {}

function KindChoice({
  value,
  onChange,
  disabled,
}: {
  value: ListImportKind;
  onChange: (kind: ListImportKind) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const name = useId();
  const legendId = useId();
  return (
    <fieldset
      role="radiogroup"
      aria-labelledby={legendId}
      className="m-0 mb-3.5 min-w-0 border-0 p-0"
      disabled={disabled}
    >
      <legend id={legendId} className="mb-2 p-0 text-[13.5px] font-medium text-ink-soft">
        {t('lists.ai.kindLegend')}
      </legend>
      <div className="grid grid-cols-2 gap-1.5 tablet:grid-cols-4">
        {LIST_IMPORT_KINDS.map((kind) => (
          <label
            key={kind}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-field)] border border-line-strong px-3 py-2 text-sm font-medium transition-colors has-checked:border-accent-strong has-checked:bg-accent-soft has-focus-visible:ring-2 has-focus-visible:ring-accent-soft has-disabled:cursor-default"
          >
            <input
              type="radio"
              name={name}
              value={kind}
              checked={value === kind}
              onChange={() => onChange(kind)}
              className="m-0 size-4 shrink-0 accent-accent-ink"
            />
            {t(`lists.ai.kinds.${kind}`)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function colorName(color: HexColor, t: TFunction): string {
  const index = (PALETTE as readonly string[]).indexOf(color);
  const key = PALETTE_COLOR_KEYS[index];
  return key ? t(`common.colors.${key}`) : color;
}

function ImportForm({
  trip,
  existingListCount,
  onDone,
}: {
  trip: Pick<Trip, 'id' | 'name' | 'window'>;
  existingListCount: number;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { canEdit, reason: offlineReason } = useCanEdit();
  const importLists = useImportLists(trip.id);
  const saving = importLists.isPending;
  const hintId = useId();
  const issuesId = useId();
  const [kind, setKind] = useState<ListImportKind>('packing');
  const [text, setText] = useState('');
  /** Colours the user picked in the preview, by list index. */
  const [colors, setColors] = useState<Record<number, HexColor>>({});

  const deferredText = useDeferredValue(text);
  const options = { existingListCount };
  const result = useMemo(
    () => parseListImport(deferredText, kind, { existingListCount }),
    [deferredText, kind, existingListCount],
  );
  const defaults = nextListColors(existingListCount, result.lists.length);
  const colorAt = (index: number): HexColor => colors[index] ?? defaults[index] ?? PALETTE[0];
  const itemCount = countParsedItems(result.lists);
  const hasText = deferredText.trim() !== '';

  const summary = !hasText
    ? ''
    : result.lists.length === 0
      ? t('lists.ai.none')
      : t('lists.ai.summary', {
          lists: t('lists.count.lists', { count: result.lists.length }),
          items: t('lists.count.items', { count: itemCount }),
        });
  const announcement = useDebouncedValue(summary, ANNOUNCE_DELAY_MS);

  const generalError =
    importLists.isError && !isAbortedError(importLists.error)
      ? // A network error (timeout or a dropped connection) may hide a commit: no blind retry.
        isAppError(importLists.error) && importLists.error.kind === 'network'
        ? t('lists.ai.uncertain')
        : t('lists.ai.failed', { reason: listErrorMessage(importLists.error, t) })
      : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    // Parse the current text, not the deferred one, so exactly what the user sees is imported.
    const current = parseListImport(text, kind, options);
    if (current.lists.length === 0 || saving || !canEdit) return;
    const inputs: TripListImportInput[] = current.lists.map((list, index) => ({
      title: list.title,
      kind: list.kind,
      color: colorAt(index),
      // A pasted "[x]" in a notes list still needs its checkbox to show.
      checkable: defaultCheckable(list.kind) || list.items.some((i) => i.checked),
      items: list.items.map((i) => ({ text: i.text, checked: i.checked })),
    }));
    importLists.reset();
    importLists.mutate(inputs, {
      onSuccess: (created) => {
        toast.show(
          t('lists.ai.success', {
            lists: t('lists.count.lists', { count: created.length }),
            items: t('lists.count.items', {
              count: created.reduce((sum, c) => sum + c.itemCount, 0),
            }),
          }),
        );
        onDone();
      },
    });
  }

  const canImport = result.lists.length > 0;

  return (
    <form noValidate onSubmit={submit} className={MODAL_FORM_CLASS}>
      <OfflineNote />
      {generalError && <FormError>{generalError}</FormError>}
      <KindChoice
        value={kind}
        onChange={(next) => {
          setKind(next);
          setColors({});
        }}
        disabled={saving}
      />
      <AiPromptCopy getPrompt={() => buildListAiPrompt(trip, kind)} />
      <p id={hintId} className="mt-0 mb-2 text-[13px] leading-relaxed text-ink-soft">
        {t('lists.ai.formatHint')}
      </p>
      <Field label={t('lists.ai.textLabel')}>
        <Textarea
          value={text}
          readOnly={saving}
          spellCheck={false}
          autoComplete="off"
          dir="auto"
          placeholder={t('lists.ai.placeholder')}
          aria-describedby={hintId}
          onChange={(e) => {
            setText(e.target.value);
            setColors({});
          }}
        />
      </Field>

      <p role="status" className="sr-only">
        {announcement}
      </p>
      {!hasText ? (
        <p className="mt-0 mb-3 text-[13.5px] text-ink-soft">{t('lists.ai.empty')}</p>
      ) : (
        <p className="mt-0 mb-2 text-[13.5px] font-medium text-ink-soft">{summary}</p>
      )}

      {result.lists.length > 0 && (
        <ul
          aria-label={t('lists.ai.previewLabel')}
          className="m-0 mb-3 list-none rounded-xl border border-line p-0"
        >
          {result.lists.map((list, index) => {
            const color = colorAt(index);
            return (
              <li
                key={index}
                className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[13.5px] last:border-b-0"
              >
                <span
                  aria-hidden="true"
                  className="grid size-7 shrink-0 place-items-center rounded-lg text-[14px]"
                  style={{ backgroundColor: color }}
                >
                  {KIND_ICONS[list.kind]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold" title={list.title}>
                    {list.title}
                  </span>
                  <span className="block text-[12.5px] text-ink-soft">
                    {t('lists.ai.listDetail', {
                      kind: t(`lists.kinds.${list.kind}`),
                      items: t('lists.count.items', { count: list.items.length }),
                    })}
                  </span>
                </span>
                <MenuButton
                  triggerVariant="text"
                  label={t('lists.ai.colorMenu', { title: list.title })}
                  trigger={
                    <>
                      <span
                        aria-hidden="true"
                        className="size-3.5 shrink-0 rounded-full border border-block-edge/20"
                        style={{ backgroundColor: color }}
                      />
                      <span className="sr-only">
                        {t('lists.ai.colorTrigger', {
                          title: list.title,
                          color: colorName(color, t),
                        })}
                      </span>
                      <span aria-hidden="true">{colorName(color, t)}</span>
                    </>
                  }
                  items={PALETTE.map((option, i) => ({
                    id: option,
                    label: t(`common.colors.${PALETTE_COLOR_KEYS[i] ?? 'pink'}`),
                    checked: option === color,
                    icon: (
                      <span
                        className="size-3.5 rounded-full border border-block-edge/20"
                        style={{ backgroundColor: option }}
                      />
                    ),
                    onSelect: () => setColors((prev) => ({ ...prev, [index]: option })),
                  }))}
                  className="shrink-0"
                />
              </li>
            );
          })}
        </ul>
      )}

      {result.errors.length > 0 && (
        <div className="mb-3 rounded-xl bg-pastel-butter px-3 py-2.5 text-[13px] leading-relaxed text-ink">
          <p id={issuesId} className="m-0 mb-1 font-semibold">
            {t('lists.ai.issuesTitle', { count: result.errors.length })}
          </p>
          <ul
            aria-labelledby={issuesId}
            // A long list scrolls: focusable so keyboard users can scroll it (WCAG 2.1.1).
            tabIndex={0}
            className="m-0 max-h-[140px] list-disc overflow-auto ps-5 focus-visible:outline-2 focus-visible:outline-accent-ink"
          >
            {result.errors.map((issue, index) => (
              <li key={index} className="[overflow-wrap:anywhere]">
                {t('lists.ai.issue', {
                  line: issue.line,
                  message: t(LIST_IMPORT_REASON_KEYS[issue.reason], LIST_MESSAGE_PARAMS),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ModalActions className="mt-5">
        <Button
          type="submit"
          variant="primary"
          loading={saving}
          disabled={!canImport || !canEdit}
          title={offlineReason}
        >
          {canImport
            ? t('lists.ai.submit', { count: result.lists.length })
            : t('lists.ai.submitNone')}
        </Button>
        <Button variant="ghost" onClick={onDone} disabled={saving}>
          {t('common.cancel')}
        </Button>
      </ModalActions>
    </form>
  );
}
