import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { CARD_CLASS, CARD_MUTED_TEXT_CLASS, LINK_CLASS, MUTED_TEXT_CLASS } from "dormouse-lib/site/docs-tokens";

/** `website/src/data/canary-recall.json`, as website/scripts/generate-canary-recall.js writes it. */
export type CanaryRecallSnapshot = {
  asOf: string;
  windowDays: number;
  runsUrl: string;
  seeded: number;
  caught: number;
  runs: { at: string; url: string; seeded: number; caught: number; unfinished: number; codex?: CodexCounts }[];
  unrecorded: { at: string; url: string }[];
};

/**
 * The second-opinion audit's counts over one canary run's seeds
 * (docs/specs/security-audit.md -> "Second-opinion audit"); `either` null when not computed.
 */
export type CodexCounts = { url: string; caught: number; either: number | null; unfinished: number };

/** One run inside a week. `seeded` and `caught` are null for a run that left no record. */
export type RecallRun = {
  url: string;
  at: string;
  seeded: number | null;
  caught: number | null;
  unfinished: number;
  codex?: CodexCounts;
};

/**
 * One week of the window: Monday 00:00 UTC through Sunday, so the weekly
 * Sunday 06:21 UTC canary closes its week. `percent` is null when no run that
 * week has counts, which the graph draws as a gap.
 */
export type RecallWeek = {
  /** `YYYY-MM-DD` of the week's Monday, in UTC. */
  start: string;
  runs: RecallRun[];
  seeded: number;
  caught: number;
  percent: number | null;
  /** Runs that week with a domain that left no finished report. */
  unfinished: number;
  /** Runs that week that left no record, and so add nothing to its counts. */
  unrecorded: number;
  /**
   * The second-opinion audit, over that week's runs it was paired with; null when
   * none was. `either` is over every counted run, a run Codex did not see
   * adding Claude's catches alone, so it never falls below `percent`; null
   * when a paired run did not compute it, which plots no point that week.
   */
  codex: {
    runs: number;
    seeded: number;
    caught: number;
    percent: number;
    either: number | null;
    eitherPercent: number | null;
  } | null;
};

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The UTC Monday 00:00 that starts the week holding `time` (ms). */
function mondayOf(time: number): number {
  const day = Math.floor(time / DAY) * DAY;
  return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
}
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
/** "Oct 13", from a `YYYY-MM-DD` or ISO string, without the reader's time zone. */
export const dayOf = (at: string) => `${MONTHS[Number(at.slice(5, 7)) - 1]} ${Number(at.slice(8, 10))}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The weeks from the first one holding a run in the window through the as-of
 * week, oldest first, each run bucketed by its UTC time. Weeks before the
 * first run predate the canary rather than miss it, so they are left off; a
 * week with no run after it stays in the list, so the x axis keeps time to
 * scale and the line breaks there rather than dropping to zero.
 */
export function recallWeeks(snapshot: CanaryRecallSnapshot): RecallWeek[] {
  const runs: RecallRun[] = [
    ...snapshot.runs.map(({ url, at, seeded, caught, unfinished, codex }) => ({ url, at, seeded, caught, unfinished, codex })),
    ...snapshot.unrecorded.map(({ url, at }) => ({ url, at, seeded: null, caught: null, unfinished: 0 })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.url.localeCompare(b.url));
  const asOf = Date.parse(`${snapshot.asOf}T00:00:00Z`);
  const mondays = runs.map((run) => mondayOf(Date.parse(run.at)));
  const first = mondays.length > 0 ? Math.min(...mondays) : mondayOf(asOf - snapshot.windowDays * DAY);
  const last = Math.max(mondayOf(asOf), ...mondays);
  const weeks: RecallWeek[] = [];
  for (let monday = first; monday <= last; monday += WEEK) {
    const mine = runs.filter((_, i) => mondays[i] === monday);
    const counted = mine.filter((run) => run.seeded !== null);
    const seeded = counted.reduce((n, run) => n + run.seeded!, 0);
    const caught = counted.reduce((n, run) => n + run.caught!, 0);
    const paired = counted.filter((run) => run.codex);
    const codexSeeded = paired.reduce((n, run) => n + run.seeded!, 0);
    const codexCaught = paired.reduce((n, run) => n + run.codex!.caught, 0);
    const either = paired.some((run) => run.codex!.either === null)
      ? null
      : counted.reduce((n, run) => n + (run.codex ? run.codex.either! : run.caught!), 0);
    weeks.push({
      start: isoDay(monday),
      runs: mine,
      seeded,
      caught,
      percent: seeded > 0 ? Math.round((caught / seeded) * 100) : null,
      unfinished: mine.filter((run) => run.unfinished > 0).length,
      unrecorded: mine.length - counted.length,
      codex: codexSeeded > 0
        ? {
            runs: paired.length,
            seeded: codexSeeded,
            caught: codexCaught,
            percent: Math.round((codexCaught / codexSeeded) * 100),
            either,
            eitherPercent: either === null ? null : Math.round((either / seeded) * 100),
          }
        : null,
    });
  }
  return weeks;
}

/** The label beside a week's point, in words: "15 of 16", never "15/16". */
export function weekLabel(week: RecallWeek): string | null {
  if (week.percent !== null) return `${week.caught} of ${week.seeded}${week.unfinished > 0 ? "*" : ""}`;
  return week.unrecorded > 0 ? "no record" : null;
}

/** A week's counts, one fact each: the hover popup's lines after its "Week of" title. */
export function weekFacts(week: RecallWeek): string[] {
  const counted = week.runs.length - week.unrecorded;
  const facts = [
    week.percent === null
      ? "no counts"
      : `Claude caught ${week.caught} of ${week.seeded} over ${plural(counted, "run")} (${week.percent}%)`,
  ];
  if (week.codex) {
    facts.push(`Codex caught ${week.codex.caught} of ${week.codex.seeded} over ${plural(week.codex.runs, "run")} (${week.codex.percent}%)`);
    // Not computed says nothing, so it is left out rather than shown as such.
    if (week.codex.either !== null) facts.push(`Caught by either: ${week.codex.either} of ${week.seeded} (${week.codex.eitherPercent}%)`);
  }
  if (week.unfinished > 0) facts.push(`${plural(week.unfinished, "run")} with a domain that left no finished report`);
  if (week.unrecorded > 0) facts.push(`${plural(week.unrecorded, "run")} left no record`);
  return facts;
}

/** What a screen reader says about a week. */
export function weekDescription(week: RecallWeek): string {
  return `Week of ${dayOf(week.start)}: ${weekFacts(week).join("; ")}`;
}

/**
 * Whether each week's label sits above its point: on the side away from the
 * line (above a peak, below a dip), flipped when the labelled week before it
 * sits on the same side at nearly the same height, so labels never meet. A
 * week with nothing plotted sits on the axis, its label above.
 */
export function labelsAbove(weeks: RecallWeek[]): boolean[] {
  const sides: boolean[] = [];
  let previous: { above: boolean; height: number; index: number } | null = null;
  weeks.forEach((week, i) => {
    if (week.percent === null) {
      sides.push(true);
      if (week.unrecorded > 0) previous = { above: true, height: 0, index: i };
      return;
    }
    const near = [weeks[i - 1], weeks[i + 1]].flatMap((w) => (w && w.percent !== null ? [w.percent] : []));
    let above = near.length === 0 || week.percent >= near.reduce((a, b) => a + b, 0) / near.length;
    if (previous && previous.index === i - 1 && previous.above === above && Math.abs(previous.height - week.percent) < 20) {
      above = !above;
    }
    sides.push(above);
    previous = { above, height: week.percent, index: i };
  });
  return sides;
}

/**
 * The x axis: the first week, then each week with a point, the month named
 * only where it changes ("Oct 12", "19", "Nov 2"). A 30-day window spans at
 * most six weeks, and six such labels fit one row at a phone's width.
 */
export function weekTicks(weeks: RecallWeek[]): { start: string; index: number; label: string }[] {
  const ticks = weeks.flatMap((week, index) => (index === 0 || weekLabel(week) !== null ? [{ start: week.start, index }] : []));
  return ticks.map((tick, i) => ({
    ...tick,
    label: i > 0 && ticks[i - 1].start.slice(5, 7) === tick.start.slice(5, 7) ? dayOf(tick.start).split(" ")[1] : dayOf(tick.start),
  }));
}

const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;
const GRID = [100, 50, 0];

/**
 * The two lines, told apart by marker shape as well as color, since the color
 * comes from the reader's theme: Claude in the accent with round points, Codex
 * in the text color with square ones. Caught by either is in the hover popup
 * only: drawn, it mostly hid under Claude's line.
 */
const SERIES = {
  claude: { label: "Claude, the release gate", stroke: "var(--docs-accent)" },
  codex: { label: "Codex, second opinion", stroke: "color-mix(in srgb, var(--color-text) 65%, transparent)" },
} as const;
type Series = keyof typeof SERIES;

/** One polyline per unbroken run of weeks with a value: a week without one breaks the line. */
function segmentsOf(values: (number | null)[], x: (i: number) => number): string[][] {
  const segments: string[][] = [];
  values.forEach((value, i) => {
    if (value === null) return;
    const point = `${x(i)},${100 - value}`;
    if (i > 0 && values[i - 1] !== null) segments[segments.length - 1].push(point);
    else segments.push([point]);
  });
  return segments;
}

function SeriesSwatch({ series }: { series: Series }) {
  const { stroke } = SERIES[series];
  return (
    <svg aria-hidden="true" className="h-2 w-6 overflow-visible" viewBox="0 0 24 8">
      <line x1="0" y1="4" x2="24" y2="4" style={{ stroke }} strokeWidth={2} />
      <SeriesMarker series={series} cx={12} cy={4} r={3} />
    </svg>
  );
}

/** A point's shape around (cx, cy), `r` its half-width. */
function SeriesMarker({ series, cx, cy, r }: { series: Series; cx: number; cy: number; r: number }) {
  const fill = SERIES[series].stroke;
  if (series === "claude") return <circle cx={cx} cy={cy} r={r} style={{ fill }} />;
  // The square a little smaller, so the two read as the same weight.
  return <rect x={cx - r * 0.9} y={cy - r * 0.9} width={r * 1.8} height={r * 1.8} style={{ fill }} />;
}

/** The legend, shown once any week has a second-opinion point: identity is never color alone. */
function RecallLegend() {
  return (
    <ul aria-label="Lines" className={`mt-4 flex flex-wrap gap-x-5 gap-y-1 ${CARD_MUTED_TEXT_CLASS}`}>
      {(Object.keys(SERIES) as Series[]).map((series) => (
        <li key={series} className="flex items-center gap-1.5">
          <SeriesSwatch series={series} />
          {SERIES[series].label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Percent caught per UTC week, 0–100% up the y axis, oldest to newest left to
 * right. The pointer's x alone picks a week, whose counts show in one popup.
 * Focused, the plot shows the latest week with a point, ←/→ step between
 * such weeks, and blur or Esc hides the popup.
 */
function RecallGraph({ weeks }: { weeks: RecallWeek[] }) {
  const n = weeks.length;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const [hovered, setHovered] = useState<number | null>(null);
  const shown = hovered !== null && weekLabel(weeks[hovered]) !== null ? hovered : null;
  const lines: [Series, string[][]][] = [
    ["codex", segmentsOf(weeks.map((w) => w.codex?.percent ?? null), x)],
    ["claude", segmentsOf(weeks.map((w) => w.percent), x)],
  ];
  const above = labelsAbove(weeks);
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setHovered(Math.min(n - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * n))));
  };
  // The weeks a key can land on: those with a point, so the popup has something to show.
  const pointed = weeks.flatMap((week, i) => (weekLabel(week) !== null ? [i] : []));
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      setHovered(null);
      return;
    }
    const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (delta === 0 || pointed.length === 0) return;
    event.preventDefault();
    const at = shown === null ? -1 : pointed.indexOf(shown);
    const next = at === -1 ? pointed.length - 1 : Math.min(pointed.length - 1, Math.max(0, at + delta));
    setHovered(pointed[next]);
  };
  return (
    <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-sm">
      <div aria-hidden="true" className={`relative my-6 h-40 w-10 font-mono ${CARD_MUTED_TEXT_CLASS}`}>
        {GRID.map((pct) => (
          <span key={pct} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - pct}%` }}>
            {pct}%
          </span>
        ))}
      </div>
      <div className="relative my-6 h-40">
        {GRID.map((pct) => (
          <div
            key={pct}
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-[var(--color-text)]/15"
            style={{ top: `${100 - pct}%` }}
          />
        ))}
        <svg
          aria-hidden="true"
          className="absolute inset-0 h-full w-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {lines.flatMap(([series, segments]) =>
            segments.map((segment) => (
              <polyline
                key={`${series}-${segment[0]}`}
                points={segment.join(" ")}
                fill="none"
                style={{ stroke: SERIES[series].stroke }}
                strokeWidth={2}
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )),
          )}
        </svg>
        {/* The second-opinion audit's points; the week's own point below describes both. */}
        {weeks.flatMap((week, i) =>
          week.codex
            ? [
                <svg
                  key={`codex-${week.start}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 overflow-visible"
                  style={{ left: `${x(i)}%`, top: `${100 - week.codex.percent}%` }}
                  viewBox="0 0 10 10"
                >
                  <SeriesMarker series="codex" cx={5} cy={5} r={5} />
                </svg>,
              ]
            : [],
        )}
        <ol aria-label="Percent caught per week, oldest first" className="pointer-events-none absolute inset-0">
          {weeks.map((week, i) => {
            const label = weekLabel(week);
            if (label === null) return null;
            const marker = week.percent === null
              ? "border-2 border-dashed border-[var(--color-text)]/50"
              : week.unfinished > 0
                ? "border-2 border-[var(--docs-accent)] bg-[var(--color-bg)]"
                : "bg-[var(--docs-accent)]";
            return (
              <li
                key={week.start}
                className="absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                style={{ left: `${x(i)}%`, top: `${week.percent === null ? 100 : 100 - week.percent}%` }}
              >
                <span aria-hidden="true" className={`block size-2.5 rounded-full ${marker}`} />
                <span className="sr-only">{weekDescription(week)}</span>
                {/* The card's own surface, page then tint, so a grid line passes behind the words. */}
                <span
                  aria-hidden="true"
                  className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-[var(--color-bg)] ${above[i] ? "bottom-full" : "top-full"}`}
                >
                  <span className={`block rounded bg-[var(--color-text)]/[0.04] px-1 font-mono ${CARD_MUTED_TEXT_CLASS}`}>
                    {label}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        {shown !== null ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 border-l border-dashed border-[var(--color-text)]/40"
              style={{ left: `${x(shown)}%` }}
            />
            <div
              aria-hidden="true"
              data-testid="week-popup"
              className={`pointer-events-none absolute top-0 z-20 w-max rounded-lg border border-[var(--color-text)]/15 bg-[var(--color-bg)] p-2 font-mono ${MUTED_TEXT_CLASS}`}
              // Beside the guide, on the side with room.
              style={x(shown) > 50 ? { right: `calc(${100 - x(shown)}% + 0.5rem)` } : { left: `calc(${x(shown)}% + 0.5rem)` }}
            >
              <p className="text-[var(--color-text)]">Week of {dayOf(weeks[shown].start)}</p>
              {weekFacts(weeks[shown]).map((fact) => (
                <p key={fact}>{fact}</p>
              ))}
            </div>
          </>
        ) : null}
        {/*
          The whole plot answers the pointer, by x alone. A touch keeps its week until the next one or until focus leaves the plot.
          Focusable for a sighted keyboard user; a screen reader reads the weeks from the list above.
        */}
        <div
          tabIndex={0}
          role="group"
          aria-label="Weekly counts: left and right arrow keys move between weeks"
          className="absolute inset-0 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--docs-accent)]"
          onFocus={() => setHovered((week) => week ?? (pointed.length > 0 ? pointed[pointed.length - 1] : null))}
          onBlur={() => setHovered(null)}
          onKeyDown={step}
          onPointerMove={(event) => pick(event)}
          onPointerDown={(event) => pick(event)}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") setHovered(null);
          }}
        />
      </div>
      <div />
      <div aria-hidden="true" className={`relative h-5 font-mono ${CARD_MUTED_TEXT_CLASS}`}>
        {weekTicks(weeks).map(({ start, index, label }) => (
          <span
            key={start}
            className="absolute top-0 -translate-x-1/2 whitespace-nowrap"
            style={{ left: `${x(index)}%` }}
          >
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The audit's measured recall, which `/security` shows above the security
 * spec (docs/specs/security-audit.md -> "Canary recall").
 * The as-of date stays beside the figure, so a stale snapshot reads as one.
 */
export default function CanaryRecall({ snapshot }: { snapshot: CanaryRecallSnapshot }) {
  const { asOf, windowDays, runsUrl, seeded, caught } = snapshot;
  const weeks = recallWeeks(snapshot);
  const any = snapshot.runs.length + snapshot.unrecorded.length > 0;
  const unfinished = snapshot.runs.some((run) => run.unfinished > 0 || (run.codex?.unfinished ?? 0) > 0);
  const secondOpinion = weeks.some((week) => week.codex !== null);
  const either = weeks.some((week) => week.codex?.either != null);
  return (
    <aside aria-label="Canary recall" className={`mb-6 ${CARD_CLASS} text-[var(--color-text)]`}>
      {seeded > 0 ? (
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-display text-4xl">{Math.round((caught / seeded) * 100)}%</span>
          <span>
            recall: the audit caught {caught} of {seeded} seeded vulnerabilities
          </span>
        </p>
      ) : (
        <p className="font-display text-xl">No canary has run in the last {windowDays} days.</p>
      )}
      <p className={`mt-2 leading-relaxed ${CARD_MUTED_TEXT_CLASS}`}>
        A canary seeds known vulnerabilities into a throwaway copy of the repository and counts
        how many the audit reports. Summed over the canary runs of the {windowDays} days before{" "}
        {asOf}.{any ? " Each point is one week, Monday to Sunday UTC; point at a week, or focus the graph and press ← or →, for its counts." : ""}
        {secondOpinion
          ? ` The second-opinion audit also runs Codex on some canaries' seeds; its line covers only those runs${either ? ", and a week's counts add the seeds either audit caught" : ""}.`
          : ""}
      </p>
      {secondOpinion ? <RecallLegend /> : null}
      {any ? <RecallGraph weeks={weeks} /> : null}
      {unfinished ? (
        <p className={`mt-4 leading-relaxed ${CARD_MUTED_TEXT_CLASS}`}>
          * A domain left no finished report, and its seeds count as missed; a hollow point marks a week where a Claude run had one.
        </p>
      ) : null}
      {snapshot.unrecorded.length > 0 ? (
        <p className={`mt-4 leading-relaxed ${CARD_MUTED_TEXT_CLASS}`}>
          A run that scored nothing left no record and adds nothing to its week; a week with only such runs is a
          dashed point on the axis.
        </p>
      ) : null}
      <p className="mt-3">
        <a href={runsUrl} className={LINK_CLASS} {...EXTERNAL}>
          Every audit and canary run →
        </a>
      </p>
    </aside>
  );
}
