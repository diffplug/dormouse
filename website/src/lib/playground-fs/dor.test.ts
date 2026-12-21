// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { serveSequence } from "@dor-tools/api/osc";
import { toolMessages } from "dormouse-lib/lib/tool-message-test-utils";
import { startPlaygroundDor } from "./dor";
import { createPlaygroundFs, PLAYGROUND_CWD } from "./snapshot";
import { PlaygroundViewers } from "./viewers";
import { PlaygroundControlClient } from "./control-client";

/** A `rehydrate` value: unpadded base64url of the JSON's UTF-8 bytes. */
const base64url = (json: string) => btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

interface ControlDetail { surfaceId: string; method: string; params: Record<string, unknown>; respond(result: unknown): void }

/** The run's key, as its launch line redeems it. */
const KEY = "Kx7_-Kx7_-Kx7_-Kx7_-Kx";

function harness(args: string[], relay: () => Promise<unknown> = () => Promise.resolve(), toolKey: string | undefined = KEY) {
  const adapter = new FakePtyAdapter();
  adapter.spawnPty("t");
  // What the program writes, before the protocol parser strips its OSCs.
  let output = "";
  const send = adapter.sendOutput.bind(adapter);
  vi.spyOn(adapter, "sendOutput").mockImplementation((id, data) => { output += data; send(id, data); });
  const fs = createPlaygroundFs();
  const viewers = new PlaygroundViewers(fs, (id, data) => adapter.sendOutput(id, data), location.origin);
  const onExit = vi.fn();
  const program = startPlaygroundDor({
    adapter, terminalId: "t", args, cwd: PLAYGROUND_CWD, fs, viewers, relay, onExit, toolKey,
  });
  // Each OSC 367 as `<verb>;<json>`, as the host reads it under the run's key.
  return { adapter, program, onExit, viewers, output: () => output, messages: () => toolMessages(output, KEY) };
}

/** Answers every control request with `result`, recording what was asked. */
function answerControl(result: unknown): ControlDetail[] {
  const requests: ControlDetail[] = [];
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<ControlDetail>).detail;
    requests.push(detail);
    detail.respond({ ok: true, result });
  };
  window.addEventListener("dormouse:control-request", listener);
  stopListening = () => window.removeEventListener("dormouse:control-request", listener);
  return requests;
}
let stopListening = () => {};
afterEach(() => stopListening());

// The first `dor` run imports the real CLI, which can outlast `ran`'s 1000ms
// `vi.waitFor` on a cold CI worker; load it once here so no test pays for it.
beforeAll(async () => { await import("./cli"); });

/** `dor <args>` run to its exit. */
async function ran(args: string[]) {
  const { program, onExit, output } = harness(args);
  program.start();
  await vi.waitFor(() => expect(onExit).toHaveBeenCalled());
  return { exitCode: onExit.mock.calls[0][0], text: output() };
}

describe("playground dor open", () => {
  it("sends the real CLI's surface.tool request and prints its answer", async () => {
    const requests = answerControl({ status: "takeover", commandState: "queued", surfaceId: "surface:1", command: "dor __view-markdown /x" });
    expect(await ran(["o", "--preview", "README.md"])).toEqual({ exitCode: 0, text: 'takeover surface:1  [queued]  "dor __view-markdown /x"\r\n' });
    expect(requests).toMatchObject([{
      surfaceId: "t", method: "surface.tool",
      params: { file: "README.md", fresh: false, minimized: false, cwd: PLAYGROUND_CWD, preview: true },
    }]);
  });

  it("refuses flags the real CLI refuses, without asking the host", async () => {
    const requests = answerControl({});
    expect(await ran(["open", "--preview", "--fresh", "x"])).toEqual({ exitCode: 1, text: "Error: --preview cannot be combined with --fresh\r\n" });
    expect(requests).toEqual([]);
  });
});

describe("playground dor's other commands", () => {
  it("prints the real CLI's help", async () => {
    for (const args of [[], ["--help"], ["help"]]) {
      expect(await ran(args)).toMatchObject({ exitCode: 0, text: expect.stringContaining("USAGE\r\n  dor split [") });
    }
    for (const args of [["open", "--help"], ["help", "open"], ["help", "o"], ["o", "README.md", "-h"]]) {
      expect((await ran(args)).text).toContain("USAGE\r\n  dor open [--focus] [--json]");
    }
    expect((await ran(["agent-browser", "--help"])).text).toContain("USAGE\r\n  dor agent-browser");
  });

  it("uses the shared JSON failure contract", async () => {
    const result = await ran(["read", "surface:1", "--lines", "0", "--json"]);
    expect(result.exitCode).toBe(1);
    expect(result.text).toContain('"code": "INVALID_ARGUMENT"');
  });

  it("prints version and skill from the playground's host", async () => {
    expect((await ran(["--version"])).text).toMatch(/^dor \d+\.\d+\.\d+ \[playground\]\r\n$/);
    expect(JSON.parse((await ran(["skill", "--json"])).text).markdown).toContain("dor ensure");
    expect(JSON.parse((await ran(["skill", "tools", "--json"])).text).markdown).toContain("# Writing and changing Dor Tools");
  });

  it("runs the real CLI's commands over the page", async () => {
    const requests = answerControl({ status: "created", surfaceId: "surface:3", direction: "right", minimized: false, command: "ls" });
    const { exitCode, text } = await ran(["split", "--right", "--", "ls"]);
    expect(requests).toMatchObject([{ surfaceId: "t", method: "surface.split", params: { direction: "right", command: ["ls"] } }]);
    expect({ exitCode, text }).toMatchObject({ exitCode: 0, text: expect.stringContaining("surface:3") });
    expect(await ran(["split", "--left", "--right"])).toMatchObject({ exitCode: 1, text: expect.stringMatching(/^Error: /) });
  });

  it.each([
    [["agent-browser", "open", "x", "--help"], "Error: dor agent-browser is UNSUPPORTED IN PLAYGROUND"],
    [["skill", "--install"], "Error: dor skill --install is UNSUPPORTED IN PLAYGROUND"],
    [["bogus"], "Error: unknown command 'bogus'"],
  ])("refuses %j", async (args, line) => {
    expect(await ran(args)).toEqual({ exitCode: 1, text: `${line}\r\n` });
  });
});

describe("playground dor __view-*", () => {
  it("reports its port before announcing it, and withdraws it on Ctrl+C", async () => {
    const { adapter, program, onExit, output } = harness(["__view-folder", PLAYGROUND_CWD]);
    program.start();
    await Promise.resolve();
    const [port] = await adapter.getOpenPorts("t");
    expect(port).toMatchObject({ protocol: "tcp", address: "127.0.0.1" });
    const path = /"path":"([^"]+)"/.exec(output())![1];
    expect(path).toMatch(/^\/playground-fs\/[0-9a-f-]{36}\/$/);
    expect(output()).toContain(`\x1b]2;dor-tools-api\x07${serveSequence({ port: port.port, path, dehydrate: true }, KEY)}`);
    program.handleInput("\x03");
    expect(await adapter.getOpenPorts("t")).toEqual([]);
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it("takes a Markdown page's state from its first request, asking nothing, and writes its position as it stops", async () => {
    const requests = answerControl({ payload: '{"v":1,"state":{"mode":"source","top":99}}' });
    const { program, onExit, viewers, output } = harness(["__view-markdown", "README.md"]);
    program.start();
    await vi.waitFor(() => expect(output()).toContain("\x1b]367;serve;"));
    expect(requests).toEqual([]);
    const token = /"path":"\/playground-fs\/([^/]+)\//.exec(output())![1];
    const request = (method: string, route: string, body?: unknown, search = "") => viewers.handle(token, {
      method, route, search, contentType: "application/json", body: new Blob(body === undefined ? [] : [JSON.stringify(body)]),
    });
    await request("GET", "view", undefined, `?rehydrate=${base64url('{"v":1,"state":{"mode":"source","top":12},"fragment":"setup"}')}`);
    expect(JSON.parse((await request("GET", "source"))!.body as string).reading).toEqual({ position: { mode: "source", top: 12 }, fragment: "setup" });
    await request("POST", "position", { mode: "rich-text", top: 80 });
    program.handleInput("\x03");
    expect(output()).toContain('\x1b]367;dehydrate;{"v":1,"state":{"mode":"rich-text","top":80}}');
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it("writes a folder's view as it stops, and takes it back from its next run's first request alone", async () => {
    const view = { expanded: ["src"], selected: null, showIgnored: true };
    const started = async () => {
      const run = harness(["__view-folder", PLAYGROUND_CWD]);
      run.program.start();
      await vi.waitFor(() => expect(run.output()).toContain("\x1b]367;serve;"));
      const token = /"path":"\/playground-fs\/([^/]+)\//.exec(run.output())![1];
      const request = (method: string, route: string, body?: unknown, search = "") => run.viewers.handle(token, {
        method, route, search, contentType: "application/json", body: new Blob(body === undefined ? [] : [JSON.stringify(body)]),
      });
      return { ...run, request };
    };
    const first = await started();
    await first.request("POST", "state", view);
    first.program.handleInput("\x03");
    const payload = first.messages().find((message) => message?.startsWith("dehydrate;"))?.slice("dehydrate;".length);
    expect(JSON.parse(payload!)).toEqual({ v: 1, state: view });
    const next = await started();
    const handed = (held: string) => `?rehydrate=${base64url(held)}`;
    await next.request("GET", "", undefined, handed(payload!));
    await next.request("GET", "", undefined, handed('{"v":1,"state":{"expanded":["other"]}}'));
    expect(JSON.parse((await next.request("GET", "state"))!.body as string)).toEqual(view);
  });

  it("declares the error page unsafe to stop, as the Node one is", async () => {
    const { adapter, program, output } = harness(["__view-error", "nope", "no such file"]);
    program.start();
    await Promise.resolve();
    expect(await adapter.getOpenPorts("t")).toHaveLength(1);
    expect(output()).toContain("\x1b]367;");
    program.handleInput("\x03");
    expect(output()).not.toContain("dehydrate");
  });

  it("says a folder that reported no view kept nothing as it stops", async () => {
    const { program, output, messages } = harness(["__view-folder", PLAYGROUND_CWD]);
    program.start();
    await vi.waitFor(() => expect(output()).toContain("\x1b]367;serve;"));
    program.handleInput("\x03");
    expect(messages()).toContain('dehydrate;{"v":1}');
  });

  it("tells its host nothing in a run with no key, as the Node viewer", async () => {
    const { adapter, program, output } = harness(["__view-folder", PLAYGROUND_CWD], undefined, "");
    program.start();
    await vi.waitFor(async () => expect(await adapter.getOpenPorts("t")).toHaveLength(1));
    program.handleInput("\x03");
    expect(output()).not.toContain("\x1b]367;");
  });

  it("exits with the host's error for a file it cannot show", () => {
    const { program, onExit, output } = harness(["__view-code", "nope"]);
    program.start();
    expect(output()).toContain("Error: no such file or folder: nope");
    expect(onExit).toHaveBeenCalledWith(1);
  });

  it("exits when the service worker cannot start", async () => {
    const { program, onExit, output } = harness(["__view-code", "package.json"], () => Promise.reject(new Error("no service worker")));
    program.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(output()).toContain("Error: no service worker");
    expect(onExit).toHaveBeenCalledWith(1);
  });
});

describe("playground cancellation", () => {
  it.each(["interrupt", "dispose"])("does not launch a command canceled before the CLI import: %s", async how => {
    const requests = answerControl({ status: "takeover", surfaceId: "surface:1", command: "dor __view-markdown /x" });
    const { program, onExit, output } = harness(["open", "README.md"]);
    program.start();
    if (how === "interrupt") program.handleInput("\x03");
    else program.dispose();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(requests).toEqual([]);
    expect(output()).toBe("");
    expect(onExit).toHaveBeenCalledTimes(how === "interrupt" ? 1 : 0);
  });

  it("disposes an active picker without leaving its resize listener or later output", async () => {
    const { program, adapter, output, onExit } = harness(["open"]);
    const stopResize = vi.fn();
    vi.spyOn(adapter, "onPtyResize").mockReturnValue(stopResize);
    program.start();
    await vi.waitFor(() => expect(output()).toContain("\x1b[?1049h"));
    const before = output();
    program.dispose();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(stopResize).toHaveBeenCalled();
    expect(output()).toBe(before);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("settles canceled requests and refuses follow-up mutations", async () => {
    const requests: (ControlDetail & { signal: AbortSignal })[] = [];
    const listener = (event: Event) => requests.push((event as CustomEvent).detail);
    window.addEventListener("dormouse:control-request", listener);
    stopListening = () => window.removeEventListener("dormouse:control-request", listener);
    const client = new PlaygroundControlClient("t");
    let result = "pending";
    const pending = client.listSurfaces({}).then(() => { result = "resolved"; }, () => { result = "canceled"; });
    client.cancel();
    expect(requests[0].signal.aborted).toBe(true);
    await Promise.resolve();
    expect(result).toBe("canceled");
    await pending;
    await expect(client.splitSurface({ direction: "right", minimized: false, focus: false })).rejects.toThrow(/cancel/i);
    expect(requests).toHaveLength(1);
    requests[0].respond({ ok: true, result: {} });
    expect(result).toBe("canceled");
  });
});
