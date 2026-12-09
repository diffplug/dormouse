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
vi.mock("../components/dor-tool-demo/DorToolDemo", () => ({ DorToolDemo: () => null }));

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

  it("asks for the follow once a standalone download starts", async () => {
    const page = await mount();
    const download = page.querySelector<HTMLElement>("#download")!;
    expect(download.querySelector(`a[href="${X_URL}"]`)).toBeNull();

    const mac = [...download.querySelectorAll("a")].find((a) => /macos|darwin/i.test(a.href))!;
    // jsdom follows no link; cancelling keeps it from logging the navigation.
    mac.addEventListener("click", (event) => event.preventDefault());
    await act(async () => {
      mac.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(download.textContent).toContain("Download started!");
    expect(download.textContent).toContain("Follow @dormouse_sh on X for release notes.");
    expect(download.querySelector(`a[href="${X_URL}"]`)).not.toBeNull();
  });
});
