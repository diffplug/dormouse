import { DOCS_PAGES } from "./docs-pages";
import { sitePath } from "dormouse-lib/site/site-paths";
import type { SiteNavLink } from "dormouse-lib/site/SiteHeader";

/** The site's top-level links. */
export const NAV_LINKS: readonly SiteNavLink[] = [
  { href: sitePath("/playground"), label: "Playground" },
  { href: sitePath("/tools"), label: "Tools" },
  { href: "/#download", label: "Download", hideOnMobile: true },
  // `/docs` only ever redirects, so it can never equal the current path — it
  // highlights for the pages it leads to instead. Left bare for that reason:
  // it is an entrypoint `website/public/_redirects` owns, not a served page,
  // so `sitePath` has nothing to point it at.
  {
    href: "/docs",
    label: "Docs",
    covers: DOCS_PAGES.map((page) => page.path),
  },
  { href: "https://github.com/diffplug/dormouse", label: "GitHub", external: true, hideOnMobile: true },
];

/** The links from the playground, which needs none to itself: the marketing
 *  header there and the desktop playground's title bar. */
export const NAV_LINKS_OFF_PLAYGROUND = NAV_LINKS.filter(({ href }) => href !== sitePath("/playground"));
