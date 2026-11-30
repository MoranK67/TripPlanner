import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui';
import { errorMessage } from '@/i18n/errors';
import { platform } from '@/platform';
import type { ExportFormat } from './fileName';

export interface GeneratedFile {
  blob: Blob;
  name: string;
  mime: string;
}

export type ExportStep =
  | { kind: 'idle' }
  | { kind: 'generating'; format: ExportFormat }
  /** Generation outlived the tap's user activation: one more tap opens the share sheet. */
  | { kind: 'ready'; file: GeneratedFile }
  | { kind: 'saving'; file: GeneratedFile };

/**
 * True when the browser reports that the tap's user activation has expired (generation was slow).
 * A share sheet needs a fresh activation, so the dialog asks for one more tap instead.
 */
function userActivationExpired(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
    .userActivation;
  return activation !== undefined && !activation.isActive;
}

/**
 * The make-and-save steps shared by the export dialogs (timetable FR-7, lists LIST-5): make the
 * file, hand it to `platform.saveFile` (share sheet on phones, download on desktop), toast the
 * result, and ask for one more tap when the user activation expired while generating. Results
 * that arrive after the dialog was closed or unmounted are ignored. `onDone` runs after a save.
 */
export function useFileExport(onDone: () => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const [step, setStep] = useState<ExportStep>({ kind: 'idle' });
  const busy = step.kind === 'generating' || step.kind === 'saving';

  const runRef = useRef(0);
  useEffect(() => {
    const runs = runRef;
    return () => {
      runs.current += 1;
    };
  }, []);

  function fail(error: unknown) {
    console.error('[export] export failed', error);
    toast.show(t('export.failed', { reason: errorMessage(error, t) }), { tone: 'error' });
    setStep({ kind: 'idle' });
  }

  async function save(file: GeneratedFile, run: number) {
    setStep({ kind: 'saving', file });
    try {
      const result = await platform.saveFile(file.blob, file.name, file.mime);
      if (run !== runRef.current) return;
      if (result === 'cancelled') {
        // The user closed the share sheet / save dialog: nothing to report.
        setStep({ kind: 'idle' });
        return;
      }
      toast.show(t(result === 'shared' ? 'export.shared' : 'export.saved'));
      setStep({ kind: 'idle' });
      onDone();
    } catch (error) {
      if (run === runRef.current) fail(error);
    }
  }

  async function generate(format: ExportFormat, make: () => Promise<GeneratedFile>) {
    if (busy) return;
    const run = ++runRef.current;
    setStep({ kind: 'generating', format });
    try {
      const file = await make();
      if (run !== runRef.current) return;
      if (userActivationExpired()) {
        setStep({ kind: 'ready', file });
        return;
      }
      await save(file, run);
    } catch (error) {
      if (run === runRef.current) fail(error);
    }
  }

  /** Forgets any running generation and goes back to the start (the dialog closes). */
  function reset() {
    runRef.current += 1;
    setStep({ kind: 'idle' });
  }

  const ready = step.kind === 'ready' || step.kind === 'saving' ? step.file : null;

  return {
    step,
    busy,
    ready,
    generate: (format: ExportFormat, make: () => Promise<GeneratedFile>) =>
      void generate(format, make),
    saveReady: () => {
      if (ready) void save(ready, runRef.current);
    },
    reset,
  };
}
