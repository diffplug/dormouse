import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { installViewerHost } from "./host";
import { VIEWER_SCOPE } from "./viewers";
import { VirtualFs } from "./vfs";

const CWD = "/home/demo/p";
const open = (target: string) => ({ op: "open" as const, target, cwd: CWD });

describe("two viewer hosts on one adapter", () => {
  beforeEach(() => { vi.stubGlobal("location", { origin: "http://localhost:5173" }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  const install = () => {
    const adapter = new FakePtyAdapter();
    const older = installViewerHost(adapter, new VirtualFs({ [`${CWD}/older.md`]: "o" }), CWD);
    const newer = installViewerHost(adapter, new VirtualFs({ [`${CWD}/newer.md`]: "n" }), CWD, {
      iframeUrl: (target) => (new URL(target).port === "9" ? { ok: true, url: "http://localhost:5173/nine" } : undefined),
    });
    return { adapter, older, newer };
  };

  it("each answer from the host whose files hold the target", async () => {
    const { adapter } = install();
    expect((await adapter.toolControl!(open("older.md"))).status).not.toBe("error");
    expect((await adapter.toolControl!(open("newer.md"))).status).not.toBe("error");
    expect((await adapter.toolControl!(open("neither.md"))).status).toBe("error");
  });

  it("send a save to the host whose viewer its path names", async () => {
    const { adapter, older, newer } = install();
    vi.spyOn(older.viewers, "owns").mockImplementation((token) => token === "t-older");
    const toOlder = vi.spyOn(older.viewers, "hostRequest").mockResolvedValue({ saved: true });
    const toNewer = vi.spyOn(newer.viewers, "hostRequest").mockResolvedValue({ saved: true });
    await adapter.saveTool!({ id: "surface:1", port: 0, path: `${VIEWER_SCOPE}t-older/save` });
    expect(toOlder).toHaveBeenCalledOnce();
    expect(toNewer).not.toHaveBeenCalled();
  });

  it("frame a page by whichever host frames it", async () => {
    const { adapter } = install();
    expect(await adapter.createIframeProxyUrl!("http://localhost:9/")).toEqual({ ok: true, url: "http://localhost:5173/nine" });
    expect((await adapter.createIframeProxyUrl!(`http://localhost:4000${VIEWER_SCOPE}x/`)).ok).toBe(true);
  });

  it("keep the other's hooks when one leaves, and take them with the last", async () => {
    const { adapter, older, newer } = install();
    newer.dispose();
    expect((await adapter.toolControl!(open("older.md"))).status).not.toBe("error");
    expect((await adapter.toolControl!(open("newer.md"))).status).toBe("error");
    older.dispose();
    expect(adapter.toolControl).toBeUndefined();
    expect(adapter.saveTool).toBeUndefined();
    expect(adapter.createIframeProxyUrl).toBeUndefined();
  });
});
