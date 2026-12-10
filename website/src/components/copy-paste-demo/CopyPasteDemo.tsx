import { lazy } from "react";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";

/** The demo's module, which the homepage also fetches ahead, once it has loaded. */
export const loadCopyPasteWall = () => import("./CopyPasteWall");
const CopyPasteWall = lazy(loadCopyPasteWall);

/** Selecting over a TUI that has grabbed the mouse, in the standalone app:
 *  Fit the actual column so xterm receives mouse reports in its own pixel
 *  grid. Keep vertical room for the selection and its copy editor. */
export function CopyPasteDemo({ className = "" }: { className?: string }) {
  return (
    <StandaloneDemoWindow
      tabs={[{ name: "acorn", shown: true }, { name: "api" }]}
      aspect={554 / 982}
      minWidth={0}
      minHeight={316}
      className={className}
      wall={CopyPasteWall}
    />
  );
}
