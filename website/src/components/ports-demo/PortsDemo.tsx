import { lazy, Suspense } from "react";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";

/** The demo's module, which the homepage also fetches ahead, once it has loaded. */
export const loadPortsWall = () => import("./PortsWall");
const PortsWall = lazy(loadPortsWall);

/** A dev server's terminal, which knows its port and opens its page: see
 *  `PortsWall`. Wide and short, so the page opened beside the terminal is
 *  about the video's shape and the server's lines do not wrap. */
export function PortsDemo({ className = "" }: { className?: string }) {
  return (
    <StandaloneDemoWindow
      tabs={[{ name: "acorn", shown: true }, { name: "api" }]}
      aspect={0.5}
      minWidth={700}
      playable
      className={className}
      wall={(near) => (near ? (
        <Suspense fallback={null}>
          <PortsWall />
        </Suspense>
      ) : null)}
    />
  );
}
