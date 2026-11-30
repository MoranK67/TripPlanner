import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import type { ExportFormat } from './fileName';
import type { ExportStep } from './useFileExport';

export interface ExportActionsProps {
  step: ExportStep;
  busy: boolean;
  /** Set when the file is made and one more tap must save it (see `useFileExport`). */
  ready: boolean;
  onGenerate: (format: ExportFormat) => void;
  onSaveReady: () => void;
  onCancel: () => void;
}

/** The export dialogs' action row: "שמירה כתמונה" / "שמירה כ־PDF" / cancel, or "save" when ready. */
export function ExportActions({
  step,
  busy,
  ready,
  onGenerate,
  onSaveReady,
  onCancel,
}: ExportActionsProps) {
  const { t } = useTranslation();
  if (ready) {
    return (
      <>
        <Button variant="primary" loading={step.kind === 'saving'} onClick={onSaveReady}>
          {t('export.saveReady')}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </>
    );
  }
  const generating = (format: ExportFormat) => step.kind === 'generating' && step.format === format;
  return (
    <>
      {(['png', 'pdf'] as const).map((format) => (
        <Button
          key={format}
          variant="primary"
          disabled={busy}
          loading={generating(format)}
          onClick={() => onGenerate(format)}
        >
          {generating(format) ? t('export.generating') : t(`export.${format}`)}
        </Button>
      ))}
      <Button variant="ghost" disabled={busy} onClick={onCancel}>
        {t('common.cancel')}
      </Button>
    </>
  );
}
