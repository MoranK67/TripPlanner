import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui';
import type { Trip, TripListWithItems } from '@/domain';
import { ExportActions } from './ExportActions';
import { EXPORT_MIME, exportFileName, type ExportFormat } from './fileName';
import { listsExportText } from './listsExportText';
import { useFileExport } from './useFileExport';

export interface ListsExportDialogProps {
  open: boolean;
  onClose: () => void;
  trip: Pick<Trip, 'name' | 'window'>;
  /** Every list of the trip with its items. */
  lists: readonly TripListWithItems[];
  /**
   * The list the dialog was opened from (its card menu): the dialog then asks "this list" or "all
   * the lists", starting with this one. `null` (the page's export button): all the lists.
   */
  listId?: string | null;
}

type Scope = 'one' | 'all';

/**
 * "Export lists" dialog (LIST-5): choose "רשימה זו" or "כל הרשימות" (when opened from a list), then
 * save as one PNG or as an A4 PDF. The renderer and jsPDF load only when a file is made (NFR-4).
 */
export function ListsExportDialog({
  open,
  onClose,
  trip,
  lists,
  listId = null,
}: ListsExportDialogProps) {
  const { t } = useTranslation();
  const radioName = useId();
  const [scope, setScope] = useState<Scope>('one');
  const exporter = useFileExport(() => {
    setScope('one');
    onClose();
  });
  const { step, busy, ready } = exporter;
  const current = listId === null ? undefined : lists.find((l) => l.list.id === listId);
  // Opened from a list that is gone meanwhile (deleted on another device): export all.
  const effectiveScope: Scope = current ? scope : 'all';

  function close() {
    if (busy) return;
    exporter.reset();
    setScope('one');
    onClose();
  }

  function generate(format: ExportFormat) {
    const chosen = effectiveScope === 'one' && current ? [current] : lists;
    const baseName =
      effectiveScope === 'one' && current
        ? t('export.lists.fileOne', { trip: trip.name, list: current.list.title })
        : t('export.lists.fileAll', { trip: trip.name });
    exporter.generate(format, async () => {
      const text = listsExportText(trip, t);
      const renderer = await import('./renderLists');
      const blob =
        format === 'png'
          ? await renderer.renderListsPng(trip, chosen, text)
          : await renderer.renderListsPdf(trip, chosen, text);
      return {
        blob,
        name: exportFileName(baseName, format, t('export.fileFallback')),
        mime: EXPORT_MIME[format],
      };
    });
  }

  const options: { value: Scope; label: string; detail: string }[] = current
    ? [
        { value: 'one', label: t('export.lists.scopeOne'), detail: current.list.title },
        {
          value: 'all',
          label: t('export.lists.scopeAll'),
          detail: t('export.lists.listCount', { count: lists.length }),
        },
      ]
    : [];

  return (
    <Modal
      open={open}
      onClose={close}
      closeOnBackdrop={!busy}
      showCloseButton={!busy}
      size="wide"
      title={t('export.lists.title')}
      footer={
        <ExportActions
          step={step}
          busy={busy}
          ready={ready !== null}
          onGenerate={generate}
          onSaveReady={exporter.saveReady}
          onCancel={close}
        />
      }
    >
      <p role="status" className="sr-only">
        {step.kind === 'generating' ? t('export.generating') : ready ? t('export.ready') : ''}
      </p>
      {ready ? (
        <p className="mt-0 mb-0 leading-relaxed text-ink-soft">{t('export.readyHint')}</p>
      ) : (
        <>
          {options.length > 0 ? (
            <fieldset className="m-0 mb-4 min-w-0 border-0 p-0" disabled={busy}>
              <legend className="mb-2 p-0 text-[13.5px] font-medium text-ink-soft">
                {t('export.lists.scopeLegend')}
              </legend>
              <div className="flex flex-col gap-2">
                {options.map((option) => (
                  <label
                    key={option.value}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-field)] border border-line-strong px-3 py-2.5 text-sm transition-colors has-checked:border-accent-strong has-checked:bg-accent-soft has-focus-visible:ring-2 has-focus-visible:ring-accent-soft has-disabled:cursor-default"
                  >
                    <input
                      type="radio"
                      name={radioName}
                      value={option.value}
                      checked={effectiveScope === option.value}
                      onChange={() => setScope(option.value)}
                      className="m-0 size-4 shrink-0 accent-accent-ink"
                    />
                    <span className="font-medium">{option.label}</span>
                    <span className="ms-auto min-w-0 truncate text-[12.5px] text-ink-soft">
                      {option.detail}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="mt-0 mb-4 text-[13.5px] leading-relaxed text-ink-soft">
              {t('export.lists.allHint', { count: lists.length })}
            </p>
          )}
          <p className="mt-0 mb-0 text-[12.5px] leading-relaxed text-ink-soft">
            {t('export.lists.pdfHint')}
          </p>
        </>
      )}
    </Modal>
  );
}
