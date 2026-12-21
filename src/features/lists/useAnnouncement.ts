import { useCallback, useEffect, useRef, useState } from 'react';

/** Delay between clearing the live region and writing the new message. */
export const ANNOUNCE_DELAY_MS = 50;

/**
 * Text for a `role="status"` live region. The region is cleared first and the message written a
 * moment later, so the same message twice in a row ("הועבר למקום 2 מתוך 3") is read again.
 */
export function useAnnouncement(): [message: string, announce: (message: string) => void] {
  const [message, setMessage] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const announce = useCallback((next: string) => {
    window.clearTimeout(timer.current);
    setMessage('');
    timer.current = window.setTimeout(() => setMessage(next), ANNOUNCE_DELAY_MS);
  }, []);
  return [message, announce];
}
