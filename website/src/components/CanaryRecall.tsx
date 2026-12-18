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
export type CodexCounts = {
  url: string;
  caught: number;
  either: number | null;
  unfinished: number;
  model?: string;
  reportedAt?: string;
  retrospectiveAt?: string;
};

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
   * none was. Either uses the same paired seeds. A missing overlap on any
   * pair leaves the week open unless the aggregate counts determine it exactly.
   */
  codex: {
    runs: number;
    unfinished: number;
    seeded: number;
    caught: number;
    percent: number;
    either: number | null;
    eitherPercent: number | null;
    eitherInferred: boolean;
    eitherUnfinished: number;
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
  if (!runs.length) return [];
  const byWeek = new Map<number, RecallRun[]>();
  for (const run of runs) {
    const monday = mondayOf(Date.parse(run.at));
    const group = byWeek.get(monday);
    if (group) group.push(run);
    else byWeek.set(monday, [run]);
  }
  const first = Math.min(...byWeek.keys());
  const last = Math.max(mondayOf(Date.parse(`${snapshot.asOf}T00:00:00Z`)) - WEEK, ...byWeek.keys());
  const weeks: RecallWeek[] = [];
  for (let monday = first; monday <= last; monday += WEEK) {
    const mine = byWeek.get(monday) ?? [];
    const counted = mine.filter((run) => run.seeded !== null);
    const seeded = counted.reduce((n, run) => n + run.seeded!, 0);
    const caught = counted.reduce((n, run) => n + run.caught!, 0);
    const paired = counted.filter((run) => run.codex);
    const codexSeeded = paired.reduce((n, run) => n + run.seeded!, 0);
    const codexCaught = paired.reduce((n, run) => n + run.codex!.caught, 0);
    let either: number | null = 0;
    let eitherInferred = false;
    for (const run of paired) {
      const codex = run.codex!;
      if (codex.either !== null) {
        either += codex.either;
        continue;
      }
      const lower = Math.max(run.caught!, codex.caught);
      const upper = Math.min(run.seeded!, run.caught! + codex.caught);
      if (lower !== upper) {
        either = null;
        break;
      }
      either += lower;
      eitherInferred = true;
    }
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
            eitherPercent: either === null ? null : Math.round((either / codexSeeded) * 100),
            eitherInferred: either !== null && eitherInferred,
            eitherUnfinished: paired.reduce((n, run) => n + run.unfinished + run.codex!.unfinished, 0),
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
  either: { label: "Caught by either", stroke: "var(--color-text)" },
} as const;
type Series = keyof typeof SERIES;
function score(week: RecallWeek, series: Series) {
  if (series === "claude") return week;
  const pair = week.codex;
  if (series === "codex" || !pair) return pair;
  return { caught: pair.either, percent: pair.eitherPercent, seeded: pair.seeded, unfinished: pair.eitherUnfinished };
}

export function weekLabel(week: RecallWeek, series: Series): string {
  if (week.runs.length === 0) return "No run";
  const result = score(week, series);
  if (!result) return "No report";
  if (result.percent === null) return series === "either" ? "Unknown" : "No score";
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
    if (either !== null) facts.push(`Either audit caught ${either} of ${seeded} (${eitherPercent}%)${week.codex.eitherInferred ? ", exact from the individual counts" : ""}`);
    else facts.push("Overlap between the reports is unknown");
  } else if (showCodex && week.percent !== null) {
    facts.push("No Codex report");
  }
  for (const run of week.runs) {
    const when = week.runs.length > 1 ? ` on ${dayOf(run.at)}` : "";
    if (run.seeded === null) facts.push(`No record${when}`);
    else if (!run.seeded) facts.push(`No seeds${when}`);
    if (run.unfinished) facts.push(`Claude had ${plural(run.unfinished, "unfinished report")}${when}`);
    if (run.codex?.model) {
      const { model, retrospectiveAt, reportedAt } = run.codex;
      const evaluated = retrospectiveAt ? `, retrospective evaluation on ${retrospectiveAt}` : "";
      const reported = reportedAt ? `, report filed ${reportedAt.slice(0, 10)} UTC` : "";
      facts.push(`Codex model for ${dayOf(run.at)}: ${model}${evaluated}${reported}`);
    }
    if (run.codex?.unfinished) facts.push(`Codex had ${plural(run.codex.unfinished, "unfinished report")}${when}`);
  }
  return facts;
}

export function weekDescription(week: RecallWeek, showCodex: boolean): string {
  return `${weekDates(week)}. ${weekFacts(week, showCodex).join(". ")}.`;
}

/** The row keys and the plotted points use the same shape, even without color. */
function Marker({ series, unfinished = false, overlap = false }: { series: Series; unfinished?: boolean; overlap?: boolean }) {
  const color = SERIES[series].stroke;
  if (series === "either") {
    return <span className="block size-3.5 shrink-0 rotate-45 border-2 sm:size-4" style={{ borderColor: color, borderStyle: unfinished ? "dashed" : "solid" }} />;
  }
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
  const series: Series[] = showCodex ? ["claude", "codex", "either"] : ["claude"];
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
        {/* Layer the diamond, square and circle so tied scores keep their markers. */}
        {[...series].reverse().map((key) => {
          // Weeks without a score break the line.
          const segments: string[][] = [];
          let segment: string[] | undefined;
          weeks.forEach((week, i) => {
            const percent = score(week, key)?.percent;
            if (percent == null) {
              segment = undefined;
              return;
            }
            if (!segment) {
              segment = [];
              segments.push(segment);
            }
            segment.push(`${x(i)},${100 - percent}`);
          });
          return (
            <div key={key} aria-hidden="true" className="pointer-events-none absolute inset-0">
              <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
                {segments.map((segment) => (
                  <polyline
                    key={segment[0]}
                    points={segment.join(" ")}
                    fill="none"
                    style={{ stroke: SERIES[key].stroke }}
                    strokeWidth={key === "either" ? 4 : 2}
                    strokeDasharray={key === "either" ? "5 4" : undefined}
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
      {weeks.some((w) => w.codex) ? (
        <p className={`mt-3 text-sm ${CARD_MUTED_TEXT_CLASS}`}>
          Caught by either counts each seed once across paired reports.
          {weeks.some((w) => w.codex?.eitherInferred) && ` Individual scores determine the exact total for ${weeks.filter((w) => w.codex?.eitherInferred).map(weekDates).join(", ")}.`}
          {weeks.some((w) => w.codex && w.codex.either === null) && " Unknown means the reports do not give their overlap."}
        </p>
      ) : null}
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
