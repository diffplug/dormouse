// The built-in viewers' Monaco, Markdown, and image editor assets, which the desktop
// playground's virtual viewers load from `/builtin-viewer/`
// (docs/specs/tutorial.md -> Playground filesystem). Generated, not checked in.
import { fileURLToPath } from "node:url";
import { buildViewerAssets } from "../../dor-tools/suite/scripts/build-viewer.mjs";
import { workspaceSourceAliases } from "../../scripts/workspace-sources.mjs";

await buildViewerAssets(fileURLToPath(new URL("../public/builtin-viewer/", import.meta.url)), workspaceSourceAliases());
