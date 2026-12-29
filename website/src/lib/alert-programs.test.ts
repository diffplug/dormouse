import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import type { AlertStateDetail } from "dormouse-lib/lib/platform/types";
import { AGENT_TURN_MS, BUILD_MS, startAlertProgram } from "./alert-programs";
import { TutorialShell } from "./tutorial-shell";

/**
 * The Alerts section's programs through a real shell and the fake adapter's
 * alert host: each must ring for the reason its checklist item names
 * (docs/specs/tutorial.md -> Fake shell behavior).
 */

const PANE = "pane";
const OTHER = "tutorial";
/** One `agent` turn, plus a frame for its last write. */
const TURN_MS = AGENT_TURN_MS + 200;

let adapter: FakePtyAdapter;
let shell: TutorialShell;
let output: string[];
let latest: AlertStateDetail | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  adapter = new FakePtyAdapter();
  adapter.setScenario(PANE, { name: "none", chunks: [] });
  adapter.spawnPty(PANE);
  output = [];
  latest = undefined;
  adapter.onAlertState((detail) => { if (detail.id === PANE) latest = detail; });
  const send = (data: string) => {
    output.push(data);
    adapter.sendOutput(PANE, data);
  };
  shell = new TutorialShell(send, (name, args, onExit) => startAlertProgram(name, args, send, onExit));
});

afterEach(() => {
  shell.dispose();
  adapter.reset();
  vi.useRealTimers();
});

/** Typing into the pane: the adapter hears it as the playground's input path
 *  does, and with no xterm mounted here the shell takes the bytes directly. */
const type = (data: string) => {
  adapter.writePty(PANE, data, { userInput: true });
  shell.handleInput(data);
};
const lookAt = (id: string) => adapter.alertEngagement({ present: true, focusId: id });
const screen = () => output.join("");

describe("alert programs", () => {
  it("agent shows an inferred spinner, then rings with its question while the user is elsewhere", () => {
    lookAt(OTHER);
    type("agent\r");
    vi.advanceTimersByTime(2_000);
    expect(latest).toMatchObject({ phase: "working" });
    vi.advanceTimersByTime(TURN_MS - 2_000);
    expect(screen()).toContain("\x1b]9;agent: Allow edit to README.md?\x07");
    expect(latest).toMatchObject({ status: "ALERT_RINGING", notification: { source: "OSC 9" } });
  });

  it("agent leaves a TODO, not a ring, when the user is watching its pane", () => {
    lookAt(PANE);
    type("agent\r");
    vi.advanceTimersByTime(TURN_MS);
    expect(latest).toMatchObject({ status: "IDLE", todo: true, notification: { source: "OSC 9" } });
  });

  it("agent --status reports working, then rings blocked on its question, then reports done", () => {
    lookAt(OTHER);
    type("agent --status\r");
    vi.advanceTimersByTime(200);
    expect(latest).toMatchObject({ phase: "working" });
    vi.advanceTimersByTime(TURN_MS);
    expect(screen()).not.toContain("\x1b]9;");
    expect(latest).toMatchObject({
      status: "ALERT_RINGING",
      phase: "blocked",
      todo: false,
      notification: { source: "OSC 7501", body: "approve Edit: README.md", status: { state: "blocked", kind: "permission" } },
    });
    lookAt(PANE);
    type("y");
    expect(latest).toMatchObject({ phase: null, todo: true, notification: { source: "OSC 7501", status: { state: "done", kind: null } } });
    type("\x03");
    expect(latest).toMatchObject({ records: [] });
  });

  it("build rings on exit when the user started it and then looked away", () => {
    lookAt(PANE);
    type("build\r");
    lookAt(OTHER);
    vi.advanceTimersByTime(BUILD_MS - 1);
    expect(latest?.status).not.toBe("ALERT_RINGING");
    vi.advanceTimersByTime(1);
    expect(latest).toMatchObject({ status: "ALERT_RINGING", notification: { source: "COMMAND_EXIT", body: "build exited 0" } });
  });

  it.each(["agent", "build"])("%s quits on Ctrl-C", (name) => {
    type(`${name}\r`);
    type("\x03");
    expect(screen()).toContain("\x1b]633;D;130\x07");
  });

  it("agent takes another request after an answer", () => {
    lookAt(OTHER);
    type("agent\r");
    vi.advanceTimersByTime(TURN_MS);
    output.length = 0;
    type("y");
    expect(screen()).toContain("Edited README.md");
    type("fix the tests\r");
    vi.advanceTimersByTime(200);
    expect(screen()).toContain("Working on fix the tests");
  });

  it("agent erases a whole character with Backspace", () => {
    lookAt(OTHER);
    type("agent\r");
    vi.advanceTimersByTime(TURN_MS);
    type("y");
    output.length = 0;
    type("修复😀\x7f\x7f");
    expect(screen()).toBe("修复😀\b\b  \b\b\b\b  \b\b");
    type("\r");
    expect(screen()).not.toContain("Working on");
  });
});
