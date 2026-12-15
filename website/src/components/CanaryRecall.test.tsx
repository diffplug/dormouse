import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import snapshot from "../data/canary-recall.json";
import CanaryRecall, {
  type CanaryRecallSnapshot,
  recallWeeks,
  weekDescription,
  weekFacts,
  weekLabel,
  weekDates,
} from "./CanaryRecall";

const RUN = (id: number) => `https://github.com/diffplug/dormouse/actions/runs/${id}`;
const BASE: CanaryRecallSnapshot = {
  asOf: "2026-10-17",
  windowDays: 30,
  runsUrl: "https://github.com/diffplug/dormouse/actions/workflows/security-audit.yaml?query=branch%3Amain",
  seeded: 0,
  caught: 0,
  runs: [],
  unrecorded: [],
};
// Newest first, as the generator writes them. Run 2 lands one second before
// Monday 00:00 UTC and run 3 on it; Sep 28's week has only a run with no record.
const SNAPSHOT: CanaryRecallSnapshot = {
  ...BASE,
  seeded: 30,
  caught: 24,
  runs: [
    { at: "2026-10-16T19:57:35Z", url: RUN(5), seeded: 8, caught: 8, unfinished: 0 },
    { at: "2026-10-12T00:00:00Z", url: RUN(3), seeded: 8, caught: 6, unfinished: 1 },
    { at: "2026-10-11T23:59:59Z", url: RUN(2), seeded: 8, caught: 7, unfinished: 0 },
    { at: "2026-09-23T10:00:00Z", url: RUN(1), seeded: 6, caught: 3, unfinished: 0 },
  ],
  unrecorded: [
    { at: "2026-10-14T05:00:00Z", url: RUN(4) },
    { at: "2026-09-30T00:00:00Z", url: RUN(6) },
  ],
};
// The second-opinion audit paired with runs 2 and 3: Oct 5's week is all paired,
// Oct 12's in part. Only its paired run contributes to the union.
const SECOND_OPINION: CanaryRecallSnapshot = {
  ...SNAPSHOT,
  runs: SNAPSHOT.runs.map((run) =>
    run.url === RUN(2)
      ? { ...run, codex: { url: RUN(12), caught: 5, either: 8, unfinished: 0 } }
      : run.url === RUN(3)
        ? { ...run, codex: { url: RUN(13), caught: 4, either: 7, unfinished: 1 } }
        : run,
  ),
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
/** The slot `x` puts week `i` of `n` at, as a percentage across the plot. */
const slot = (i: number, n: number) => ((i + 0.5) / n) * 100;
const TZ = process.env.TZ;
afterEach(() => {
  // Assigning `undefined` to `process.env` stores the string "undefined".
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

describe("recallWeeks", () => {
  it("buckets every run by its UTC week, Monday to Sunday, from the first through the latest run", () => {
    const weeks = recallWeeks(SNAPSHOT);
    expect(weeks.map((w) => w.start)).toEqual(["2026-09-21", "2026-09-28", "2026-10-05", "2026-10-12"]);
    const byWeek = Object.fromEntries(weeks.map((w) => [w.start, w.runs.map((r) => r.url)]));
    expect(byWeek["2026-10-05"]).toEqual([RUN(2)]);
    expect(byWeek["2026-10-12"]).toEqual([RUN(3), RUN(4), RUN(5)]);
    expect(byWeek["2026-09-28"]).toEqual([RUN(6)]);
  });

  it("keeps complete empty weeks, without reserving a column for the next canary", () => {
    // Oct 19 is complete, but a canary could still run the week of Oct 26.
    const later = recallWeeks({ ...SNAPSHOT, asOf: "2026-10-30" });
    expect(later.map((w) => [w.start, w.runs.length])).toEqual([
      ["2026-09-21", 1], ["2026-09-28", 1], ["2026-10-05", 1], ["2026-10-12", 3], ["2026-10-19", 0],
    ]);
    // Sep 17, 30 days before Oct 17, is in the week of Sep 14; a run there
    // with no record still starts the axis.
    const full = recallWeeks({ ...SNAPSHOT, unrecorded: [...SNAPSHOT.unrecorded, { at: "2026-09-17T06:21:00Z", url: RUN(7) }] });
    expect(full.map((w) => w.start)).toEqual(["2026-09-14", "2026-09-21", "2026-09-28", "2026-10-05", "2026-10-12"]);
  });

  it("buckets the same whatever the reader's time zone", () => {
    const starts = () => recallWeeks(SNAPSHOT).map((w) => [w.start, weekDates(w)]);
    const utc = starts();
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      process.env.TZ = zone;
      expect(starts(), zone).toEqual(utc);
    }
  });

  it("sums each week's counted runs, leaving a run with no record out of the numbers", () => {
    const week = Object.fromEntries(recallWeeks(SNAPSHOT).map((w) => [w.start, w]));
    expect(week["2026-10-12"]).toMatchObject({ seeded: 16, caught: 14, percent: 88, unfinished: 1, unrecorded: 1 });
    expect(week["2026-10-05"]).toMatchObject({ seeded: 8, caught: 7, percent: 88, unfinished: 0, unrecorded: 0 });
    expect(week["2026-09-28"]).toMatchObject({ seeded: 0, caught: 0, percent: null, unrecorded: 1 });
  });

  it("covers the same runs as the headline, in no more than six weeks", () => {
    for (const s of [SNAPSHOT, snapshot as CanaryRecallSnapshot]) {
      const weeks = recallWeeks(s);
      expect(weeks.length).toBeLessThanOrEqual(6);
      expect(weeks.reduce((n, w) => n + w.seeded, 0)).toBe(s.seeded);
      expect(weeks.reduce((n, w) => n + w.caught, 0)).toBe(s.caught);
      expect(weeks.reduce((n, w) => n + w.runs.length, 0)).toBe(s.runs.length + s.unrecorded.length);
    }
  });
});

describe("the second-opinion audit", () => {
  it("uses the same paired denominator for Codex and caught by either", () => {
    const week = Object.fromEntries(recallWeeks(SECOND_OPINION).map((w) => [w.start, w]));
    expect(week["2026-10-05"].codex).toEqual({ runs: 1, unfinished: 0, seeded: 8, caught: 5, percent: 63, either: 8, eitherPercent: 100, eitherInferred: false, eitherUnfinished: 0 });
    expect(week["2026-10-12"].codex).toEqual({ runs: 1, unfinished: 1, seeded: 8, caught: 4, percent: 50, either: 7, eitherPercent: 88, eitherInferred: false, eitherUnfinished: 2 });
    expect(week["2026-09-21"].codex).toBeNull();
    for (const w of recallWeeks(SECOND_OPINION)) if (w.codex) expect(w.codex.eitherPercent).toBeGreaterThanOrEqual(w.codex.percent);
  });

  it("says all three in each description", () => {
    const week = Object.fromEntries(recallWeeks(SECOND_OPINION).map((w) => [w.start, w]));
    expect(weekDescription(week["2026-10-05"], true)).toBe(
      "Oct 11. Claude caught 7 of 8 over 1 run (88%). Codex caught 5 of 8 over 1 run (63%). Either audit caught 8 of 8 (100%).",
    );
  });

  it("plots the paired union with its own key and count row", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={SECOND_OPINION} />);
    const shown = text(html);
    expect(shown).toContain("Claude 3 of 6 No score 7 of 8 14 of 16*");
    expect(shown).toContain("Codex No report No report 5 of 8 4 of 8*");
    // Codex spans Oct 5 and Oct 12; Claude keeps its own two segments.
    const lines = [...html.matchAll(/<polyline points="([^"]+)"/g)].map(([, points]) => points);
    expect(lines).toEqual([`${slot(2, 4)},0 ${slot(3, 4)},12`, `${slot(2, 4)},37 ${slot(3, 4)},50`, `${slot(0, 4)},50`, `${slot(2, 4)},12 ${slot(3, 4)},12`]);
    expect(html).toContain('stroke-dasharray="5 4"');
    expect(shown).toContain("Caught by either No report No report 8 of 8 7 of 8*");
    const plain = text(renderToStaticMarkup(<CanaryRecall snapshot={SNAPSHOT} />));
    expect(plain).not.toContain("Codex");
  });
});

describe("an either count that was not computed", () => {
  // Run 3's Codex canary was published without Claude's scorecard.
  const UNCOMPUTED: CanaryRecallSnapshot = {
    ...SECOND_OPINION,
    runs: SECOND_OPINION.runs.map((run) => (run.url === RUN(3) ? { ...run, codex: { ...run.codex!, either: null } } : run)),
  };
  const week = Object.fromEntries(recallWeeks(UNCOMPUTED).map((w) => [w.start, w]));

  it("leaves that week's either empty, never zero, and keeps Codex's own count", () => {
    expect(week["2026-10-12"].codex).toEqual({ runs: 1, unfinished: 1, seeded: 8, caught: 4, percent: 50, either: null, eitherPercent: null, eitherInferred: false, eitherUnfinished: 2 });
    expect(week["2026-10-05"].codex).toMatchObject({ either: 8, eitherPercent: 100, eitherInferred: false, eitherUnfinished: 0 });
    expect(weekFacts(week["2026-10-12"], true)).toEqual([
      "Claude caught 14 of 16 over 2 runs (88%)", "Codex caught 4 of 8 over 1 run (50%)",
      "Overlap between the reports is unknown", "Claude had 1 unfinished report on Oct 12", "Codex had 1 unfinished report on Oct 12", "No record on Oct 14",
    ]);
  });

  it("shows gaps in the union row when neither overlap is known", () => {
    const none = { ...SECOND_OPINION, runs: SECOND_OPINION.runs.map((run) => (run.codex ? { ...run, codex: { ...run.codex, either: null } } : run)) };
    expect(text(renderToStaticMarkup(<CanaryRecall snapshot={none} />))).toContain("Caught by either No report No report Unknown Unknown");
  });
});

it("derives an exact union only when the two totals settle it, including a real zero", () => {
  const evaluate = (claude: number, codex: number) => recallWeeks({
    ...BASE, runs: [{ at: "2026-10-16T10:00:00Z", url: RUN(1), seeded: 8, caught: claude, unfinished: 0,
      codex: { url: RUN(2), caught: codex, either: null, unfinished: 0 } }],
  })[0];
  for (const [a, b, expected] of [[8, 7, 8], [5, 0, 5], [0, 0, 0], [0, 6, 6], [7, 8, 8]]) {
    const week = evaluate(a, b);
    expect(week.codex).toMatchObject({ either: expected, eitherInferred: true });
    expect(weekFacts(week, true).join(" ")).toContain("exact from the individual counts");
  }
  expect(evaluate(7, 6).codex?.either).toBeNull();
});

it("distinguishes a retrospective date from its historical week and filing date", () => {
  const run = SECOND_OPINION.runs.find(r => r.codex)!;
  const codex = { ...run.codex!, retrospectiveAt: "2026-10-19", reportedAt: "2026-10-20T00:00:00Z", model: "gpt-6-sol" };
  const week = recallWeeks({ ...BASE, runs: [{ ...run, codex }] })[0];
  expect(weekFacts(week, true).join(" ")).toContain("gpt-6-sol, retrospective evaluation on 2026-10-19, report filed 2026-10-20 UTC");
});

describe("week labels", () => {
  it("uses actual UTC canary dates, including Sunday across a month boundary, and ranges for several dates", () => {
    expect(recallWeeks(SNAPSHOT).map(weekDates)).toEqual(["Sep 23", "Sep 30", "Oct 11", "Oct 12–16"]);
    const weeks = recallWeeks({
      ...BASE,
      asOf: "2026-12-10",
      unrecorded: [
        { at: "2026-11-29T23:59:59Z", url: RUN(1) },
        { at: "2026-12-06T15:44:54Z", url: RUN(2) },
      ],
    });
    expect(weeks.map(weekDates)).toEqual(["Nov 29", "Dec 6"]);
  });

  it("distinguishes a scored zero with unfinished reports, no paired report and a week without a run", () => {
    const partial = {
      ...BASE, asOf: "2026-12-10", seeded: 16, caught: 11,
      runs: [
        { at: "2026-12-06T15:44:54Z", url: RUN(2), seeded: 8, caught: 6, unfinished: 0 },
        { at: "2026-11-22T14:40:14Z", url: RUN(1), seeded: 8, caught: 5, unfinished: 0,
          codex: { url: RUN(11), caught: 0, either: null, unfinished: 4 } },
      ],
    };
    const weeks = recallWeeks(partial);
    expect(weeks.map((w) => weekLabel(w, "claude"))).toEqual(["5 of 8", "No run", "6 of 8"]);
    expect(weeks.map((w) => weekLabel(w, "codex"))).toEqual(["0 of 8*", "No run", "No report"]);
    const shown = text(renderToStaticMarkup(<CanaryRecall snapshot={partial} />));
    expect(shown).toContain("Codex had 4 unfinished reports");
    expect(shown).toContain("No Codex report");
    expect(shown).toContain("* Codex had 4 unfinished reports on Nov 22. Unreported seeds count as misses.");
    expect(shown).not.toContain("Claude had");
  });
});

describe("CanaryRecall", () => {
  it("shows the rolling headline, the window, the as-of date, and a weekly graph", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={SNAPSHOT} />);
    const shown = text(html);
    expect(shown).toContain("80%");
    expect(shown).toContain("caught 24 of 30 seeded vulnerabilities");
    expect(shown).toContain("30 days ending Oct 17, 2026");
    for (const label of ["3 of 6", "No score", "7 of 8", "14 of 16*"]) expect(shown).toContain(label);
    expect(shown).not.toMatch(/\b\d+\/\d+\b/);
    for (const tick of ["100%", "50%", "0%", "Sep 23", "Oct 12–16"]) expect(shown).toContain(tick);
    expect(shown).toContain("Claude had 1 unfinished report on Oct 12");
    expect(shown).toContain("2 runs left no record and contributed no counts");
    expect(html).toContain(`href="${BASE.runsUrl.replace(/&/g, "&amp;")}"`);
  });

  it("breaks the line at a week without counts, spacing weeks to time", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={SNAPSHOT} />);
    const lines = [...html.matchAll(/<polyline points="([^"]+)"/g)].map(([, points]) => points);
    expect(lines).toEqual([`${slot(0, 4)},50`, `${slot(2, 4)},12 ${slot(3, 4)},12`]);
    const tops = [...html.matchAll(/style="left:([\d.]+)%;top:([\d.]+)%"/g)].map(([, left, top]) => [Number(left), Number(top)]);
    expect(tops).toEqual([[slot(0, 4), 50], [slot(2, 4), 12], [slot(3, 4), 12]]);
  });

  it("describes each week's point for a screen reader, and links no run but the list of every run", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={SNAPSHOT} />);
    const list = html.match(/<ol aria-label="Percent caught per week, oldest first. Dates are UTC."[^>]*>(.*)<\/ol>/s)?.[1];
    const descriptions = [...list!.matchAll(/<li>([^<]+)<\/li>/g)].map(([, d]) => d.replace(/&#x27;/g, "'"));
    expect(descriptions).toEqual([
      "Sep 23. Claude caught 3 of 6 over 1 run (50%).",
      "Sep 30. No record.",
      "Oct 11. Claude caught 7 of 8 over 1 run (88%).",
      "Oct 12–16. Claude caught 14 of 16 over 2 runs (88%). Claude had 1 unfinished report on Oct 12. No record on Oct 14.",
    ]);
    expect([...html.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href)).toEqual([BASE.runsUrl.replace(/&/g, "&amp;")]);
  });

  it("shows no percentage and no graph when no canary ran in the window", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={BASE} />);
    const shown = text(html);
    expect(shown).not.toMatch(/%/);
    expect(html).not.toContain("<ol");
    expect(shown).toContain("No canary ran in this window.");
    expect(shown).toContain("30 days ending Oct 17, 2026");
  });

  it("lists a run that left no record without implying that no canary ran or drawing a zero", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={{ ...BASE, unrecorded: SNAPSHOT.unrecorded }} />);
    expect(text(html)).toContain("No canary scores are available");
    expect(text(html)).not.toContain("No canary ran in this window");
    expect(html).not.toContain("<polyline");
  });

  it("renders the committed snapshot", () => {
    const html = renderToStaticMarkup(<CanaryRecall snapshot={snapshot} />);
    expect(text(html)).toContain(snapshot.seeded > 0 ? `caught ${snapshot.caught} of ${snapshot.seeded}` : "No canary");
    expect(html).toContain(`dateTime="${snapshot.asOf}"`);
  });
});
