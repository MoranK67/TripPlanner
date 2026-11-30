import { useIsMutating } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Field,
  FormError,
  Modal,
  MODAL_FORM_CLASS,
  ModalActions,
  OfflineNote,
  Select,
  useCanEdit,
  useToast,
} from '@/components/ui';
import type { TripList } from '@/domain';
import { useTripsQuery } from '@/features/trips';
import { isTimeoutError } from '@/i18n/errors';
import { listMutationKeys, useCopyList } from './hooks';
import { listErrorMessage } from './listMessages';

export interface CopyListDialogProps {
  open: boolean;
  onClose: () => void;
  /** The trip the list belongs to (not offered as a target). */
  tripId: string;
  list: TripList | null;
}

/**
 * "העתקה לטיול אחר" (LIST-4, owner decision 30.11): copies the list with its items, all unchecked,
 * to the end of another trip's lists (e.g. reuse a packing list).
 */
export function CopyListDialog({ open, onClose, tripId, list }: CopyListDialogProps) {
  const { t } = useTranslation();
  const saving = useIsMutating({ mutationKey: listMutationKeys.copyList(tripId) }) > 0;
  return (
    <Modal
      open={open}
      onClose={saving ? noop : onClose}
      closeOnBackdrop={!saving}
      showCloseButton={!saving}
      title={t('lists.copy.title')}
      description={list ? t('lists.copy.description', { title: list.title }) : undefined}
    >
      {open && list && <CopyForm tripId={tripId} list={list} onDone={onClose} />}
    </Modal>
  );
}

function noop() {}

function CopyForm({
  tripId,
  list,
  onDone,
}: {
  tripId: string;
  list: TripList;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { canEdit, reason } = useCanEdit();
  const trips = useTripsQuery();
  const copy = useCopyList(tripId);
  const options = (trips.data ?? []).filter((trip) => trip.id !== tripId);
  const [target, setTarget] = useState<string>('');
  const targetId = target || options[0]?.id || '';
  const targetName = options.find((o) => o.id === targetId)?.name ?? '';

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!targetId || copy.isPending || !canEdit) return;
    copy.reset();
    copy.mutate(
      { listId: list.id, targetTripId: targetId },
      {
        onSuccess: () => {
          toast.show(t('lists.copy.done', { title: list.title, trip: targetName }));
          onDone();
        },
      },
    );
  }

  const error = copy.isError
    ? isTimeoutError(copy.error)
      ? t('lists.copy.uncertain', { trip: targetName })
      : listErrorMessage(copy.error, t)
    : null;

  return (
    <form noValidate onSubmit={submit} className={MODAL_FORM_CLASS}>
      <OfflineNote />
      {error && <FormError>{error}</FormError>}
      {trips.isPending ? (
        <p className="mt-0 mb-3.5 text-[13.5px] text-ink-soft">{t('lists.copy.loading')}</p>
      ) : options.length === 0 ? (
        <p className="mt-0 mb-3.5 text-[13.5px] leading-relaxed text-ink-soft">
          {t('lists.copy.noTrips')}
        </p>
      ) : (
        <Field label={t('lists.copy.tripLabel')}>
          <Select
            value={targetId}
            disabled={copy.isPending}
            onChange={(e) => setTarget(e.target.value)}
          >
            {options.map((trip) => (
              <option key={trip.id} value={trip.id}>
                {trip.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <ModalActions className="mt-5">
        <Button
          type="submit"
          variant="primary"
          loading={copy.isPending}
          disabled={!targetId || !canEdit}
          title={reason}
        >
          {t('lists.copy.submit')}
        </Button>
        <Button variant="ghost" onClick={onDone} disabled={copy.isPending}>
          {t('common.cancel')}
        </Button>
      </ModalActions>
    </form>
  );
}
