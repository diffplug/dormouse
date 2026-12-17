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

function Tab({ name, shown = false, working = false, end }: StandaloneTab & { end?: ReactNode }) {
  return (
    <div
      className={`${DOOR_TAB_CLASS} w-max shrink-0 ${HEADER_PALETTE[shown ? "active" : "inactive"]}`}
      style={shown ? undefined : TAB_INACTIVE_FADE_STYLE}
    >
      <span className={`flex h-full items-center pl-2.5 ${end ? "pr-1" : "pr-2.5"}`}>
        <span className="truncate">{name}</span>
        {working ? <ProgramStatusSlot phase="working" className="ml-1" /> : null}
      </span>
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

/** The standalone demo's Workspaces: the one shown, and two beside it, one
 *  still working. */
const STANDALONE_TABS: StandaloneTab[] = [{ name: "acorn", shown: true }, { name: "api", working: true }, { name: "docs" }];
/** Pinned beside them: the project's TODO.md, in the product's Markdown editor. */
const STANDALONE_SIDEBAR: StandaloneSidebar = { name: "notes", scene: "notes", width: 310 };

/**
 * Agents at work on TODO.md's open items, which the editor has no notion of:
 * a mockup drawn into its frame, outside the document, so nothing is saved
 * and checking an item clears its mark. Keyed to `TODO_TEXT`'s order: this
 * week's second and fourth items are at work, its third is blocked. The
 * item's `::before` is its box and `::after` its checkmark.
 */
const AGENT_MARKS_CSS = `
ul:first-of-type > li[aria-checked="false"]:is([value="2"], [value="3"], [value="4"]) > span:last-child::after {
  margin-left: 0.6em; font-size: 0.85em; font-style: italic; opacity: 0.6;
}
ul:first-of-type > li[aria-checked="false"]:is([value="2"], [value="4"])::before {
  box-sizing: border-box; border: 2px solid color-mix(in srgb, currentColor 25%, transparent);
  border-top-color: currentColor; border-radius: 50%; background: none;
  animation: agent-at-work 0.9s linear infinite;
}
ul:first-of-type > li[aria-checked="false"]:is([value="2"], [value="4"]) > span:last-child::after { content: "agent at work"; }
ul:first-of-type > li[aria-checked="false"][value="3"]::before {
  border-color: var(--blocked); background: color-mix(in srgb, var(--blocked) 20%, transparent);
}
ul:first-of-type > li[aria-checked="false"][value="3"]::after {
  content: "!"; position: absolute; left: 0; top: 0; width: 16px; height: 16px;
  line-height: 16px; text-align: center; font-weight: 700; color: var(--blocked);
}
ul:first-of-type > li[aria-checked="false"][value="3"] > span:last-child::after {
  content: "agent is blocked!"; color: var(--blocked); opacity: 1; font-style: normal; font-weight: 600;
}
:root { --blocked: var(--vscode-editorWarning-foreground, #f0883e); }
@keyframes agent-at-work { to { transform: rotate(360deg); } }
`;

/** The acorn project in the standalone app, as the homepage and /tools show it. */
export function AcornStandaloneWindow() {
  const root = useRef<HTMLDivElement>(null);
  // Marks each same-origin frame as it loads: a frame's load never bubbles,
  // but its capture passes every ancestor.
  useEffect(() => {
    const el = root.current!;
    const mark = (event: Event) => {
      const doc = event.target instanceof HTMLIFrameElement ? event.target.contentDocument : null;
      if (!doc?.head || doc.getElementById("agent-marks")) return;
      const style = doc.createElement("style");
      style.id = "agent-marks";
      style.textContent = AGENT_MARKS_CSS;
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
