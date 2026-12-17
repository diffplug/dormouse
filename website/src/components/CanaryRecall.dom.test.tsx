/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import CanaryRecall, { type CanaryRecallSnapshot } from "./CanaryRecall";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const RUN = (id: number) => `https://github.com/diffplug/dormouse/actions/runs/${id}`;
// Two weeks, Oct 5 paired with Codex and Oct 12 Claude's alone.
const SNAPSHOT: CanaryRecallSnapshot = {
  asOf: "2026-10-17",
  windowDays: 30,
  runsUrl: RUN(0),
  seeded: 16,
  caught: 13,
  runs: [
    { at: "2026-10-16T00:00:00Z", url: RUN(2), seeded: 8, caught: 6, unfinished: 0 },
    { at: "2026-10-07T00:00:00Z", url: RUN(1), seeded: 8, caught: 7, unfinished: 0, codex: { url: RUN(11), caught: 5, either: 8, unfinished: 0 } },
  ],
  unrecorded: [],
};

it("shows the counts of the week under the pointer's x, whatever its y, and hides them when the mouse leaves", () => {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(<CanaryRecall snapshot={SNAPSHOT} />));
  const plot = container.querySelector<HTMLElement>('[role="group"]')!;
  plot.getBoundingClientRect = () => ({ left: 100, top: 0, width: 200, height: 160, right: 300, bottom: 160, x: 100, y: 0, toJSON: () => ({}) });
  const popup = () => container.querySelector('[data-testid="week-popup"]')?.textContent;
  const point = (type: string, clientX: number, clientY: number) =>
    act(() => void plot.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, clientY, pointerType: "mouse" })));

  point("pointermove", 120, 150);
  expect(popup()).toBe(
    "Oct 7Claude caught 7 of 8 over 1 run (88%)Codex caught 5 of 8 over 1 run (63%)Either audit caught 8 of 8 (100%)",
  );
  point("pointermove", 290, 5);
  expect(popup()).toBe("Oct 16Claude caught 6 of 8 over 1 run (75%)No Codex report");
  point("pointerout", 400, 5);
  point("pointerleave", 400, 5);
  expect(popup()).toBeUndefined();
});

it("lets a keyboard user focus the plot, step between weeks with the arrow keys, and hide the counts with Esc or blur", () => {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(<CanaryRecall snapshot={SNAPSHOT} />));
  const plot = container.querySelector<HTMLElement>('[role="group"]')!;
  expect(plot.tabIndex).toBe(0);
  const popup = () => container.querySelector('[data-testid="week-popup"]')?.textContent;
  const key = (k: string) => act(() => void plot.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  const OCT_7 = "Oct 7Claude caught 7 of 8 over 1 run (88%)Codex caught 5 of 8 over 1 run (63%)Either audit caught 8 of 8 (100%)";
  const OCT_16 = "Oct 16Claude caught 6 of 8 over 1 run (75%)No Codex report";

  act(() => plot.focus());
  expect(popup()).toBe(OCT_16);
  key("ArrowLeft");
  expect(popup()).toBe(OCT_7);
  key("ArrowLeft");
  expect(popup()).toBe(OCT_7);
  key("ArrowRight");
  expect(popup()).toBe(OCT_16);
  key("Escape");
  expect(popup()).toBeUndefined();
  key("ArrowLeft");
  expect(popup()).toBe(OCT_16);
  act(() => plot.blur());
  expect(popup()).toBeUndefined();
});

it("keeps a touched week visible when the finger lifts", () => {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(<CanaryRecall snapshot={SNAPSHOT} />));
  const plot = container.querySelector<HTMLElement>('[role="group"]')!;
  plot.getBoundingClientRect = () => new DOMRect(0, 0, 200, 160);
  for (const type of ["pointerdown", "pointerout", "pointerleave"]) {
    act(() => void plot.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 35, pointerType: "touch" })));
  }
  expect(container.querySelector('[data-testid="week-popup"]')?.textContent).toContain("Oct 7");
});
