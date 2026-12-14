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
  /** Unfinished Claude reports across all runs that week. */
  unfinished: number;
  /** Runs that week that left no record, and so add nothing to its counts. */
  unrecorded: number;
  /**
   * The second-opinion audit, over that week's runs it was paired with; null when
   * none was. `either` is over every counted run, a run Codex did not see
   * adding Claude's catches alone, so it never falls below `percent`; null
   * when a paired run did not compute it, which leaves it out of the details.
   */
  codex: {
    runs: number;
    unfinished: number;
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
 * Keep gaps for whole weeks without runs. The current UTC week only joins
 * the plot once a canary runs, so it doesn't reserve space for a future run.
 */
export function recallWeeks(snapshot: CanaryRecallSnapshot): RecallWeek[] {
  const runs: RecallRun[] = [
    ...snapshot.runs.map(({ url, at, seeded, caught, unfinished, codex }) => ({ url, at, seeded, caught, unfinished, codex })),
    ...snapshot.unrecorded.map(({ url, at }) => ({ url, at, seeded: null, caught: null, unfinished: 0 })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.url.localeCompare(b.url));
  const asOf = Date.parse(`${snapshot.asOf}T00:00:00Z`);
  const mondays = runs.map((run) => mondayOf(Date.parse(run.at)));
  if (!mondays.length) return [];
  const first = Math.min(...mondays);
  const last = Math.max(mondayOf(asOf) - WEEK, ...mondays);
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
      unfinished: counted.reduce((n, run) => n + run.unfinished, 0),
      unrecorded: mine.length - counted.length,
      codex: codexSeeded > 0
        ? {
            runs: paired.length,
            unfinished: paired.reduce((n, run) => n + run.codex!.unfinished, 0),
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

/** Use the canary dates, even when its second opinion was published later. */
export function weekDates(week: RecallWeek): string {
  const first = week.runs[0]?.at ?? week.start;
  const last = week.runs[week.runs.length - 1]?.at ?? isoDay(Date.parse(week.start) + 6 * DAY);
  if (first.slice(0, 10) === last.slice(0, 10)) return dayOf(first);
  const end = first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8, 10)) : dayOf(last);
  return `${dayOf(first)}–${end}`;
}

const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;
const GRID = [100, 50, 0];
const SERIES = {
  claude: { label: "Claude", stroke: "var(--docs-accent)" },
  codex: { label: "Codex", stroke: "var(--docs-card-text-muted)" },
} as const;
type Series = keyof typeof SERIES;
const score = (week: RecallWeek, series: Series) => series === "claude" ? week : week.codex;

export function weekLabel(week: RecallWeek, series: Series): string {
  if (week.runs.length === 0) return "No run";
  const result = score(week, series);
  if (!result) return "No report";
  if (result.percent === null) return "No score";
  return `${result.caught} of ${result.seeded}${result.unfinished ? "*" : ""}`;
}

/** The popup and the screen reader share the same details. */
export function weekFacts(week: RecallWeek, showCodex: boolean): string[] {
  if (!week.runs.length) return ["No canary ran"];
  const facts: string[] = [];
  if (week.percent !== null) {
    const runs = week.runs.length - week.unrecorded;
    facts.push(`Claude caught ${week.caught} of ${week.seeded} over ${plural(runs, "run")} (${week.percent}%)`);
  }
  if (week.codex) {
    const { caught, seeded, runs, percent, either, eitherPercent } = week.codex;
    facts.push(`Codex caught ${caught} of ${seeded} over ${plural(runs, "run")} (${percent}%)`);
    if (either !== null) facts.push(`Either audit caught ${either} of ${week.seeded} (${eitherPercent}%)`);
  } else if (showCodex && week.percent !== null) {
    facts.push("No Codex report");
  }
  for (const run of week.runs) {
    const when = week.runs.length > 1 ? ` on ${dayOf(run.at)}` : "";
    if (run.seeded === null) facts.push(`No record${when}`);
    else if (!run.seeded) facts.push(`No seeds${when}`);
    if (run.unfinished) facts.push(`Claude had ${plural(run.unfinished, "unfinished report")}${when}`);
    if (run.codex?.unfinished) facts.push(`Codex had ${plural(run.codex.unfinished, "unfinished report")}${when}`);
  }
  return facts;
}

export function weekDescription(week: RecallWeek, showCodex: boolean): string {
  return `${weekDates(week)}. ${weekFacts(week, showCodex).join(". ")}.`;
}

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

/** The row keys and the plotted points use the same shape, even without color. */
function Marker({ series, unfinished = false, overlap = false }: { series: Series; unfinished?: boolean; overlap?: boolean }) {
  const color = SERIES[series].stroke;
  return (
    <span
      className={`block shrink-0 border-2 ${series === "claude" ? "size-2.5 rounded-full" : overlap ? "size-4" : "size-2.5"}`}
      style={{ borderColor: color, background: unfinished ? "var(--docs-card-tint)" : color }}
    />
  );
}

function RecallGraph({ weeks }: { weeks: RecallWeek[] }) {
  const n = weeks.length;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const showCodex = weeks.some((week) => week.codex);
  const series: Series[] = showCodex ? ["claude", "codex"] : ["claude"];
  const [shown, setShown] = useState<number | null>(null);
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const column = Math.floor(((event.clientX - box.left) / box.width) * n);
    setShown(Math.min(n - 1, Math.max(0, column)));
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") setShown(null);
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? -1 : 1;
    setShown(shown === null ? n - 1 : Math.min(n - 1, Math.max(0, shown + delta)));
  };
  return (
    <div className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1 gap-y-2 text-xs sm:gap-x-3 sm:text-sm">
      <div aria-hidden="true" className={`relative my-3 h-32 text-right font-mono sm:h-40 ${CARD_MUTED_TEXT_CLASS}`}>
        {GRID.map((pct) => (
          <span key={pct} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - pct}%` }}>
            {pct}%
          </span>
        ))}
      </div>
      <div className="relative my-3 h-32 sm:h-40">
        {GRID.map((pct) => (
          <div
            key={pct}
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-[var(--color-text)]/15"
            style={{ top: `${100 - pct}%` }}
          />
        ))}
        {/* Draw the square first so a tie shows both the square and the circle. */}
        {[...series].reverse().map((key) => {
          const values = weeks.map((week) => score(week, key)?.percent ?? null);
          return (
            <div key={key} aria-hidden="true" className="pointer-events-none absolute inset-0">
              <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
                {segmentsOf(values, x).map((segment) => (
                  <polyline
                    key={segment[0]}
                    points={segment.join(" ")}
                    fill="none"
                    style={{ stroke: SERIES[key].stroke }}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
              {weeks.map((week, i) => {
                const result = score(week, key);
                if (result?.percent == null) return null;
                return (
                  <span
                    key={week.start}
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                    style={{ left: `${x(i)}%`, top: `${100 - result.percent}%` }}
                  >
                    <Marker series={key} unfinished={result.unfinished > 0} overlap={key === "codex" && result.percent === week.percent} />
                  </span>
                );
              })}
            </div>
          );
        })}
        <ol aria-label="Percent caught per week, oldest first. Dates are UTC." className="sr-only">
          {weeks.map((week) => <li key={week.start}>{weekDescription(week, showCodex)}</li>)}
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
              className={`pointer-events-none absolute bottom-0 z-10 w-max max-w-full rounded-lg border border-[var(--color-text)]/15 bg-[var(--color-bg)] p-2 shadow-sm ${x(shown) > 50 ? "left-0" : "right-0"} ${MUTED_TEXT_CLASS}`}
            >
              <p className="font-medium text-[var(--color-text)]">{weekDates(weeks[shown])}</p>
              {weekFacts(weeks[shown], showCodex).map((fact, i) => (
                <p key={i}>{fact}</p>
              ))}
            </div>
          </>
        ) : null}
        <div
          tabIndex={0}
          role="group"
          aria-label="Weekly counts. Use the left and right arrow keys to move between weeks."
          className="absolute inset-0 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--docs-accent)]"
          onFocus={() => setShown((week) => week ?? n - 1)}
          onBlur={() => setShown(null)}
          onKeyDown={step}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") setShown(null);
          }}
        />
      </div>
      {/* Each column sits directly below its points. Counts stay readable even when the lines meet. */}
      <span aria-hidden="true" className={`text-right ${CARD_MUTED_TEXT_CLASS}`}>
        <span className="hidden sm:inline">Canary · </span>UTC
      </span>
      <div aria-hidden="true" className={`grid auto-cols-fr grid-flow-col items-end text-center text-balance ${CARD_MUTED_TEXT_CLASS}`}>
        {weeks.map((week) => <span key={week.start} className="wrap-anywhere">{weekDates(week)}</span>)}
      </div>
      {series.map((key) => (
        <div key={key} aria-hidden="true" className="contents">
          <span className="flex items-center gap-1 font-medium sm:gap-2">
            <Marker series={key} />
            {SERIES[key].label}
          </span>
          <div className="grid auto-cols-fr grid-flow-col items-center text-center font-mono">
            {weeks.map((week, i) => (
              <span
                key={week.start}
                className={`rounded py-0.5 text-balance wrap-anywhere ${shown === i ? "bg-[var(--color-text)]/10" : ""} ${score(week, key)?.percent == null ? `font-sans ${CARD_MUTED_TEXT_CLASS}` : ""}`}
              >
                {weekLabel(week, key)}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The snapshot date and the dates of the canaries answer different questions. */
export default function CanaryRecall({ snapshot }: { snapshot: CanaryRecallSnapshot }) {
  const { asOf, windowDays, runsUrl, seeded, caught, unrecorded } = snapshot;
  const weeks = recallWeeks(snapshot);
  const unfinished = (["claude", "codex"] as const).flatMap((key) => {
    const counts: string[] = [];
    for (const week of weeks) {
      for (const run of week.runs) {
        const count = key === "claude" ? run.unfinished : run.codex?.unfinished;
        if (count) counts.push(`${counts.length ? count : plural(count, "unfinished report")} on ${dayOf(run.at)}`);
      }
    }
    return counts.length ? [`${SERIES[key].label} had ${counts.join(counts.length === 2 ? " and " : ", ")}.`] : [];
  });
  return (
    <aside aria-label="Canary recall" className={`mb-6 ${CARD_CLASS} text-[var(--color-text)]`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="font-display text-xl">Canary recall</p>
        <p className={`text-sm ${CARD_MUTED_TEXT_CLASS}`}>
          {windowDays} days ending <time dateTime={asOf}>{dayOf(asOf)}, {asOf.slice(0, 4)}</time>
        </p>
      </div>
      {seeded > 0 ? (
        <p className="mt-2 flex items-center gap-3">
          <span className="font-display text-4xl">{Math.round((caught / seeded) * 100)}%</span>
          <span className="text-base leading-snug sm:text-lg">
            Claude caught {caught} of {seeded} seeded vulnerabilities.
          </span>
        </p>
      ) : (
        <p className="mt-2">{weeks.length ? "No canary scores are available." : "No canary ran in this window."}</p>
      )}
      {weeks.length > 0 ? <RecallGraph weeks={weeks} /> : null}
      {unfinished.length > 0 || unrecorded.length > 0 ? (
        <div className={`mt-4 space-y-1 border-t border-[var(--color-text)]/15 pt-3 text-sm ${CARD_MUTED_TEXT_CLASS}`}>
          {unfinished.length > 0 ? (
            <p>* {unfinished.join(" ")} Unreported seeds count as misses.</p>
          ) : null}
          {unrecorded.length > 0 ? <p>{plural(unrecorded.length, "run")} left no record and contributed no counts.</p> : null}
        </div>
      ) : null}
      <p className="mt-3 text-base">
        <a href={runsUrl} className={LINK_CLASS} {...EXTERNAL}>
          Every audit and canary run →
        </a>
      </p>
    </aside>
  );
}
