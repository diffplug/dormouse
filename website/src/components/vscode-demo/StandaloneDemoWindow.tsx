import { Suspense, useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { PlusIcon, SidebarSimpleIcon, XIcon } from "@phosphor-icons/react";
import {
  APP_BAR_HEIGHT_PX,
  chromeButton,
  DOOR_TAB_CLASS,
  HEADER_PALETTE,
  PANE_GUTTER_PX,
  TAB_INACTIVE_FADE_STYLE,
  tabWallJoinBackground,
} from "dormouse-lib/components/design";
import { ProgramStatusSlot } from "dormouse-lib/components/ProgramStatusSlot";
import { APP_TYPE_SCALE } from "../homepage-demos";
import { DemoWall, useDemoSlot } from "./VsCodeDemoWindow";
import type { SceneName } from "./scenes";

/** A Workspace tab in the title bar, as `WorkspaceStrip` draws one: a shown
 *  tab (main, or the expanded sidebar) in the active header palette with its
 *  end button, the rest in the inactive one under its fade. */
export interface StandaloneTab {
  name: string;
  shown?: boolean;
  /** A member is working: the spinner after its name. */
  working?: boolean;
  /** A member is blocked: the octagon after its name. */
  blocked?: boolean;
}

/** A pinned Workspace in the left column, expanded. */
export interface StandaloneSidebar {
  name: string;
  scene: SceneName;
  /** The column's width, as the Window stores it. */
  width: number;
}

/** Where the strip starts: past the macOS window controls, which the app
 *  leaves to the OS (`titleBarStyle: "Overlay"`), and the strip's own inset. */
const STRIP_LEFT = 78 + 7;

const END_SLOT_CLASS = "flex h-full shrink-0 items-center pl-0.5 pr-2";

function TrafficLights() {
  return (
    <div className="absolute top-1/2 left-3 flex -translate-y-1/2 gap-2">
      {["#ff5f57", "#febc2e", "#28c840"].map((color) => (
        <span key={color} className="size-3 rounded-full" style={{ background: color }} />
      ))}
    </div>
  );
}

function Tab({ name, shown = false, working = false, blocked = false, end }: StandaloneTab & { end?: ReactNode }) {
  return (
    <div
      data-demo-tab={name}
      className={`${DOOR_TAB_CLASS} w-max shrink-0 ${HEADER_PALETTE[shown ? "active" : "inactive"]}`}
      style={shown ? undefined : TAB_INACTIVE_FADE_STYLE}
    >
      <span className={`flex h-full items-center pl-2.5 ${end || blocked ? "pr-1" : "pr-2.5"}`}>
        <span className="truncate">{name}</span>
        {working ? <ProgramStatusSlot phase="working" className="ml-1" /> : null}
      </span>
      {/* As `WorkspaceStrip` seats it: past the name, in its own 20px slot. */}
      {blocked ? (
        <span className={`flex size-5 shrink-0 items-center justify-center ${end ? "mr-1" : "mr-2.5"}`}>
          <ProgramStatusSlot phase="blocked" />
        </span>
      ) : null}
      {end ? <span className={END_SLOT_CLASS}>{end}</span> : null}
    </div>
  );
}

/** The title bar: the window controls, the Workspace strip (the sidebar's tab
 *  first, its slot reaching to main's panes), and the join band under it that
 *  seats the shown tabs against the Walls, broken at main's edge
 *  (`standalone/src/AppBar.tsx`, `workspace-strip-align.ts`). */
function AppBar({ tabs, sidebar }: { tabs: readonly StandaloneTab[]; sidebar?: StandaloneSidebar }) {
  return (
    <div
      className="relative flex shrink-0 items-center bg-app-bg pl-[78px] text-xs text-app-fg"
      style={{ height: APP_BAR_HEIGHT_PX, marginBottom: PANE_GUTTER_PX }}
    >
      <TrafficLights />
      <div className="flex min-w-0 items-end self-stretch pl-1.75">
        {sidebar ? (
          <div className="flex shrink-0 items-end self-stretch pr-1.5" style={{ minWidth: sidebar.width - STRIP_LEFT }}>
            <Tab name={sidebar.name} shown end={<SidebarSimpleIcon size={11} weight="fill" />} />
          </div>
        ) : null}
        <div className="flex min-w-0 items-end gap-1.5">
          {tabs.map((tab) => (
            <Tab key={tab.name} {...tab} end={tab.shown ? <XIcon size={11} weight="bold" /> : undefined} />
          ))}
          <span className={chromeButton({ kind: "icon", class: "mb-0.5 shrink-0 text-muted" })}>
            <PlusIcon size={12} weight="bold" />
          </span>
        </div>
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-full z-10"
        style={{ height: PANE_GUTTER_PX, ...tabWallJoinBackground(sidebar ? sidebar.width - PANE_GUTTER_PX : null) }}
      />
    </div>
  );
}

/**
 * A homepage picture of the standalone app: its title bar drawn in HTML, the
 * Workspace strip in the product's own classes, around the real Wall showing
 * `scene` (or `wall`, a Wall of the caller's own), and the sidebar's Wall
 * beside it as `WorkspaceWindow` places one. It sizes and mounts as the VS
 * Code window does (`useDemoSlot`).
 */
export function StandaloneDemoWindow({
  scene,
  wall,
  tabs,
  sidebar,
  playable = false,
  aspect,
  minWidth,
  minHeight,
  className = "",
}: {
  scene?: SceneName;
  /** Drawn in place of `scene`'s Wall, once the window is near: a lazy one
   *  loads then. */
  wall?: ComponentType;
  tabs: readonly StandaloneTab[];
  sidebar?: StandaloneSidebar;
  playable?: boolean;
  /** Height over width. */
  aspect: number;
  minWidth?: number;
  minHeight?: number;
  className?: string;
}) {
  const { slotRef, near, height, scale, windowStyle } = useDemoSlot(aspect, minWidth, minHeight);
  const Own = wall;
  const main = Own ? (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {near ? <Suspense fallback={null}><Own /></Suspense> : null}
    </div>
  ) : scene ? (
    <DemoWall scene={scene} near={near} background="var(--color-app-bg)" baseboard={sidebar ? "main" : "whole"} />
  ) : null;
  return (
    <div ref={slotRef} className={`min-w-0 ${className}`} style={{ height: height * scale }}>
      <div
        data-demo-window
        {...(playable ? {} : { "aria-hidden": true, inert: true })}
        className="flex flex-col overflow-hidden rounded-[10px] bg-app-bg shadow-[0_0_0_1px_rgba(0,0,0,0.5),0_18px_50px_rgba(0,0,0,0.45)] select-none"
        style={{ ...windowStyle, ...APP_TYPE_SCALE }}
      >
        <AppBar tabs={tabs} sidebar={sidebar} />
        {sidebar ? (
          // Main's box starts a gutter inside the sidebar's, whose own gutter it overlaps.
          <div className="grid min-h-0 flex-1 grid-rows-1" style={{ gridTemplateColumns: `${sidebar.width - PANE_GUTTER_PX}px minmax(0, 1fr)` }}>
            <div className="flex min-h-0 [grid-area:1/1/2/-1]" style={{ width: sidebar.width, zIndex: 5 }}>
              <DemoWall scene={sidebar.scene} near={near} background="var(--color-app-bg)" baseboard="sidebar" />
            </div>
            <div className="flex min-h-0 min-w-0 [grid-area:1/2]">{main}</div>
          </div>
        ) : main}
      </div>
    </div>
  );
}

/** The standalone demo's Workspaces: the one shown, and one agent at work
 *  on a TODO.md item beside it and another blocked on one. */
const STANDALONE_TABS: StandaloneTab[] = [
  { name: "acorn", shown: true },
  { name: "dst-streaks", working: true },
  { name: "empty-state", blocked: true },
];
/** Pinned beside them: the project's TODO.md, in the product's Markdown editor. */
const STANDALONE_SIDEBAR: StandaloneSidebar = { name: "notes", scene: "notes", width: 310 };
/** The Workspace on each of TODO.md's items, by its place in "This week" (`TODO_TEXT`). */
const TODO_WORKSPACES: Record<number, string> = { 2: "dst-streaks", 3: "empty-state" };

/**
 * A chit after each TODO.md item a Workspace is on: its tab in small, the same
 * name, colours, and status glyph, spinning as the tab's does. The editor has
 * no such feature; this is a mockup drawn into its frame, outside its
 * document, so nothing is saved, and checking the item clears its chit. The
 * glyphs are the tabs' own icons, cut from the title bar.
 */
function todoChitCss(root: HTMLElement): string {
  return Object.entries(TODO_WORKSPACES).map(([item, name]) => {
    const tab = root.querySelector<HTMLElement>(`[data-demo-tab="${name}"]`)!;
    const { color, backgroundColor, fontFamily } = getComputedStyle(tab);
    const glyph = tab.querySelector("svg[role=img]")!.cloneNode(true) as SVGSVGElement;
    glyph.removeAttribute("class");
    glyph.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    glyph.setAttribute("fill", color);
    // The tab's spinner turns by CSS, which an image's SVG never sees: a
    // second, the same as Tailwind's `animate-spin`.
    if (glyph.getAttribute("aria-label") === "working") {
      glyph.innerHTML = `<g>${glyph.innerHTML}<animateTransform attributeName="transform" type="rotate" from="0 128 128" to="360 128 128" dur="1s" repeatCount="indefinite"/></g>`;
    }
    return `ul:first-of-type > li[aria-checked="false"][value="${item}"] > span:last-child::after {
  content: "${name}"; margin-left: 0.5em; padding: 1px 21px 1px 6px; border-radius: 4px; white-space: nowrap;
  font: 500 11px ${fontFamily}; color: ${color};
  background: ${backgroundColor} url("data:image/svg+xml,${encodeURIComponent(glyph.outerHTML)}") no-repeat right 5px center / 12px;
}`;
  }).join("\n");
}

/** The acorn project in the standalone app, as the homepage and /tools show it. */
export function AcornStandaloneWindow() {
  const root = useRef<HTMLDivElement>(null);
  // Marks each same-origin frame as it loads: a frame's load never bubbles,
  // but its capture passes every ancestor.
  useEffect(() => {
    const el = root.current!;
    const mark = (event: Event) => {
      const doc = event.target instanceof HTMLIFrameElement ? event.target.contentDocument : null;
      if (!doc?.head || doc.getElementById("todo-chits")) return;
      const style = doc.createElement("style");
      style.id = "todo-chits";
      style.textContent = todoChitCss(el);
      doc.head.append(style);
    };
    el.addEventListener("load", mark, true);
    return () => el.removeEventListener("load", mark, true);
  }, []);
  return (
    <div ref={root}>
      <StandaloneDemoWindow scene="standalone" tabs={STANDALONE_TABS} sidebar={STANDALONE_SIDEBAR} playable aspect={0.66} />
    </div>
  );
}
