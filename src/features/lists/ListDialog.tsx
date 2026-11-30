import { useIsMutating } from '@tanstack/react-query';
import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ColorSwatches,
  Field,
  FormError,
  Input,
  Modal,
  MODAL_FORM_CLASS,
  ModalActions,
  OfflineNote,
  useCanEdit,
} from '@/components/ui';
import {
  LIST_KIND_DEFAULT_TITLES,
  LIST_KINDS,
  LIST_TITLE_MAX,
  normalizeListText,
  validateListTitle,
  type HexColor,
  type ListKind,
  type TripList,
  type TripListPatch,
} from '@/domain';
import { isTimeoutError } from '@/i18n/errors';
import { listMutationKeys, useCreateList, useUpdateList } from './hooks';
import { KIND_ICONS } from './kindIcons';
import { listErrorMessage, listTextErrorMessage } from './listMessages';
import { TextCounter } from './TextCounter';
import { useListErrorToast } from './useListErrorToast';

export type ListDialogFocus = 'title' | 'kind' | 'color';

export interface ListDialogProps {
  open: boolean;
  onClose: () => void;
  tripId: string;
  /** The list to edit; omit to create a new one. */
  list?: TripList;
  /** New list: the colour it starts with (`nextListColor`, as the DB would pick). */
  defaultColor: HexColor;
  /** New list: the kind it starts with. */
  defaultKind?: ListKind;
  /** The field that gets focus (menu "שינוי שם" / "צבע" / "סוג הרשימה"). Default the title. */
  initialFocus?: ListDialogFocus;
  /** After a new list was stored. */
  onCreated?: (list: TripList) => void;
}

/**
 * "רשימה חדשה" / "עריכת הרשימה" (LIST-4): the title (up to 60 characters), the kind and the colour
 * from the activity palette. A new list waits for the server (its id is needed); an edit is
 * optimistic, so the dialog closes at once and an error toast undoes it.
 */
export function ListDialog({
  open,
  onClose,
  tripId,
  list,
  defaultColor,
  defaultKind = 'todo',
  initialFocus = 'title',
  onCreated,
}: ListDialogProps) {
  const { t } = useTranslation();
  const saving = useIsMutating({ mutationKey: listMutationKeys.createList(tripId) }) > 0;
  const titleRef = useRef<HTMLInputElement>(null);
  const kindRef = useRef<HTMLInputElement>(null);
  const colorRef = useRef<HTMLElement | null>(null);
  const focusRef =
    initialFocus === 'kind' ? kindRef : initialFocus === 'color' ? colorRef : titleRef;
  return (
    <Modal
      open={open}
      onClose={saving ? noop : onClose}
      closeOnBackdrop={!saving}
      showCloseButton={!saving}
      initialFocusRef={focusRef}
      title={list ? t('lists.dialog.editTitle') : t('lists.dialog.createTitle')}
    >
      {open && (
        <ListForm
          tripId={tripId}
          list={list}
          defaultColor={defaultColor}
          defaultKind={defaultKind}
          onDone={onClose}
          onCreated={onCreated}
          titleRef={titleRef}
          kindRef={kindRef}
          colorRef={colorRef}
        />
      )}
    </Modal>
  );
}

function noop() {}

function ListForm({
  tripId,
  list,
  defaultColor,
  defaultKind,
  onDone,
  onCreated,
  titleRef,
  kindRef,
  colorRef,
}: {
  tripId: string;
  list?: TripList;
  defaultColor: HexColor;
  defaultKind: ListKind;
  onDone: () => void;
  onCreated?: (list: TripList) => void;
  titleRef: RefObject<HTMLInputElement>;
  kindRef: RefObject<HTMLInputElement>;
  colorRef: { current: HTMLElement | null };
}) {
  const { t } = useTranslation();
  const { canEdit, reason } = useCanEdit();
  const createList = useCreateList(tripId);
  const updateList = useUpdateList(tripId);
  const showError = useListErrorToast();
  const saving = createList.isPending;
  const kindName = useId();
  const kindLegendId = useId();
  const [title, setTitle] = useState(list?.title ?? '');
  const [kind, setKind] = useState<ListKind>(list?.kind ?? defaultKind);
  const [color, setColor] = useState<HexColor>(list?.color ?? defaultColor);
  const [titleError, setTitleError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || !canEdit) return;
    const typed = normalizeListText(title);
    // A new list may be left untitled: it is named after its kind.
    const finalTitle = !list && typed === '' ? LIST_KIND_DEFAULT_TITLES[kind] : typed;
    const invalid = validateListTitle(finalTitle);
    if (invalid !== null) {
      setTitleError(listTextErrorMessage(invalid, LIST_TITLE_MAX, t));
      titleRef.current?.focus();
      return;
    }
    if (list) {
      const patch: TripListPatch = {};
      if (finalTitle !== list.title) patch.title = finalTitle;
      if (kind !== list.kind) patch.kind = kind;
      if (color !== list.color) patch.color = color;
      if (Object.keys(patch).length > 0) {
        updateList.mutate({ id: list.id, patch }, { onError: showError });
      }
      onDone();
      return;
    }
    createList.reset();
    createList.mutate(
      { title: finalTitle, kind, color },
      {
        onSuccess: (created) => {
          onDone();
          onCreated?.(created);
        },
      },
    );
  }

  const serverError = createList.isError
    ? isTimeoutError(createList.error)
      ? t('errors.createUncertain')
      : listErrorMessage(createList.error, t)
    : null;

  return (
    <form noValidate onSubmit={submit} className={MODAL_FORM_CLASS}>
      <OfflineNote />
      {serverError && <FormError>{serverError}</FormError>}
      <Field
        label={t('lists.dialog.titleLabel')}
        hint={list ? undefined : t('lists.dialog.titleHint')}
        error={titleError}
      >
        <Input
          ref={titleRef}
          value={title}
          readOnly={saving}
          autoComplete="off"
          placeholder={list ? undefined : LIST_KIND_DEFAULT_TITLES[kind]}
          onChange={(e) => {
            setTitle(e.target.value);
            setTitleError(null);
          }}
        />
      </Field>
      <TextCounter text={title} max={LIST_TITLE_MAX} />

      <fieldset
        role="radiogroup"
        aria-labelledby={kindLegendId}
        className="m-0 mb-3.5 min-w-0 border-0 p-0"
        disabled={saving}
      >
        <legend id={kindLegendId} className="mb-1.5 p-0 text-[13px] font-medium text-ink-soft">
          {t('lists.dialog.kindLegend')}
        </legend>
        <div className="grid gap-1.5 tablet:grid-cols-3">
          {LIST_KINDS.map((k) => (
            <label
              key={k}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-field)] border border-line-strong px-3 py-2 text-sm transition-colors has-checked:border-accent-strong has-checked:bg-accent-soft has-focus-visible:ring-2 has-focus-visible:ring-accent-soft has-disabled:cursor-default"
            >
              <input
                ref={k === kind ? kindRef : undefined}
                type="radio"
                name={kindName}
                value={k}
                checked={kind === k}
                onChange={() => setKind(k)}
                className="m-0 size-4 shrink-0 accent-accent-ink"
              />
              <span aria-hidden="true">{KIND_ICONS[k]}</span>
              <span className="min-w-0">
                <span className="block font-medium">{t(`lists.kinds.${k}`)}</span>
                <span className="block text-[12px] text-ink-soft">
                  {t(`lists.dialog.kindHint.${k}`)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div
        ref={(el) => {
          // The checked colour (or the first one) is the focus target of "צבע".
          colorRef.current =
            el?.querySelector<HTMLElement>('input:checked') ??
            el?.querySelector<HTMLElement>('input') ??
            null;
        }}
      >
        <ColorSwatches
          label={t('lists.dialog.colorLabel')}
          value={color}
          onChange={setColor}
          disabled={saving}
          className="mb-3.5"
        />
      </div>

      <ModalActions className="mt-5">
        <Button type="submit" variant="primary" loading={saving} disabled={!canEdit} title={reason}>
          {list ? t('common.save') : t('lists.dialog.create')}
        </Button>
        <Button variant="ghost" onClick={onDone} disabled={saving}>
          {t('common.cancel')}
        </Button>
      </ModalActions>
    </form>
  );
}
