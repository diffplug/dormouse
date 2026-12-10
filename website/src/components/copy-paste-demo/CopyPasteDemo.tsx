import { lazy } from "react";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";

/** The demo's module, which the homepage also fetches ahead, once it has loaded. */
export const loadCopyPasteWall = () => import("./CopyPasteWall");
const CopyPasteWall = lazy(loadCopyPasteWall);

/** Selecting over a TUI that has grabbed the mouse, in the standalone app:
 *  see `CopyPasteWall`. */
export function CopyPasteDemo({ className = "" }: { className?: string }) {
  return (
    <StandaloneDemoWindow
      tabs={[{ name: "acorn", shown: true }, { name: "api" }]}
      aspect={554 / 982}
      minWidth={560}
      className={className}
      wall={CopyPasteWall}
    />
  );
}
