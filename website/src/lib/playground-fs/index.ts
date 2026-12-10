import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { installViewerHost } from "./host";
import { createPlaygroundFs, PLAYGROUND_CWD } from "./snapshot";

/** Gives the desktop playground its in-memory filesystem, the snapshot, and
 *  the built-in viewers over it (`./host.ts`). */
export function installPlaygroundFs(adapter: FakePtyAdapter) {
  return installViewerHost(adapter, createPlaygroundFs(), PLAYGROUND_CWD);
}
