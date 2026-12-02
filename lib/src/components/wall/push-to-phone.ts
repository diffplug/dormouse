import { useEffect, useState } from 'react';
import type { PhoneUrl } from '../../host/remote/service-protocol';
import { loadPhoneUrls } from '../../remote/burrow/burrow-status-store';

/**
 * Where a phone can open `url` (`docs/specs/dor-browser.md` -> "Push to
 * phone"); `null` while loading, with no Burrow service, or on a failed read.
 */
export function usePhoneUrls(url: string): readonly PhoneUrl[] | null {
  const [urls, setUrls] = useState<readonly PhoneUrl[] | null>(null);
  useEffect(() => {
    let active = true;
    setUrls(null);
    void loadPhoneUrls(url).catch(() => null).then(loaded => { if (active) setUrls(loaded); });
    return () => { active = false; };
  }, [url]);
  return urls;
}
