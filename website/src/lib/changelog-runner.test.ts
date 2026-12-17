import { describe, expect, it, vi } from "vitest";
import { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { ChangelogRunner } from "./changelog-runner";

function createHarness(rows = 24) {
  const adapter = new FakePtyAdapter();
  const onExit = vi.fn();
  adapter.spawnPty("changelog", { cols: 80, rows });
  const runner = new ChangelogRunner({ adapter, terminalId: "changelog", onExit });
  runner.start();
  return { onExit, runner };
}

function selectedIndex(runner: ChangelogRunner): number {
  return (runner as unknown as { selectedIndex: number }).selectedIndex;
}

describe("ChangelogRunner", () => {
  it("moves on a modified arrow key instead of exiting", () => {
    const { onExit, runner } = createHarness();
    runner.handleInput("\x1b[1;2B"); // Shift+Down
    expect(onExit).not.toHaveBeenCalled();
    expect(selectedIndex(runner)).toBe(1);
    runner.handleInput("\x1b[1;5A"); // Ctrl+Up
    expect(onExit).not.toHaveBeenCalled();
    expect(selectedIndex(runner)).toBe(0);
  });

  it("pages the detail on a modified Page Down", () => {
    // Short enough that any release's notes overflow it.
    const { onExit, runner } = createHarness(8);
    runner.handleInput("\x1b[6;2~"); // Shift+PageDown
    expect(onExit).not.toHaveBeenCalled();
    expect((runner as unknown as { detailOffset: number }).detailOffset).toBeGreaterThan(0);
  });

  it("prints its header without markup", () => {
    const adapter = new FakePtyAdapter();
    let output = "";
    adapter.onPtyData(({ data }) => { output += data; });
    adapter.spawnPty("changelog", { cols: 80, rows: 24 });
    new ChangelogRunner({ adapter, terminalId: "changelog", onExit: () => {} }).start();
    const header = output.split("\r\n").find((line) => line.includes("Dormouse changelog"));
    expect(header).toContain("q to quit");
    expect(header).not.toContain("`");
  });

  it("fits every frame to a narrow terminal, so the title stays on screen", () => {
    for (const cols of [20, 26, 40]) {
      const adapter = new FakePtyAdapter();
      let output = "";
      adapter.onPtyData(({ data }) => { output += data; });
      adapter.spawnPty("changelog", { cols, rows: 14 });
      const runner = new ChangelogRunner({ adapter, terminalId: "changelog", onExit: () => {} });
      const check = () => {
        const lines = output.slice(output.lastIndexOf("\x1b[2J")).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\r\n");
        expect(lines[0]).toContain("Dormouse changelog");
        expect(lines).toHaveLength(14);
        // Columns as the terminal's `UnicodeGraphemesAddon` counts them: an
        // emoji, with or without its variation selector, takes two.
        for (const line of lines) {
          const width = [...line.replace(/\p{Extended_Pictographic}\uFE0F|\p{Emoji_Presentation}/gu, "  ")].length;
          expect(width, `${cols} cols: ${line}`).toBeLessThanOrEqual(cols);
        }
      };
      runner.start();
      check();
      // Every release, and every page of its detail: long unbroken words
      // overflow the detail column of only some of them.
      for (let i = 0; i < 40; i++) {
        for (const key of ["\x1b[6~", "\x1b[6~", "\x1b[6~", "\x1b[B"]) {
          output = "";
          runner.handleInput(key);
          if (output) check();
        }
      }
    }
  });

  it("keeps the selection and the detail's end in view after a resize", () => {
    const adapter = new FakePtyAdapter();
    adapter.spawnPty("changelog", { cols: 40, rows: 14 });
    const runner = new ChangelogRunner({ adapter, terminalId: "changelog", onExit: () => {} });
    runner.start();
    const state = runner as unknown as { selectedIndex: number; listOffset: number; detailOffset: number };

    runner.handleInput("G"); // last release, at the bottom of an 11-row list
    adapter.resizePty("changelog", 40, 10); // 7 rows
    expect(state.selectedIndex).toBeLessThan(state.listOffset + 7);

    runner.handleInput("g");
    runner.handleInput("\x1b[6~".repeat(50)); // the first release's detail, scrolled to its end
    expect(state.detailOffset).toBeGreaterThan(0);
    adapter.resizePty("changelog", 200, 10); // wider: fewer wrapped lines
    const end = state.detailOffset;
    runner.handleInput("\x1b[6~"); // already at the end, so Page Down changes nothing
    expect(state.detailOffset).toBe(end);
  });

  it("exits on a bare Escape", () => {
    const { onExit, runner } = createHarness();
    runner.handleInput("\x1b");
    expect(onExit).toHaveBeenCalledOnce();
  });
});
