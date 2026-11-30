import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui';
import { isAbortedError } from '@/i18n/errors';
import { listErrorMessage } from './listMessages';

/** `onError` for list writes: the change was undone, so say why in an error toast (Hebrew). */
export function useListErrorToast(): (error: unknown) => void {
  const { t } = useTranslation();
  const toast = useToast();
  return (error: unknown) => {
    if (isAbortedError(error)) return;
    toast.show(listErrorMessage(error, t), { tone: 'error' });
  };
}
