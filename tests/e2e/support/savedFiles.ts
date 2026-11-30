// Files the app saves through `platform.saveFile` (exports, backups).
//
// Desktop: the app clicks a download link, so Playwright sees a `download`. Phone (touch, a
// `navigator.share` with file support): the app opens the system share sheet. Headless Chromium has
// no usable share sheet, so `captureShares` replaces `navigator.share` / `canShare` with a stub that
// keeps the shared file, as a phone's share sheet would receive it. Either way `saveFileFrom`
// returns the file's name and bytes.
//
// When making the file outlives the tap's user activation, the app asks for one more tap
// ("שמירה או שיתוף"); `saveFileFrom` gives it, so both paths are covered.

import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { t } from './i18n';
import { isPhone } from './pages';

declare global {
  interface Window {
    __e2eShared?: File[];
  }
}

export interface SavedFile {
  name: string;
  bytes: Buffer;
}

/** Phone project only: installs the share-sheet stub before the app loads. No-op on desktop. */
export async function captureShares(page: Page): Promise<void> {
  if (!isPhone(page)) return;
  await page.addInitScript(() => {
    window.__e2eShared = [];
    Object.defineProperty(Navigator.prototype, 'canShare', {
      configurable: true,
      value: (data?: { files?: File[] }) => Array.isArray(data?.files),
    });
    Object.defineProperty(Navigator.prototype, 'share', {
      configurable: true,
      value: async (data?: { files?: File[] }) => {
        window.__e2eShared!.push(...(data?.files ?? []));
      },
    });
  });
}

async function lastShared(page: Page, countBefore: number): Promise<SavedFile> {
  await expect
    // Making a PDF (lazy jsPDF) and, when asked, the extra tap can outlast the default 7 s.
    .poll(() => page.evaluate(() => window.__e2eShared?.length ?? 0), { timeout: 20_000 })
    .toBe(countBefore + 1);
  const file = await page.evaluate(async () => {
    const f = window.__e2eShared!.at(-1)!;
    const bytes = new Uint8Array(await f.arrayBuffer());
    let binary = '';
    bytes.forEach((b) => (binary += String.fromCharCode(b)));
    return { name: f.name, base64: btoa(binary) };
  });
  return { name: file.name, bytes: Buffer.from(file.base64, 'base64') };
}

/**
 * Runs `trigger` (the click that makes and saves a file) and returns the saved file. Needs
 * `captureShares(page)` before the first navigation on the phone project.
 */
export async function saveFileFrom(page: Page, trigger: () => Promise<void>): Promise<SavedFile> {
  const phone = isPhone(page);
  const sharedBefore = phone ? await page.evaluate(() => window.__e2eShared?.length ?? 0) : 0;
  const download = phone ? null : page.waitForEvent('download');
  await trigger();
  const done: Promise<SavedFile> = download
    ? download.then(async (d) => ({
        name: d.suggestedFilename(),
        bytes: await readFile(await d.path()),
      }))
    : lastShared(page, sharedBefore);
  const ready = page.getByRole('button', { name: t('export.saveReady') });
  const extraTap = ready.waitFor({ state: 'visible', timeout: 10_000 }).then(
    () => ready.click(),
    () => undefined,
  );
  const file = await done;
  // Only waited for when the app asked for the extra tap (else it resolves on its own timeout).
  void extraTap;
  return file;
}

/** The toast the app shows after a save: "נשמר" on desktop, "שותף" on the phone. */
export function savedToastKey(page: Page, kind: 'export' | 'backup'): string {
  const shared = isPhone(page);
  if (kind === 'export') return shared ? 'export.shared' : 'export.saved';
  return shared ? 'backup.export.shared' : 'backup.export.saved';
}
