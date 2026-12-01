/**
 * Push to phone, as a display action (`docs/specs/dor-browser.md` -> "Push to
 * phone"): the URLs the Burrow service offers for a page, and the action mode
 * that carries one to the context's handler.
 */
import { useEffect, useState } from 'react';
import type { PhoneUrl } from '../../host/remote/service-protocol';
import { loadPhoneUrls } from '../../remote/burrow/burrow-status-store';

export type PhoneMode = `phone:${string}`;

export const phoneMode = (url: string): PhoneMode => `phone:${url}`;

export const isPhoneMode = (mode: string): mode is PhoneMode => mode.startsWith('phone:');

/** The URL a phone mode pushes. */
export const phoneModeUrl = (mode: PhoneMode) => mode.slice('phone:'.length);

/** Where a phone can open `url`; `null` while loading, with no Burrow service, or on a failed read. */
export function usePhoneUrls(url: string | null): readonly PhoneUrl[] | null {
  const [loaded, setLoaded] = useState<{ url: string; urls: readonly PhoneUrl[] | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let active = true;
    void loadPhoneUrls(url).then(urls => urls, () => null).then(urls => { if (active) setLoaded({ url, urls }); });
    return () => { active = false; };
  }, [url]);
  return loaded?.url === url ? loaded.urls : null;
}
