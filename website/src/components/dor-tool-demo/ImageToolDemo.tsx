import { lazy, Suspense } from "react";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";

/** The demo's module, which the homepage also fetches ahead, once it has loaded. */
export const loadImageToolWall = () => import("./ImageToolWall");
const ImageToolWall = lazy(loadImageToolWall);

/** A built-in Tool, the product's image editor, marking up the Dor Tools
 *  cartoon, in the standalone app: see `ImageToolWall`. */
export function ImageToolDemo({ className = "" }: { className?: string }) {
  return (
    <StandaloneDemoWindow
      tabs={[{ name: "acorn", shown: true }, { name: "api" }]}
      aspect={1.02}
      minWidth={560}
      className={className}
      wall={(near) => (near ? (
        <Suspense fallback={null}>
          <ImageToolWall />
        </Suspense>
      ) : null)}
    />
  );
}
