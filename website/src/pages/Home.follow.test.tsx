/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Home from "./Home";

// The live demos need layout and canvas APIs jsdom lacks, and nothing here reads them.
vi.mock("../components/vscode-demo/VsCodeDemoWindow", () => ({ VsCodeDemoWindow: () => null, loadVsCodeDemoWall: () => new Promise(() => {}) }));
vi.mock("../components/pocket-demo/PocketDemoPhone", () => ({ PocketDemoPhone: () => null, loadPocketDemo: () => new Promise(() => {}) }));
vi.mock("../components/vscode-demo/StandaloneDemoWindow", () => ({ StandaloneDemoWindow: () => null, AcornStandaloneWindow: () => null }));
vi.mock("../components/dor-tool-demo/ImageToolDemo", () => ({ ImageToolDemo: () => null, loadImageToolWall: () => new Promise(() => {}) }));
vi.mock("../components/copy-paste-demo/CopyPasteDemo", () => ({ CopyPasteDemo: () => null, loadCopyPasteWall: () => new Promise(() => {}) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// jsdom has no IntersectionObserver; the page's videos only ever wait on one.
class IdleIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}

const X_URL = "https://x.com/dormouse_sh";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", IdleIntersectionObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<MemoryRouter><Home /></MemoryRouter>);
  });
  return container;
}

describe("Home follow links", () => {
  it("links the X account from the footer", async () => {
    const page = await mount();
    const link = page.querySelector<HTMLAnchorElement>(`footer a[href="${X_URL}"]`);
    expect(link?.textContent).toBe("@dormouse_sh on X");
  });

  it("closes Get Dormouse with a follow card, before any download", async () => {
    const page = await mount();
    const card = page.querySelector<HTMLElement>("#download .founding-glow")!;
    expect(card.querySelector("h3")?.textContent).toBe("Follow along");
    const links = [...card.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.map((link) => [link.getAttribute("href"), link.textContent])).toEqual([
      [X_URL, "protips on X @dormouse_sh"],
      ["https://nedshed.dev/p/dormouse-snakefood-and-inner-dogfood", "dev log on Substack nedshed.dev"],
    ]);
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener");
    }
  });
});
