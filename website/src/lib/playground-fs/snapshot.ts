import { HOME, StockTree, USER_CONFIG, VirtualFs } from "./vfs";
import USER_CONFIG_TEXT from "./dormouse.yml?raw";
import BANNER_DATA_URL from "./tutorial-banner.jpg?inline";

/** Where the snapshot is mounted, and every playground shell's starting directory. */
export const PLAYGROUND_CWD = `${HOME}/dor-tools-api`;

// The tracked files of the repo's `dor-tools/api/`, inlined at build time;
// `playground-fs.test.ts` pins this glob to `git ls-files --recurse-submodules dor-tools/api`.
const FILES = import.meta.glob(
  [
    "../../../../dor-tools/api/**/*",
    "!../../../../dor-tools/api/node_modules/**",
    "!../../../../dor-tools/api/dist/**",
    "!**/*.tsbuildinfo",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const PREFIX = "../../../../dor-tools/api/";

/** Snapshot path (relative to `dor-tools/api/`) → text. */
export const SNAPSHOT_FILES: Record<string, string> = Object.fromEntries(
  Object.entries(FILES).map(([path, text]) => [path.slice(PREFIX.length), text]),
);

/** The playground's own image beside the snapshot, at its root. */
export const BANNER = `${PLAYGROUND_CWD}/tutorial-banner.jpg`;

/** A `data:` URL's bytes. */
function dataUrlBytes(url: string): Uint8Array {
  return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (ch) => ch.charCodeAt(0));
}

let stock: StockTree | undefined;

/** A fresh, empty overlay on the snapshot, which is built once and shared. */
export function createPlaygroundFs(): VirtualFs {
  stock ??= new StockTree({
    ...Object.fromEntries(Object.entries(SNAPSHOT_FILES).map(([path, text]) => [`${PLAYGROUND_CWD}/${path}`, text])),
    [USER_CONFIG]: USER_CONFIG_TEXT,
    [BANNER]: dataUrlBytes(BANNER_DATA_URL),
  });
  return new VirtualFs(stock);
}
