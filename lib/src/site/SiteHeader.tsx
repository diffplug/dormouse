import type { CSSProperties, ReactNode, Ref } from "react";

export interface SiteNavLink {
  href: string;
  label: string;
  external?: boolean;
  /** The breakpoint below which the link is hidden; the wider, the sooner it goes. */
  hideBelow?: "md" | "lg";
  /** Paths this entry highlights for, when the href itself is never a page. */
  covers?: readonly string[];
}

const HIDE_BELOW = { md: "hidden md:inline-flex ", lg: "hidden lg:inline-flex " } as const;

interface SiteHeaderProps {
  /** A dark, blurred ground under the header's content, drawn only when given
   *  and transparent until its owner fades it in (Home's scroll). */
  groundRef?: Ref<HTMLDivElement>;
  /** The site's top-level links, in order. */
  links: readonly SiteNavLink[];
  /** Current path — highlights matching nav link */
  activePath?: string;
  /** Where the wordmark goes. */
  brandHref?: string;
  /** A product name set beside the wordmark, linking to the site root. */
  title?: string;
  /** Ref for the brand link (used by Home scroll animation) */
  brandRef?: Ref<HTMLAnchorElement>;
  /** Whether brand is on a non-home page (visible + grey) vs home (hidden, animated in) */
  brandVisible?: boolean;
  /** Optional header control, used by the Pocket playground's theme picker. */
  controls?: ReactNode;
  /** Extra inline styles for the header element (background, blur, etc.) */
  style?: CSSProperties;
}

/**
 * The dormouse.sh header: the caramel wordmark and the site's links, fixed
 * at h-16 / md:h-20, which every page offsets its content by. On Home the
 * brand fades in via scroll; on other pages it's always visible. Other pages
 * set its background and blur as inline styles on the root element; Home
 * fades in `groundRef` instead, so a scroll animates only opacity.
 */
function SiteHeader({
  groundRef,
  links,
  activePath,
  brandHref = "/",
  title,
  brandRef,
  brandVisible = true,
  controls,
  style,
}: SiteHeaderProps) {
  const headerStyle: CSSProperties = { color: "var(--color-text)", ...style };

  return (
    <header
      className="fixed top-0 left-0 right-0 z-20 flex h-16 items-center justify-between gap-3 px-4 font-display text-lg md:h-20 md:px-8"
      style={headerStyle}
    >
      {groundRef ? (
        <div ref={groundRef} aria-hidden="true" className="absolute inset-0 -z-10 bg-black/60 backdrop-blur-[4px]" style={{ opacity: 0 }} />
      ) : null}
      <div className="flex shrink-0 items-baseline gap-2.5">
        <a
          ref={brandRef}
          href={brandHref}
          className={`text-xl text-[var(--color-caramel)]${brandVisible ? " cursor-pointer" : ""}`}
          style={brandVisible ? undefined : { opacity: 0 }}
        >
          Dormouse
        </a>
        {title ? <a href="/" className="text-xl">{title}</a> : null}
      </div>
      <div className="ml-auto flex min-w-0 items-center gap-3 md:gap-8">
        {controls ? <div className="min-w-0">{controls}</div> : null}
        <nav className="flex shrink-0 items-center gap-3 text-sm min-[360px]:gap-4 min-[360px]:text-base sm:gap-5 sm:text-lg md:gap-10">
          {links.map(({ href, label, external, hideBelow, covers }) => {
            const isActive = activePath === href || (activePath !== undefined && (covers?.includes(activePath) ?? false));
            return (
              <a
                key={href}
                href={href}
                className={`min-h-11 cursor-pointer items-center transition-colors ${
                  hideBelow ? HIDE_BELOW[hideBelow] : "inline-flex "
                }${isActive ? "text-[var(--color-caramel)]" : "hover:text-[var(--color-caramel)]"}`}
                {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              >
                {label}
              </a>
            );
          })}
        </nav>
      </div>
    </header>
  );
}

export default SiteHeader;
