import { HOSTED_THEME_PARAM } from "dormouse-lib/lib/hosted-links";
import { getBundledThemes, setActiveThemeId } from "dormouse-lib/lib/themes/store";

/**
 * Takes the theme a link from the site carries off the address bar, and makes
 * it this origin's pick. One installed on the site is not here to show.
 */
export function takeTheme() {
  const url = new URL(location.href);
  const theme = url.searchParams.get(HOSTED_THEME_PARAM);
  if (theme === null) return;
  url.searchParams.delete(HOSTED_THEME_PARAM);
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  if (getBundledThemes().some(({ id }) => id === theme)) setActiveThemeId(theme);
}
