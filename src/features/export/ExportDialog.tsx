import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui';
import {
  buildExportLayout,
  fittedExportRange,
  minuteLabel,
  PDF_DAYS_PER_PAGE,
  type Activity,
  type ExportHourRange,
  type Trip,
} from '@/domain';
import { ExportActions } from './ExportActions';
import { exportText } from './exportText';
import { EXPORT_MIME, exportFileName, type ExportFormat } from './fileName';
import { useFileExport } from './useFileExport';

export interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  trip: Pick<Trip, 'name' | 'window'>;
  /** All of the trip's activities (bank activities are ignored by the layout). */
  activities: readonly Activity[];
}

function rangeLabel(startMinute: number, endMinute: number): string {
  return `${minuteLabel(startMinute)}–${minuteLabel(endMinute)}`;
}

/**
 * "Export timetable" dialog (FR-7.1–FR-7.5, prototype `openExportModal`): choose the hour range
 * (FR-7.3) and save the timetable as one PNG or as an A4 PDF. The renderer and jsPDF are loaded
 * only when a file is made (NFR-4). The file goes to `platform.saveFile` (share sheet on phones,
 * download on desktop). The dialog cannot be closed while the file is being made.
 */
export function ExportDialog({ open, onClose, trip, activities }: ExportDialogProps) {
  const { t } = useTranslation();
  const radioName = useId();
  const [hourRange, setHourRange] = useState<ExportHourRange>('fitted');
  const exporter = useFileExport(() => {
    setHourRange('fitted');
    onClose();
  });
  const { step, busy, ready } = exporter;

  const fitted = fittedExportRange(trip.window, activities);

  function close() {
    if (busy) return;
    exporter.reset();
    setHourRange('fitted');
    onClose();
  }

  function generate(format: ExportFormat) {
    exporter.generate(format, async () => {
      const layout = buildExportLayout(trip, activities, {
        hourRange,
        daysPerPage: format === 'pdf' ? PDF_DAYS_PER_PAGE : undefined,
      });
      const text = exportText(layout, t);
      const renderer = await import('./renderExport');
      const blob =
        format === 'png'
          ? await renderer.renderPng(layout, text)
          : await renderer.renderPdf(layout, text);
      return {
        blob,
        name: exportFileName(trip.name, format, t('export.fileFallback')),
        mime: EXPORT_MIME[format],
      };
    });
  }

  const footer = (
    <ExportActions
      step={step}
      busy={busy}
      ready={ready !== null}
      onGenerate={generate}
      onSaveReady={exporter.saveReady}
      onCancel={close}
    />
  );

  const options: { value: ExportHourRange; label: string; range: string }[] = [
    {
      value: 'fitted',
      label: t('export.rangeFitted'),
      range: rangeLabel(fitted.startMinute, fitted.endMinute),
    },
    { value: 'full', label: t('export.rangeFull'), range: rangeLabel(0, 24 * 60) },
  ];

  return (
    <Modal
      open={open}
      onClose={close}
      closeOnBackdrop={!busy}
      showCloseButton={!busy}
      size="wide"
      title={t('export.title')}
      footer={footer}
    >
      {/* Announces progress and the "ready" step to screen readers. */}
      <p role="status" className="sr-only">
        {step.kind === 'generating' ? t('export.generating') : ready ? t('export.ready') : ''}
      </p>
      {ready ? (
        <p className="mt-0 mb-0 leading-relaxed text-ink-soft">{t('export.readyHint')}</p>
      ) : (
        <>
          <fieldset className="m-0 mb-4 min-w-0 border-0 p-0" disabled={busy}>
            <legend className="mb-2 p-0 text-[13.5px] font-medium text-ink-soft">
              {t('export.rangeLegend')}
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
                    checked={hourRange === option.value}
                    onChange={() => setHourRange(option.value)}
                    className="m-0 size-4 shrink-0 accent-accent-ink"
                  />
                  <span className="font-medium">{option.label}</span>
                  <span className="ms-auto text-[12.5px] whitespace-nowrap text-ink-soft">
                    {option.range}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="mt-0 mb-0 text-[12.5px] leading-relaxed text-ink-soft">
            {t('export.pdfHint', { max: PDF_DAYS_PER_PAGE })}
          </p>
        </>
      )}
    </Modal>
  );
}
