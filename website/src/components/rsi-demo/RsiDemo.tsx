import { lazy } from "react";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";
import { CHAPTERS, RsiChapterProvider, useRsiChapter } from "./chapters";

export const loadRsiWall = () => import("./RsiWall");
const RsiWall = lazy(loadRsiWall);

/** The chapter list beside the window: where the tour is, and what it means. */
function ChapterRail() {
  const { current } = useRsiChapter();
  const index = CHAPTERS.findIndex((c) => c.id === current);
  return (
    <ol className="flex flex-col gap-1" aria-label="What the demo shows">
      {CHAPTERS.map((chapter, i) => {
        const state = i === index ? "now" : i < index ? "done" : "next";
        return (
          <li
            key={chapter.id}
            data-state={state}
            className="group grid grid-cols-[1.75rem_1fr] items-baseline rounded-md px-2 py-1.5 transition-[background-color,opacity] duration-300 data-[state=next]:opacity-45 data-[state=now]:bg-[color-mix(in_srgb,var(--color-caramel)_16%,transparent)]"
          >
            <span className="font-display text-sm tabular-nums text-[var(--color-caramel)]">{String(i + 1).padStart(2, "0")}</span>
            <span>
              <span className="block font-display text-base leading-snug text-[var(--color-text)]">{chapter.title}</span>
              <span className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-300 group-data-[state=now]:grid-rows-[1fr] group-data-[state=now]:opacity-75">
                <span className="overflow-hidden text-sm leading-relaxed">{chapter.line}</span>
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The caption under the window on a narrow screen, where the rail is hidden. */
function ChapterCaption() {
  const { current } = useRsiChapter();
  const chapter = CHAPTERS.find((c) => c.id === current);
  return (
    <p aria-live="polite" className="mt-4 min-h-[3.5rem] text-center font-display text-lg leading-snug lg:hidden">
      {chapter ? chapter.line : " "}
    </p>
  );
}

/**
 * The /rsi page's demo: a picture of the standalone app around the real
 * Wall (`./RsiWall.tsx`), and the beats its tour plays.
 */
export function RsiDemo({ className = "" }: { className?: string }) {
  return (
    <RsiChapterProvider>
      <div className={`grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:items-start ${className}`}>
        <div className="hidden lg:sticky lg:top-24 lg:block">
          <ChapterRail />
        </div>
        <div>
          <StandaloneDemoWindow tabs={[{ name: "acorn", shown: true }, { name: "api" }]} aspect={0.62} minWidth={980} wall={RsiWall} />
          <ChapterCaption />
        </div>
      </div>
    </RsiChapterProvider>
  );
}
