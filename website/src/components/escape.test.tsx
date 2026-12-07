/** @vitest-environment jsdom */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import snapshot from "../data/canary-recall.json";
import CanaryRecall, { type CanaryRecallSnapshot } from "./CanaryRecall";
import DocsLayout from "./DocsLayout";
import { PlaceToPaste } from "./PlaceToPaste";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function mount(element: ReactElement) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}
const escape = (target: Element) =>
  act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

describe("Esc", () => {
  it("closes the docs drawer, returning focus that was in it to its toggle", () => {
    const page = mount(<DocsLayout activePath="/docs" toc={[]}>Body</DocsLayout>);
    const toggle = page.querySelector<HTMLButtonElement>("[aria-controls=docs-nav-drawer]")!;
    act(() => toggle.click());
    const link = page.querySelector<HTMLAnchorElement>("#docs-nav-drawer a")!;
    link.focus();
    escape(link);
    expect(page.querySelector("#docs-nav-drawer")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("closes a security-page week's runs, back to its point", () => {
    const chart = mount(<CanaryRecall snapshot={snapshot as CanaryRecallSnapshot} />);
    const week = chart.querySelector("details")!;
    week.open = true;
    const run = week.querySelector("a")!;
    run.focus();
    escape(run);
    expect(week.open).toBe(false);
    expect(document.activeElement).toBe(week.querySelector("summary"));
  });

  it("closes a clicked week's runs without focusing its point again", () => {
    const chart = mount(<CanaryRecall snapshot={snapshot as CanaryRecallSnapshot} />);
    const week = chart.querySelector("details")!;
    const point = week.querySelector("summary")!;
    week.open = true;
    point.focus();
    const focus = vi.spyOn(point, "focus");
    escape(point);
    expect(week.open).toBe(false);
    expect(focus).not.toHaveBeenCalled();
  });

  it("closes Place To Paste from its text area", () => {
    const onClose = vi.fn();
    const box = mount(<PlaceToPaste onClose={onClose} />);
    escape(box.querySelector("textarea")!);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
