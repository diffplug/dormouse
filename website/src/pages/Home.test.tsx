import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import Home from "./Home";

describe("Home prerender", () => {
  it("stays readable when no script runs", () => {
    const markup = renderToString(<MemoryRouter><Home /></MemoryRouter>);
    // Only a script may hide the page, so a visit without JavaScript (or whose
    // bundle fails) still sees it.
    expect(markup).not.toMatch(/style="[^"]*visibility:\s*hidden/);
    expect(markup).toContain("data-hero-gate");
  });

  it("frames no page until a demo nears the viewport", () => {
    const markup = renderToString(<MemoryRouter><Home /></MemoryRouter>);
    // The demos mount their Walls, and with them the video embed and the
    // built-in viewers' pages, only once they are a screen away.
    expect(markup).toContain("data-demo-window");
    expect(markup).not.toMatch(/<iframe/);
  });
});
