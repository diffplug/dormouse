/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceToPaste } from "./PlaceToPaste";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
beforeEach(() => {
  // jsdom has no pointer capture.
  Object.assign(Element.prototype, {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: () => false,
  });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function mount(onClose = () => {}) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(<PlaceToPaste onClose={onClose} />));
  return container.querySelector<HTMLElement>("[role=dialog]")!;
}

function pointer(target: Element, type: string, pointerId: number, at: number) {
  const init = { bubbles: true, pointerId, isPrimary: pointerId === 1, button: 0, clientX: at, clientY: at };
  act(() => void target.dispatchEvent(new PointerEvent(type, init)));
}

describe("PlaceToPaste", () => {
  it("hands focus back to the terminal that opened it", () => {
    const terminal = document.body.appendChild(document.createElement("textarea"));
    terminal.focus();
    const onClose = vi.fn();
    const dialog = mount(onClose);
    dialog.querySelector("textarea")!.focus();
    act(() => dialog.querySelector<HTMLButtonElement>("[aria-label='Close Place To Paste']")!.click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(terminal);
  });

  it.each([
    ["drag", (d: HTMLElement) => d.firstElementChild!, (d: HTMLElement) => d.style.left],
    ["resize", (d: HTMLElement) => d.lastElementChild!, (d: HTMLElement) => d.style.width],
  ])("ignores a second finger on a %s", (_, grip, measure) => {
    const dialog = mount();
    const before = measure(dialog);
    pointer(grip(dialog), "pointerdown", 1, 0);
    pointer(grip(dialog), "pointerdown", 2, 100);
    pointer(grip(dialog), "pointermove", 2, 300);
    pointer(grip(dialog), "pointerup", 2, 300);
    expect(measure(dialog)).toBe(before);
    pointer(grip(dialog), "pointermove", 1, 10);
    expect(parseInt(measure(dialog))).toBe(parseInt(before) + 10);
  });
});
