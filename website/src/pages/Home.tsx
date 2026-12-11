import {
  AppleLogoIcon,
  CheckCircleIcon,
  CubeIcon,
  DesktopIcon,
  DotsThreeOutlineIcon,
  LinuxLogoIcon,
  ScalesIcon,
  StorefrontIcon,
  TerminalIcon,
  WindowsLogoIcon,
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEventHandler, type ReactNode } from "react";
import SiteHeader from "../components/SiteHeader";
import posterUrl from "../assets/video-climb-blink-and-stare.webp";
import videoUrl from "../assets/video-climb-blink-and-stare.mp4";
import visualStudioIconUrl from "../assets/visual-studio-icon.svg";
import { PEEK_MOUSE_BASE, PEEK_MOUSE_SRC, PEEK_MOUSE_TOP_LEFT, PEEK_MOUSE_TOP_RIGHT } from "dormouse-lib/site/peek";
import elevenLabsGrantsUrl from "../assets/elevenlabs-grants.png";
import standaloneLatest from "@standalone-latest";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { SITE_CODE_CLASS, SITE_LINK_CLASS } from "../components/site-tokens";
import { loadPocketDemo, PocketDemoPhone } from "../components/pocket-demo/PocketDemoPhone";
import { ImageToolDemo, loadImageToolWall } from "../components/dor-tool-demo/ImageToolDemo";
import { loadVsCodeDemoWall, VsCodeDemoWindow } from "../components/vscode-demo/VsCodeDemoWindow";
import { StandaloneDemoWindow, type StandaloneSidebar, type StandaloneTab } from "../components/vscode-demo/StandaloneDemoWindow";
import { WindowCarousel } from "../components/WindowCarousel";
import { CopyPasteDemo, loadCopyPasteWall } from "../components/copy-paste-demo/CopyPasteDemo";
import { loadPortsWall, PortsDemo } from "../components/ports-demo/PortsDemo";
import { sitePath } from "dormouse-lib/site/site-paths";
import { ACTION_CLASS, CARD_BASE_CLASS } from "dormouse-lib/site/docs-tokens";
import { Peek, PEEK_HOST_CLASS } from "dormouse-lib/site/PlanCards";
import { HOSTED_REFS, withHostedRef } from "dormouse-lib/lib/hosted-links";

/** Multiplier on scroll required to drive the hero animation.
 *  1 = baseline, 2 = half as sensitive, 0.5 = twice as sensitive. */
const HERO_SLOMO_FACTOR = 2;

/** Scroll runway length in viewport heights. Larger = slower reveal. */
const RUNWAY_VH = 300 * HERO_SLOMO_FACTOR;

/** Scroll thresholds within the pinned runway (0–1) */
const ICON_INITIAL_HIDE_FRAC = 0.67; // Fraction of icon's rendered height hidden at load — leaves top third visible
const HOOK_CROSSFADE_START = 0.05;
const HOOK_CROSSFADE_DURATION = 0.08;
const WORD_THRESHOLDS = [0.25, 0.40, 0.55] as const;
const FOOTNOTE_THRESHOLD = 0.65;
const HEADER_REVEAL_LEAD = 0.04;
/** Runway fractions over which the dormouse line fades out. The dormouse
 *  line fades IN crossfaded with lines 1+2 (shared hookFadeProgress),
 *  then keeps carrying the brand alone until "Multitasking" pops in at
 *  WORD_THRESHOLDS[0] — this range governs that final exit. */
const DORMOUSE_LINE_FADE_OUT_START = 0.17;
const DORMOUSE_LINE_FADE_OUT_END = WORD_THRESHOLDS[0];

/** Fraction of runway where the hero text unpins and scrolls away (0–1).
 *  The video keeps scrubbing underneath. */
const UNPIN_THRESHOLD = 0.8;
const HERO_VIDEO_FPS = 120;

/** Critically-damped smoothing for the scroll value driving the hero animation.
 *  Half-life is the time for the displayed value to close half the gap to the
 *  scroll target — short enough to feel responsive, long enough to absorb the
 *  discrete jumps from clicky mouse wheels (Windows especially). */
const HERO_SCROLL_HALFLIFE_S = 0.06;
const HERO_SCROLL_SETTLE_PX = 0.5;

/** Vertical padding applied to all content sections after the hero. */
const SECTION_PY = "py-8";

/** Runs each loader once the page has loaded and the browser is idle, unless
 *  the reader asked to save data or is on a 2G connection. Returns a cancel. */
function preloadWhenIdle(loaders: readonly (() => Promise<unknown>)[]): () => void {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || connection?.effectiveType?.includes("2g")) return () => {};
  const preload = () => loaders.forEach((load) => void load().catch(() => {}));
  let cancelIdle = () => {};
  const run = () => {
    // Safari has no requestIdleCallback.
    if ("requestIdleCallback" in window) {
      const handle = requestIdleCallback(preload, { timeout: 3000 });
      cancelIdle = () => cancelIdleCallback(handle);
    } else {
      const handle = setTimeout(preload, 500);
      cancelIdle = () => clearTimeout(handle);
    }
  };
  if (document.readyState === "complete") run();
  else addEventListener("load", run, { once: true });
  return () => {
    removeEventListener("load", run);
    cancelIdle();
  };
}

/** Clamp a value to 0–1. */
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** Snap a 0..1 progress to crisp 0/1 endpoints when within `eps`. The scroll
 *  smoother settles asymptotically, so opacity values can land at e.g. 0.004
 *  near a threshold — visually a ghost, and worse, it disables the browser's
 *  `opacity: 0` compositor fast-path. Snapping makes the endpoints exact. */
const snapProgress = (p: number, eps = 0.005): number =>
  p < eps ? 0 : p > 1 - eps ? 1 : p;
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Keeps the page hidden until the hero's first layout and poster are ready,
 * without blanking it for a visit whose JavaScript is off or fails: only a
 * script marks the page pending, and the prerender's inline script opens it
 * after 3 s whatever happens.
 */
const HERO_GATE_ATTR = "data-hero-gate";
const HERO_GATE_STYLE = `html[${HERO_GATE_ATTR}="pending"] .hero-paint-gate { visibility: hidden; }`;
const HERO_GATE_SCRIPT = `(() => {
  const root = document.documentElement;
  root.setAttribute('${HERO_GATE_ATTR}', 'pending');
  setTimeout(() => root.setAttribute('${HERO_GATE_ATTR}', 'open'), 3000);
})();`;

const downloadAccentStyle = {
  "--download-accent": "oklch(72% 0.15 72)",
  "--download-accent-strong": "oklch(77% 0.16 72)",
  "--download-border": "color-mix(in oklch, var(--download-accent) 58%, transparent)",
  "--download-primary": "color-mix(in oklch, var(--download-accent) 72%, var(--color-bg))",
  "--download-primary-hover": "color-mix(in oklch, var(--download-accent-strong) 82%, var(--color-bg))",
  "--download-panel": "color-mix(in oklch, var(--color-surface) 82%, var(--color-bg))",
  "--download-panel-hover": "color-mix(in oklch, var(--download-accent) 12%, var(--download-panel))",
} as CSSProperties;

const DOWNLOAD_BUTTON_BASE =
  "relative z-10 inline-flex min-w-0 items-center justify-start rounded-md border font-display leading-none transition-[rotate,background-color,border-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:group-hover:rotate-0 motion-reduce:group-focus-visible:rotate-0";

const DOWNLOAD_BUTTON_VARIANTS = {
  primary:
    "min-h-14 gap-4 px-6 py-3 text-lg border-[var(--download-accent)] bg-[var(--download-primary)] text-[var(--color-text)] shadow-[0_0_18px_color-mix(in_oklch,var(--download-accent)_18%,transparent)] hover:border-[var(--download-accent-strong)] hover:bg-[var(--download-primary-hover)]",
  wide:
    "min-h-12 gap-3 px-5 py-3 text-base sm:text-lg border-[var(--download-border)] bg-[var(--download-panel)] text-[var(--download-accent)] hover:border-[var(--download-accent)] hover:bg-[var(--download-panel-hover)]",
  compact:
    "min-h-12 gap-3 px-5 py-3 text-base sm:text-lg border-[var(--download-border)] bg-[var(--download-panel)] text-[var(--download-accent)] hover:border-[var(--download-accent)] hover:bg-[var(--download-panel-hover)]",
} as const;

/**
 * One grid for the playground row and the VS Code row, so each column's two
 * buttons share a width: the widest label in that column, no wider.
 *
 * The trailing `1fr` track is what lets the VS Code heading span the row
 * without widening the button columns — an item spanning a flexible track does
 * not size the intrinsic ones. Below `sm` it is one column of full-width buttons.
 */
const DOWNLOAD_GRID_CLASS = "grid gap-3 sm:grid-cols-[repeat(2,max-content)_1fr] sm:gap-x-4";

const PEEK_ROTATION_DEGREES = {
  playground: -1.5,
  compare: 2.0,
  marketplace: 2.0,
  openVsx: 2.5,
  mac: 3.75,
  windows: -3.75,
  linux: -3.75,
  other: 3.75,
} as const;

const PEEK_MOTIONS = {
  playground: {
    faceClass: "origin-top-right",
    mouseClass: PEEK_MOUSE_TOP_LEFT,
  },
  compare: {
    faceClass: "origin-top-left",
    mouseClass: PEEK_MOUSE_TOP_RIGHT,
  },
  marketplace: {
    faceClass: "origin-top-left",
    mouseClass: PEEK_MOUSE_TOP_RIGHT,
  },
  openVsx: {
    faceClass: "origin-bottom-right",
    mouseClass: "bottom-1.5 left-3 rotate-180 group-hover:translate-y-4 group-focus-visible:translate-y-4",
  },
  mac: {
    faceClass: "origin-top-left",
    mouseClass: PEEK_MOUSE_TOP_RIGHT,
  },
  windows: {
    faceClass: "origin-top-right",
    mouseClass: PEEK_MOUSE_TOP_LEFT,
  },
  linux: {
    faceClass: "origin-bottom-left",
    mouseClass: "bottom-1.5 right-3 rotate-180 group-hover:translate-y-4 group-focus-visible:translate-y-4",
  },
  other: {
    faceClass: "origin-bottom-right",
    mouseClass: "bottom-1.5 left-3 rotate-180 group-hover:translate-y-4 group-focus-visible:translate-y-4",
  },
} satisfies Record<keyof typeof PEEK_ROTATION_DEGREES, { faceClass: string; mouseClass: string }>;

const INSTALL_STEPS: Record<string, { pill: string; title: string; steps: string[] }> = {
  "darwin-aarch64": {
    pill: "Mac Silicon",
    title: "Installing on Mac",
    steps: [
      "Double-click the downloaded .tar.gz to extract Dormouse Terminal.app",
      "Drag Dormouse Terminal.app to Applications",
    ],
  },
  "windows-x86_64": {
    pill: "Windows x64",
    title: "Installing on Windows",
    steps: [
      "Double-click the downloaded Dormouse-windows-x64-setup.exe",
      "If SmartScreen appears: More info \u2192 Run anyway",
    ],
  },
  "linux-x86_64": {
    pill: "Linux x64",
    title: "Installing on Linux",
    steps: [
      "Make executable: chmod +x Dormouse-linux-x86_64.AppImage",
      "Run from terminal or double-click to launch",
    ],
  },
};

/** The standalone demo's Workspaces: the one shown, and two beside it, one
 *  still working. */
const STANDALONE_TABS: StandaloneTab[] = [{ name: "acorn", shown: true }, { name: "api", working: true }, { name: "docs" }];
/** Pinned beside them: the project's TODO.md, in the product's Markdown editor. */
const STANDALONE_SIDEBAR: StandaloneSidebar = { name: "notes", scene: "notes", width: 310 };

const FOOTER_LINK_CLASS = "underline hover:text-[var(--color-text)]";
/** The product's account on X, where releases are announced. */
const DORMOUSE_X_URL = "https://x.com/dormouse_sh";
/** The author's Substack, where the project's essays are published. */
const NEDSHED_URL = "https://nedshed.dev";

function DownloadButton({
  href,
  children,
  icon,
  onClick,
  peek,
  variant = "primary",
  fill = false,
}: {
  href: string;
  children: ReactNode;
  icon: ReactNode;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  peek: keyof typeof PEEK_MOTIONS;
  variant?: "primary" | "wide" | "compact";
  /** Fill its grid cell, so a column of them shares one width (`DOWNLOAD_GRID_CLASS`). */
  fill?: boolean;
}) {
  const motion = PEEK_MOTIONS[peek];
  const peekStyle = { "--peek-rotate": `${PEEK_ROTATION_DEGREES[peek]}deg` } as CSSProperties;

  return (
    <a
      href={href}
      onClick={onClick}
      className={`group relative isolate ${fill ? "block" : "inline-block"} overflow-visible transition-[scale] motion-safe:active:scale-[0.97] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-[var(--download-accent)]`}
      style={peekStyle}
    >
      <img
        src={PEEK_MOUSE_SRC}
        alt=""
        aria-hidden="true"
        className={`${PEEK_MOUSE_BASE} ${motion.mouseClass}`}
      />
      <span className={`${DOWNLOAD_BUTTON_BASE} ${motion.faceClass} group-hover:rotate-[var(--peek-rotate)] group-focus-visible:rotate-[var(--peek-rotate)] ${DOWNLOAD_BUTTON_VARIANTS[variant]} ${fill ? "h-full w-full" : "w-full sm:w-auto"}`}>
        <span
          aria-hidden="true"
          className="flex size-6 shrink-0 items-center justify-center"
        >
          {icon}
        </span>
        <span className="min-w-0 truncate">{children}</span>
      </span>
    </a>
  );
}

/**
 * The button tokens `siteButton` reads, pinned to the download section's
 * accent. `body` carries the picked terminal theme's `--vscode-*` for the live
 * demos, so left alone `--docs-accent` would follow that theme's link colour
 * on a page whose own colours a reader cannot retheme.
 */
const FOLLOW_CARD_ACCENT = {
  "--docs-accent": "var(--download-accent)",
  "--docs-button-text": "var(--download-accent)",
} as CSSProperties;

/** The card's lead button: the solid fill of the section's own lead, "Try it in the Playground". */
const FOLLOW_BUTTON_SOLID =
  "flex min-h-12 w-full items-center justify-center rounded-md border px-4 py-3 text-center font-display text-base transition-[background-color,border-color] "
  + "border-[var(--download-accent)] bg-[var(--download-primary)] text-[var(--color-text)] "
  + "hover:border-[var(--download-accent-strong)] hover:bg-[var(--download-primary-hover)]";

/**
 * The card that closes "Get Dormouse": where to follow the project. It wears
 * the Hosted page's founding card (`founding-glow` in lib/src/site/site.css,
 * the one filled button the dormice dance for), so it reads as
 * an action and not as a footnote.
 */
function FollowCard() {
  return (
    <div
      className={`mt-10 flex flex-wrap items-center gap-x-4 gap-y-5 ${CARD_BASE_CLASS} founding-glow`}
      style={FOLLOW_CARD_ACCENT}
    >
      <h3 className="grow font-display text-2xl leading-none text-[var(--color-text)]">Follow along</h3>
      <div className="flex min-w-0 flex-auto flex-wrap gap-3">
        <a href={DORMOUSE_X_URL} target="_blank" rel="noopener" className={`${PEEK_HOST_CLASS} flex-[1_1_max-content]`}>
          <Peek peek="dance" button={FOLLOW_BUTTON_SOLID}>
            <span>
              protips on <svg viewBox="0 0 24 24" aria-hidden="true" className="inline-block size-[1em] align-[-0.1em] fill-current">
                <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.835L0 1.154h7.594l5.243 6.932zM17.61 20.644h2.039L6.487 3.24H4.299z" />
              </svg><span className="sr-only">X</span> @dormouse_sh
            </span>
          </Peek>
        </a>
        <a href={NEDSHED_URL} target="_blank" rel="noopener" className={`${PEEK_HOST_CLASS} flex-[1_1_max-content]`}>
          <Peek peek="right" button={ACTION_CLASS}>
            <span>
              dev log on <svg viewBox="0 0 24 24" aria-hidden="true" className="inline-block size-[1em] align-[-0.1em]" fill="#ff6719">
                <path d="M22.54 8.242H1.46V5.406h21.08zM1.46 10.812V24L12 18.11 22.54 24V10.812zM22.54 0H1.46v2.836h21.08z" />
              </svg><span className="sr-only">Substack</span> nedshed.dev
            </span>
          </Peek>
        </a>
      </div>
    </div>
  );
}

function VsCodeIcon({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 bg-[var(--color-caramel)] ${className}`}
      style={{
        mask: `url("${visualStudioIconUrl}") center / contain no-repeat`,
        WebkitMask: `url("${visualStudioIconUrl}") center / contain no-repeat`,
      }}
    />
  );
}

function DownloadGroupHeader({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center text-[var(--color-caramel)]">
        {icon}
      </span>
      <h3 className="font-display text-xl text-[var(--color-text)]">{children}</h3>
    </div>
  );
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const posterRef = useRef<HTMLImageElement>(null);
  const runwayRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const word0Ref = useRef<HTMLSpanElement>(null);
  const word1Ref = useRef<HTMLSpanElement>(null);
  const word2Ref = useRef<HTMLSpanElement>(null);
  const footnoteRef = useRef<HTMLParagraphElement>(null);
  const headerGroundRef = useRef<HTMLDivElement>(null);
  const headerBrandRef = useRef<HTMLAnchorElement>(null);
  const hookRef = useRef<HTMLDivElement>(null);
  const dormouseLineRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [installGuide, setInstallGuide] = useState<string | null>(null);
  const [heroVideoSrc, setHeroVideoSrc] = useState<string | undefined>();
  const [heroPosterReady, setHeroPosterReady] = useState(false);
  const [heroLayoutReady, setHeroLayoutReady] = useState(false);
  const [showHeroPoster, setShowHeroPoster] = useState(true);
  const heroCanPaint = heroPosterReady && heroLayoutReady;

  // The prerender's inline script has already marked the page pending (or
  // timed out and opened it); a client-side navigation here marks it now.
  useClientLayoutEffect(() => {
    const root = document.documentElement;
    if (heroCanPaint) root.setAttribute(HERO_GATE_ATTR, "open");
    else if (!root.hasAttribute(HERO_GATE_ATTR)) root.setAttribute(HERO_GATE_ATTR, "pending");
  }, [heroCanPaint]);
  useEffect(() => () => document.documentElement.removeAttribute(HERO_GATE_ATTR), []);

  // The demos' modules are most of the page's weight. Fetch them once the page
  // has loaded and the browser is idle, rather than when a demo nears the
  // viewport, so a reader who scrolls finds them ready.
  useEffect(() => preloadWhenIdle([loadVsCodeDemoWall, loadPocketDemo, loadCopyPasteWall, loadImageToolWall, loadPortsWall]), []);

  useEffect(() => {
    let cancelled = false;
    const image = new Image();
    const markReady = () => {
      if (!cancelled) setHeroPosterReady(true);
    };

    image.src = posterUrl;
    if (image.complete && image.naturalWidth > 0) {
      markReady();
    } else if (image.decode) {
      image.decode().then(markReady, markReady);
    } else {
      image.onload = markReady;
      image.onerror = markReady;
    }

    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, []);

  useEffect(() => {
    let objectUrl: string | null = null;
    const abortController = new AbortController();

    fetch(videoUrl, { cache: "force-cache", signal: abortController.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load hero video: ${response.status}`);
        return response.blob();
      })
      .then((blob) => {
        if (abortController.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setShowHeroPoster(true);
        setHeroVideoSrc(objectUrl);
      })
      .catch(() => {
        if (!abortController.signal.aborted) {
          setShowHeroPoster(true);
          setHeroVideoSrc(videoUrl);
        }
      });

    return () => {
      abortController.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, []);

  useClientLayoutEffect(() => {
    const videoElement = videoRef.current;
    const posterElement = posterRef.current;
    const runwayElement = runwayRef.current;
    if (!videoElement || !posterElement || !runwayElement) return;
    const video: HTMLVideoElement = videoElement;
    const poster: HTMLImageElement = posterElement;
    const runway: HTMLDivElement = runwayElement;
    const videoWithFrameCallbacks = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (callback: () => void) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    };

    const wordRefs = [word0Ref, word1Ref, word2Ref];
    let smoothRafId = 0;
    let lastSmoothTimestamp = 0;
    let handoffAnimationFrameId = 0;
    let handoffTimeoutId = 0;
    let videoFrameCallbackId = 0;
    let posterHandoffPending = false;
    let initialVideoRevealPending = false;
    let posterIsVisible = true;
    let videoCanReplacePoster = false;
    let disposed = false;
    let lastSeekFrame = -1;

    // Mobile has native momentum scrolling; layering ours on top fights it
    // (especially on iOS Safari where transforms during scroll are sensitive).
    const isTouchDevice = typeof window.matchMedia === "function"
      && window.matchMedia("(pointer: coarse)").matches;
    const reducedMotion = prefersReducedMotion();
    const skipSmoothing = reducedMotion || isTouchDevice;
    // The hero's words fade without rising for readers who ask for less motion.
    const travel = reducedMotion ? 0 : 1;

    const readRunwayScroll = () => -runway.getBoundingClientRect().top;
    let smoothScroll = readRunwayScroll();

    function setPosterVisible(visible: boolean) {
      if (posterIsVisible === visible) return;
      posterIsVisible = visible;
      setShowHeroPoster(visible);
    }

    function cancelPosterHandoff() {
      posterHandoffPending = false;
      if (videoFrameCallbackId && videoWithFrameCallbacks.cancelVideoFrameCallback) {
        videoWithFrameCallbacks.cancelVideoFrameCallback(videoFrameCallbackId);
      }
      videoFrameCallbackId = 0;
      if (handoffAnimationFrameId) cancelAnimationFrame(handoffAnimationFrameId);
      handoffAnimationFrameId = 0;
      if (handoffTimeoutId) window.clearTimeout(handoffTimeoutId);
      handoffTimeoutId = 0;
    }

    function completePosterHandoff() {
      if (disposed) return;
      cancelPosterHandoff();
      setPosterVisible(false);
    }

    function revealInitialVideoFrame() {
      if (disposed || videoCanReplacePoster) return;
      initialVideoRevealPending = false;
      videoCanReplacePoster = true;
      scheduleScrollSync();
    }

    function scheduleInitialVideoReveal() {
      if (videoCanReplacePoster || initialVideoRevealPending) return;
      initialVideoRevealPending = true;

      if (videoWithFrameCallbacks.requestVideoFrameCallback) {
        videoWithFrameCallbacks.requestVideoFrameCallback(revealInitialVideoFrame);
        window.setTimeout(revealInitialVideoFrame, 500);
        return;
      }

      requestAnimationFrame(() => requestAnimationFrame(revealInitialVideoFrame));
    }

    function schedulePosterHandoff() {
      if (!posterIsVisible || posterHandoffPending) return;
      posterHandoffPending = true;

      if (videoWithFrameCallbacks.requestVideoFrameCallback) {
        videoFrameCallbackId = videoWithFrameCallbacks.requestVideoFrameCallback(() => {
          videoFrameCallbackId = 0;
          completePosterHandoff();
        });
        handoffTimeoutId = window.setTimeout(completePosterHandoff, 500);
        return;
      }

      handoffAnimationFrameId = requestAnimationFrame(() => {
        handoffAnimationFrameId = requestAnimationFrame(() => {
          handoffAnimationFrameId = 0;
          completePosterHandoff();
        });
      });
    }

    function syncScrollState(runwayScroll: number, scrollLag: number) {
      if (disposed) return;

      const runwayHeight = runway.offsetHeight - window.innerHeight;
      const fraction = runwayHeight > 0
        ? clamp01(runwayScroll / runwayHeight)
        : 0;

      // Rendered icon height (object-contain preserves aspect ratio within container).
      const naturalAspect = video.videoWidth && video.videoHeight
        ? video.videoWidth / video.videoHeight
        : 1.22; // fallback before metadata loads
      const containerAspect = video.offsetWidth / video.offsetHeight;
      const iconHeight = naturalAspect > containerAspect
        ? video.offsetWidth / naturalAspect  // width-limited
        : video.offsetHeight;                 // height-limited
      // Slomo stretches scroll-px without changing the at-rest pixel offset.
      const iconHidePx = iconHeight * ICON_INITIAL_HIDE_FRAC;
      const iconRiseScroll = iconHidePx * HERO_SLOMO_FACTOR;

      // Scrub video: hold frame 0 during icon rise, then scrub remaining range.
      // Quantize to source frames and skip duplicate frame requests. This avoids
      // issuing repeated seeks while a previous frame seek is still resolving.
      let targetFrame = 0;
      if (video.duration && isFinite(video.duration)) {
        let target = 0;
        if (runwayScroll >= iconRiseScroll) {
          const videoProgress = (runwayHeight - iconRiseScroll) > 0
            ? clamp01((runwayScroll - iconRiseScroll) / (runwayHeight - iconRiseScroll))
            : 0;
          target = videoProgress * video.duration;
        }
        const maxFrame = Math.max(0, Math.round(video.duration * HERO_VIDEO_FPS) - 1);
        targetFrame = Math.min(maxFrame, Math.max(0, Math.round(target * HERO_VIDEO_FPS)));
        const targetTime = targetFrame / HERO_VIDEO_FPS;
        const frameDuration = 1 / HERO_VIDEO_FPS;
        const frameIsCurrent = Math.abs(video.currentTime - targetTime) <= frameDuration / 2;

        if (targetFrame === 0) {
          cancelPosterHandoff();
          if (!frameIsCurrent && !video.seeking) {
            video.currentTime = targetTime;
          }
          lastSeekFrame = 0;
          setPosterVisible(!(videoCanReplacePoster && frameIsCurrent && !video.seeking));
        } else if (targetFrame !== lastSeekFrame || (!video.seeking && !frameIsCurrent)) {
          const needsPosterHandoff = posterIsVisible;
          if (needsPosterHandoff) cancelPosterHandoff();
          lastSeekFrame = targetFrame;
          video.currentTime = targetTime;
          if (needsPosterHandoff) schedulePosterHandoff();
        } else if (!video.seeking) {
          schedulePosterHandoff();
        }
      } else {
        setPosterVisible(true);
      }

      // Reveal words
      for (let i = 0; i < WORD_THRESHOLDS.length; i++) {
        const el = wordRefs[i].current;
        if (!el) continue;
        const progress = clamp01(
          (fraction - WORD_THRESHOLDS[i]) / 0.08
        );
        el.style.opacity = String(snapProgress(progress));
        el.style.transform = `translateY(${(1 - progress) * 12 * travel}px)`;
      }

      // Footnote
      const footnoteProgress = snapProgress(clamp01(
        (fraction - FOOTNOTE_THRESHOLD) / 0.08
      ));
      if (footnoteRef.current) footnoteRef.current.style.opacity = String(footnoteProgress * 0.7);

      // Header: reveal brand + background just before the tmux-shortcuts
      // footnote appears, so it reads as dark once the line is visible.
      const headerProgress = snapProgress(clamp01(
        (fraction - (FOOTNOTE_THRESHOLD - HEADER_REVEAL_LEAD)) / HEADER_REVEAL_LEAD
      ));
      if (headerBrandRef.current) {
        headerBrandRef.current.style.opacity = String(headerProgress);
      }
      if (headerGroundRef.current) headerGroundRef.current.style.opacity = String(headerProgress);

      // Slide video + hero up once the content section enters the viewport.
      // Both start at the same scroll position so they move in lockstep.
      const contentEnterScroll = runway.offsetHeight * UNPIN_THRESHOLD - window.innerHeight;
      const slideAmount = Math.max(0, runwayScroll - contentEnterScroll);

      // Icon-rise (lifts at rate 1/SLOMO), then unpin slide takes over.
      const iconCurrentOffset = Math.max(0, iconHidePx - runwayScroll / HERO_SLOMO_FACTOR);
      const videoTranslateY = iconCurrentOffset > 0
        ? iconCurrentOffset
        : slideAmount > 0 ? -slideAmount : 0;
      const mediaTransform = `translate3d(0, ${videoTranslateY.toFixed(3)}px, 0)`;
      video.style.transform = mediaTransform;
      poster.style.transform = mediaTransform;

      // Hook text: visible on load, then fades out early in the runway.
      // hookFadeProgress: 0 = fully visible, 1 = fully gone. Shared with the
      // dormouse line so its fade-in crossfades exactly with this fade-out.
      const hookFadeProgress = clamp01(
        (fraction - HOOK_CROSSFADE_START) / HOOK_CROSSFADE_DURATION
      );
      if (hookRef.current) {
        hookRef.current.style.opacity = String(snapProgress(1 - hookFadeProgress));
        hookRef.current.style.transform = `translateY(${-hookFadeProgress * 24 * travel}px)`;
      }

      // Dormouse line ("A dormouse knows when to wake."): fades in exactly as
      // lines 1+2 are leaving (shared hookFadeProgress = a true crossfade),
      // holds while the icon settles, then fades out before "Multitasking" pops in.
      if (dormouseLineRef.current) {
        const fadeIn = hookFadeProgress;
        const fadeOut = clamp01(
          (fraction - DORMOUSE_LINE_FADE_OUT_START)
            / (DORMOUSE_LINE_FADE_OUT_END - DORMOUSE_LINE_FADE_OUT_START)
        );
        dormouseLineRef.current.style.opacity = String(snapProgress(fadeIn * (1 - fadeOut)));
        // (1-fadeIn) lifts it into place from below as it appears; fadeOut
        // lifts it further out as it leaves, matching the hook's exit motion.
        const translateY = ((1 - fadeIn) * 8 + fadeOut * -20) * travel;
        dormouseLineRef.current.style.transform = `translateY(${translateY.toFixed(2)}px)`;
      }

      // Hero: cap so it stops at unstick (fraction = 1); natural scroll takes over.
      const maxHeroOffset = runway.offsetHeight * (1 - UNPIN_THRESHOLD);
      const heroOffset = Math.min(slideAmount, maxHeroOffset);
      if (heroRef.current) {
        heroRef.current.style.transform = heroOffset > 0
          ? `translate3d(0, -${heroOffset.toFixed(3)}px, 0)`
          : '';
      }

      // Counter-translate the (natively-scrolled) content section by the same
      // lag the smoother is closing, so its top edge tracks the smoothed video.
      // Done last to avoid forcing layout between the reads above.
      if (contentRef.current) {
        contentRef.current.style.transform = scrollLag !== 0
          ? `translate3d(0, ${scrollLag.toFixed(3)}px, 0)`
          : '';
      }
    }

    function smoothFrame(now: number) {
      if (disposed) {
        smoothRafId = 0;
        return;
      }
      // Clamp dt so a tab returning from background doesn't snap-jump.
      const dt = Math.min(0.1, (now - lastSmoothTimestamp) / 1000);
      lastSmoothTimestamp = now;

      const target = readRunwayScroll();

      if (skipSmoothing) {
        smoothScroll = target;
      } else {
        const decay = Math.exp(-Math.LN2 * dt / HERO_SCROLL_HALFLIFE_S);
        smoothScroll = target - (target - smoothScroll) * decay;
      }

      // Snap before paint so the final frame clears the lag transform exactly.
      const settled = Math.abs(target - smoothScroll) <= HERO_SCROLL_SETTLE_PX;
      if (settled) smoothScroll = target;

      syncScrollState(smoothScroll, target - smoothScroll);

      if (settled) {
        smoothRafId = 0;
        if (contentRef.current) contentRef.current.style.willChange = '';
      } else {
        smoothRafId = requestAnimationFrame(smoothFrame);
      }
    }

    function scheduleScrollSync() {
      if (smoothRafId) return;
      // Promote the content layer only while smoothing is active. Toggling
      // (vs. always-on) avoids holding a composited layer for the page
      // lifetime when no animation is in flight.
      if (contentRef.current) contentRef.current.style.willChange = 'transform';
      lastSmoothTimestamp = performance.now();
      smoothRafId = requestAnimationFrame(smoothFrame);
    }

    // Mobile unlock
    let unlocked = false;
    let unlockPending = false;
    function unlock() {
      if (unlocked || unlockPending) return;
      if (!video.currentSrc) return;
      unlockPending = true;
      video.play().then(() => {
        video.pause();
        unlocked = true;
        window.removeEventListener("touchstart", unlock);
        scheduleScrollSync();
      }).catch(() => {
        unlocked = false;
      }).finally(() => {
        unlockPending = false;
      });
    }
    window.addEventListener("touchstart", unlock, { passive: true });
    const handleCanPlayThrough = () => {
      unlocked = true;
      scheduleInitialVideoReveal();
      scheduleScrollSync();
    };
    const handleLoadedMetadata = () => {
      lastSeekFrame = -1;
      videoCanReplacePoster = false;
      initialVideoRevealPending = false;
      cancelPosterHandoff();
      setPosterVisible(true);
      scheduleScrollSync();
    };
    const handleLoadedData = () => {
      scheduleInitialVideoReveal();
      scheduleScrollSync();
    };
    video.addEventListener("canplaythrough", handleCanPlayThrough, { once: true });
    video.addEventListener("loadeddata", handleLoadedData);
    video.addEventListener("loadedmetadata", handleLoadedMetadata);
    video.addEventListener("durationchange", scheduleScrollSync);
    video.addEventListener("seeked", scheduleScrollSync);

    function onScroll() {
      if (!unlocked) unlock();
      scheduleScrollSync();
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    syncScrollState(smoothScroll, 0); // initial position, before first paint
    setHeroLayoutReady(true);

    return () => {
      disposed = true;
      cancelPosterHandoff();
      if (smoothRafId) cancelAnimationFrame(smoothRafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("touchstart", unlock);
      video.removeEventListener("canplaythrough", handleCanPlayThrough);
      video.removeEventListener("loadeddata", handleLoadedData);
      video.removeEventListener("loadedmetadata", handleLoadedMetadata);
      video.removeEventListener("durationchange", scheduleScrollSync);
      video.removeEventListener("seeked", scheduleScrollSync);
    };
  }, []);

  return (
    <div className="hero-paint-gate">
      <style>{HERO_GATE_STYLE}</style>
      <script dangerouslySetInnerHTML={{ __html: HERO_GATE_SCRIPT }} />
      <SiteHeader groundRef={headerGroundRef} brandRef={headerBrandRef} brandVisible={false} />

      {/* ── Fixed video layer — bottom-anchored, scrubs for the full runway ── */}
      <video
        ref={videoRef}
        src={heroVideoSrc}
        poster={posterUrl}
        muted
        playsInline
        preload="auto"
        className="fixed bottom-0 left-0 w-full object-contain object-bottom z-0 will-change-transform"
        style={{
          height: "min(500px, calc(100vh - 420px))",
        }}
      />
      <img
        ref={posterRef}
        src={posterUrl}
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 left-0 w-full object-contain object-bottom z-0 will-change-transform"
        style={{
          height: "min(500px, calc(100vh - 420px))",
          opacity: showHeroPoster ? 1 : 0,
        }}
      />

      {/* ── Pinned scroll runway: hero text overlay ── */}
      <div ref={runwayRef} style={{ height: `${RUNWAY_VH}vh` }}>
        <div ref={heroRef} className="sticky top-0 flex flex-col items-center z-[1] will-change-transform" style={{ height: "100vh" }}>
          {/* Hook copy — lines 1+2 visible on load and fade out as the icon
              nears the top. The dormouse line is a sibling, not a child of
              hookRef, so its opacity is driven independently and it can
              linger after lines 1+2 are gone. */}
          <div className="absolute top-20 md:top-24 left-0 right-0 flex flex-col items-center text-center px-6 font-display text-[clamp(2rem,4vw+0.5rem,3.5rem)] leading-tight gap-3">
            <div ref={hookRef} className="flex flex-col items-center gap-3 will-change-transform">
              <span>So many terminals.</span>
              <span>Which ones need attention?</span>
            </div>
            <span
              ref={dormouseLineRef}
              className="will-change-transform"
              style={{ opacity: 0 }}
            >
              A <span className="text-[var(--color-caramel)]">dormouse</span> knows when to wake.
            </span>
          </div>
          {/* Hero words — crossfade in place with the hook, just below the header */}
          <div className="absolute top-20 md:top-24 left-0 right-0 flex flex-col items-center text-center px-6 gap-1 font-display text-[clamp(2.5rem,5vw+0.5rem,4rem)]">
            <span ref={word0Ref} style={{ opacity: 0 }}>
              Multitasking
            </span>
            <span ref={word1Ref} style={{ opacity: 0 }}>
              terminal
            </span>
            <span ref={word2Ref} style={{ opacity: 0 }}>
              <span className="text-[var(--color-caramel)]">for mice and thumbs</span>
            </span>
            <p
              ref={footnoteRef}
              className="-mt-1 text-lg"
              style={{ opacity: 0 }}
            >
              (and hotkey wizards too)
            </p>
          </div>
        </div>
      </div>

      {/* ── Content sections — pulled up to appear as video starts scrolling ── */}
      <div ref={contentRef} className="relative z-10 bg-[var(--color-bg)]" style={{ marginTop: `-${(1 - UNPIN_THRESHOLD) * RUNWAY_VH}vh` }}>
        {/* 1. Distribution + layout — one terminal, two homes */}
        <section id="features" className={`mx-auto max-w-5xl px-4 md:px-6 ${SECTION_PY}`}>
          <div>
            <h2 className="font-display text-[clamp(1.5rem,2.5vw+0.5rem,2.25rem)] mb-6">Tmux with browsers, for VS Code and Standalone</h2>
            <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
              <p className="text-lg leading-relaxed opacity-70">
                Soft as a mouse, sharp as a tmux. A real tiling layout for
                terminals and browser embeds.
                Do it all with the mouse, or keep your hands on the keyboard with
                tmux keybinds.
              </p>
              <p className="text-lg leading-relaxed opacity-70">
                Inside VS Code it follows your theme exactly - hard to tell it isn't built in.
                Standalone, it's a Tauri app that starts in a blink. Same features in both places.
              </p>
            </div>
          </div>
          <WindowCarousel
            className="mt-8"
            slides={[
              { label: "VS Code", content: <VsCodeDemoWindow tab="video" panel="agent" playable aspect={0.66} /> },
              { label: "Standalone", content: <StandaloneDemoWindow scene="standalone" tabs={STANDALONE_TABS} sidebar={STANDALONE_SIDEBAR} playable aspect={0.66} /> },
            ]}
          />
        </section>
        {/* Section 2: image left, text right */}
        <section id="notify" className={`mx-auto max-w-5xl px-4 md:px-6 ${SECTION_PY} grid md:grid-cols-[minmax(0,292px)_1fr] gap-8 md:gap-12 items-start`}>
          <PocketDemoPhone size={0.8625} className="order-2 md:order-1 mx-auto" />
          {/* One column: the heading, the phone, then the text. */}
          <div className="contents md:block md:order-2">
            <h2 className="order-1 font-display text-xl text-[var(--color-text)] md:mb-6">
              Your laptop on your phone
            </h2>
            <div className="order-3">
              <p className="mb-4 text-lg leading-relaxed opacity-70">
                Your agent hits a permission prompt four minutes after you leave,
                then sits there until you get back. The agent tells Dormouse it
                needs you, so Dormouse sends a push notification to your phone.
              </p>
              <p className="mb-4 text-lg leading-relaxed opacity-70">
                Tap it and keep going - all the terminals and browsers
                from your laptop are available on your phone. Scroll and
                enter common keys while viewing in full screen with Dormouse's
                gesture-based menu. You can{" "}
                <a href={sitePath("/playground/pocket")} className={SITE_LINK_CLASS}>try it right now in the mobile playground</a>.
              </p>
              <p className="mb-4 text-lg leading-relaxed opacity-70">
                To make this work, there has to be a coordinating server somewhere. You can{" "}
                <a href={sitePath("/hosted")} className={SITE_LINK_CLASS}>pay us to use ours</a>{" "}
                or you can{" "}
                <a href={sitePath("/self-host")} className={SITE_LINK_CLASS}>self-host your own</a>.
              </p>
              <p className="text-lg leading-relaxed opacity-70">
                The data is end-to-end encrypted between your laptop and your phone, peer-to-peer over WebRTC whenever the network allows it.
                You're not relying on any cloud services for access control,
                and the full application gets audited every night with heavier pentest audits every month.
                More info in our <a href={sitePath("/security")} className={SITE_LINK_CLASS}>security docs</a>.
              </p>
            </div>
          </div>
        </section>

        {/* 3. Port awareness — text left, a dev server opening its page right */}
        <section className={`mx-auto max-w-5xl px-4 md:px-6 ${SECTION_PY} grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-8 md:gap-12 items-center`}>
          <div>
            <h2 className="font-display text-xl mb-6">Terminals that know their ports</h2>
            <p className="text-lg leading-relaxed opacity-70 mb-4">
              Six dev servers running on different worktrees. Are you sure
              your browser is looking at the right port?
            </p>
            <p className="text-lg leading-relaxed opacity-70 mb-3">
              Right-click a terminal pane and Dormouse will look at that
              pane's process tree to see which ports it opened. One click and
              you can send it to:
            </p>
            <ul className="list-disc space-y-1 pl-6 text-lg leading-relaxed opacity-70">
              <li>your system browser</li>
              <li>a browser inside of Dormouse</li>
              <li>a Playwright or agent-browser instance</li>
              <li>your phone as a push notification</li>
            </ul>
          </div>
          <PortsDemo />
        </section>

        {/* 4. Dor Tools — the image editor at work left, text right (text first on a phone) */}
        <section id="tools" className={`mx-auto max-w-5xl px-4 md:px-6 ${SECTION_PY} grid md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-8 md:gap-12 items-center`}>
          <ImageToolDemo className="order-2 md:order-1" />
          <div className="order-1 md:order-2">
            <h2 className="font-display text-xl mb-6">Pretty tools for you and your agents</h2>
            <p className="text-lg leading-relaxed opacity-70 mb-4">
              A browser and a terminal in one pane. How was it ever so hard?
            </p>
            <p className="text-lg leading-relaxed opacity-70 mb-4">
              5 seconds of integration work and your dev servers are now Tools,
              with folder-based deduplication so you never look at a server
              from the wrong worktree again.
            </p>
            <p className="text-lg leading-relaxed opacity-70 mb-4">
              5 minutes of integration work and you can make your own tools with
              navigation, save, dehydration, etc. One click and you have a coding
              agent ready to improve the tool you were in the middle of using.
            </p>
            <p className="text-lg leading-relaxed opacity-70">
              Commit the tools to your project repo, keep them as global personal
              tools, or anything in-between.
            </p>
          </div>
        </section>

        {/* 5. Selection and copy/paste — text left, the copy-paste demo right */}
        <section className={`mx-auto max-w-5xl px-4 md:px-6 ${SECTION_PY} grid md:grid-cols-[2fr_3fr] gap-8 md:gap-12 items-start`}>
          <CopyPasteDemo className="order-2" />
          <div className="order-1">
            <h2 className="font-display text-xl mb-6">Select and copy-paste like you meant</h2>
            <p className="text-lg leading-relaxed opacity-70">
              Click and drag in a "mouse conformant" terminal doesn't select
              text; it fires escape code{" "}
              <code className={SITE_CODE_CLASS}>{"\\e[<0;x;yM"}</code>{" "}
              at whatever's running. Dormouse notices when a TUI has grabbed the
              mouse and hands you a one-click override, so you can just — select
              the thing.
            </p>
          </div>
        </section>

        <section id="download" className={`mx-auto max-w-5xl px-4 md:px-6 ${SECTION_PY}`} style={downloadAccentStyle}>
          <h2 className="font-display text-[clamp(1.5rem,2.5vw+0.5rem,2.25rem)] text-[var(--color-text)]">Get Dormouse</h2>
          <p className="mb-4 text-lg leading-relaxed opacity-70">A dormouse knows when to wake up. Multitasking terminal for mice and thumbs.</p>
          <div className={DOWNLOAD_GRID_CLASS}>
            <DownloadButton
              href={sitePath("/playground")}
              icon={<TerminalIcon size={26} weight="bold" />}
              peek="playground"
              fill
            >
              Try it in the Playground
            </DownloadButton>
            <DownloadButton
              href={sitePath("/comparison")}
              icon={<ScalesIcon size={22} weight="bold" />}
              peek="compare"
              variant="wide"
              fill
            >
              Compare to…
            </DownloadButton>

            <div className="mt-7 sm:col-span-full">
              <DownloadGroupHeader icon={<VsCodeIcon className="size-6" />}>VS Code Extension</DownloadGroupHeader>
              <p className="mb-1 text-lg leading-relaxed opacity-70">Also works in Cursor, Windsurf, Antigravity, or any other VS Code fork.</p>
            </div>
            <DownloadButton
              href="https://marketplace.visualstudio.com/items?itemName=diffplug.dormouse"
              icon={<StorefrontIcon size={22} weight="bold" />}
              peek="marketplace"
              variant="wide"
              fill
            >
              Visual Studio Marketplace
            </DownloadButton>
            <DownloadButton
              href="https://open-vsx.org/extension/diffplug/dormouse"
              icon={<CubeIcon size={22} weight="bold" />}
              peek="openVsx"
              variant="wide"
              fill
            >
              Open VSX Registry
            </DownloadButton>
          </div>

          <div className="mt-8">
            <div>
              <DownloadGroupHeader icon={<DesktopIcon size={24} weight="bold" />}>Standalone App</DownloadGroupHeader>
              <p className="mb-4 text-lg leading-relaxed opacity-70">Don't settle for your operating system's built-in terminal. Get a nice one.</p>
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-3">
                <DownloadButton
                  href={standaloneLatest.platforms["darwin-aarch64"].url}
                  onClick={() => setInstallGuide("darwin-aarch64")}
                  icon={<AppleLogoIcon size={22} weight="fill" />}
                  peek="mac"
                  variant="compact"
                >
                  {INSTALL_STEPS["darwin-aarch64"].pill}
                </DownloadButton>
                <DownloadButton
                  href={standaloneLatest.platforms["windows-x86_64"].url}
                  onClick={() => setInstallGuide("windows-x86_64")}
                  icon={<WindowsLogoIcon size={22} weight="fill" />}
                  peek="windows"
                  variant="compact"
                >
                  {INSTALL_STEPS["windows-x86_64"].pill}
                </DownloadButton>
                <DownloadButton
                  href={standaloneLatest.platforms["linux-x86_64"].url}
                  onClick={() => setInstallGuide("linux-x86_64")}
                  icon={<LinuxLogoIcon size={22} weight="fill" />}
                  peek="linux"
                  variant="compact"
                >
                  {INSTALL_STEPS["linux-x86_64"].pill}
                </DownloadButton>
                <DownloadButton
                  href="https://github.com/diffplug/dormouse/issues/8"
                  icon={<DotsThreeOutlineIcon size={22} weight="fill" />}
                  peek="other"
                  variant="compact"
                >
                  Other
                </DownloadButton>
              </div>
              {installGuide && INSTALL_STEPS[installGuide] && (
                <div className="mt-8 rounded-lg border border-[var(--color-text)]/20 bg-[var(--color-text)]/5 px-5 py-5 sm:px-6">
                  <p className="mb-4 flex items-center gap-3 text-lg font-display text-[var(--color-text)]">
                    <CheckCircleIcon size={26} weight="bold" className="shrink-0 text-green-500" aria-hidden="true" />
                    <span>Download started!</span>
                  </p>
                  <p className="mb-3 border-b border-[var(--color-text)]/10 pb-3 font-display text-base uppercase text-[var(--download-accent)]">{INSTALL_STEPS[installGuide].title}</p>
                  <ol className="space-y-2 text-lg">
                    {INSTALL_STEPS[installGuide].steps.map((step, i) => (
                      <li key={i} className="flex gap-2">
                        <span className="shrink-0 text-[var(--download-accent)]">{i + 1}.</span>
                        <span className="opacity-70">{step}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          </div>
          <FollowCard />
        </section>

        <footer className="border-t border-[var(--color-text)]/20 py-10">
          <div className="mx-auto max-w-5xl px-4 md:px-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-base text-center text-[var(--color-text)]/50">
            <a href={sitePath("/dor")} className={FOOTER_LINK_CLASS}>CLI reference</a>
            <a href={sitePath("/agent-skill")} className={FOOTER_LINK_CLASS}>Agent skill</a>
            <a href={sitePath("/self-host")} className={FOOTER_LINK_CLASS}>How to self-host</a>
            <a href={withHostedRef(sitePath("/hosted"), HOSTED_REFS.home)} className={FOOTER_LINK_CLASS}>Dormouse Hosted</a>
            <a href={sitePath("/security")} className={FOOTER_LINK_CLASS}>Security</a>
            <a href={sitePath("/privacy")} className={FOOTER_LINK_CLASS}>Hosted privacy</a>
            <a href={sitePath("/terms")} className={FOOTER_LINK_CLASS}>Hosted terms</a>
            <a href={sitePath("/supply-chain")} className={FOOTER_LINK_CLASS}>Supply Chain</a>
            <a href="https://github.com/diffplug/dormouse/issues" className={FOOTER_LINK_CLASS}>Report an issue</a>
            <a href={DORMOUSE_X_URL} className={FOOTER_LINK_CLASS}>@dormouse_sh on X</a>
            <p>
              Built by{" "}
              <a href={NEDSHED_URL} className={FOOTER_LINK_CLASS}>nedshed.dev</a>{" "}
              <span className="whitespace-nowrap">
                (the labs division of{" "}
                <a href="https://diffplug.com" className={FOOTER_LINK_CLASS}>DiffPlug LLC</a>)
              </span>
            </p>
            {/* The ElevenLabs Grants program requires this logo at the bottom of the site. A mask so it takes the theme's text color. */}
            <a
              href="https://elevenlabs.io/startup-grants"
              aria-label="ElevenLabs Grants"
              className="block h-3 w-[137px] bg-[var(--color-text)]/50 hover:bg-[var(--color-text)]"
              style={{
                maskImage: `url("${elevenLabsGrantsUrl}")`,
                maskSize: "contain",
                maskRepeat: "no-repeat",
              }}
            />
          </div>
        </footer>
      </div>
    </div>
  );
}
