import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";

/** The /rsi demo's beats, in the order its tour plays them, each with the line
 *  the page shows while it plays and its length down the page, in scroll units. */
export const CHAPTERS = [
  { id: "run", span: 3, title: "Run a script", line: "A script that serves this folder as a page." },
  { id: "open", span: 4, title: "Open its port", line: "Right-click the terminal: it knows the port. Open it beside it." },
  { id: "fold", span: 4, title: "Fold it", line: "Fold the terminal behind the browser. A Dor Tool is a terminal which asks for that." },
  { id: "code", span: 3, title: "Click a source file", line: "A click previews the file: the Tool's own source, in a real code editor." },
  { id: "markdown", span: 3, title: "Click a Markdown file", line: "Markdown opens as a document you can edit, not as text." },
  { id: "explode", span: 4.5, title: "Look behind", line: "Each of these is just an iframe in front of a terminal." },
  { id: "wish", span: 6, title: "Wish it were different", line: "Wish it showed what changed? Right-click: Improve this Tool." },
  { id: "agent", span: 9, title: "Ask for it", line: "An agent opens at the Tool's source, edits it, and restarts it in place." },
  { id: "improved", span: 2.5, title: "Keep going", line: "The Tool you were using is now the one you wished for." },
] as const;

export type ChapterId = (typeof CHAPTERS)[number]["id"];

/** Where each chapter starts, in scroll units, and where the last ends. */
export const CHAPTER_STARTS = {} as Record<ChapterId, number>;
let end = 0;
for (const chapter of CHAPTERS) {
  CHAPTER_STARTS[chapter.id] = end;
  end += chapter.span;
}
export const TOUR_LENGTH = end;

/** The chapter at `x` scroll units; null past the last. */
export function chapterAt(x: number): ChapterId | null {
  if (x >= TOUR_LENGTH) return null;
  let at: ChapterId = "run";
  for (const chapter of CHAPTERS) if (x >= CHAPTER_STARTS[chapter.id]) at = chapter.id;
  return at;
}

interface DemoView {
  /** Where the reader has scrolled to, in scroll units. */
  x: number;
  /** The tour is over and caught up: the Wall's pages are the reader's. */
  readerTurn: boolean;
  /** The Wall is replaying to where the reader scrolled back to. */
  rewinding: boolean;
}

/** The demo's state, shared between the page that scrolls it and the Wall
 *  that plays it, without re-rendering either on every scrolled frame. */
export class DemoStore {
  private view: DemoView = { x: 0, readerTurn: false, rewinding: false };
  private readonly listeners = new Set<() => void>();

  get(): DemoView {
    return this.view;
  }

  update(patch: Partial<DemoView>): void {
    if ((Object.keys(patch) as (keyof DemoView)[]).every((key) => patch[key] === this.view[key])) return;
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

const StoreContext = createContext<DemoStore | null>(null);

export function DemoStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new DemoStore());
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useDemoStore(): DemoStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("no DemoStoreProvider");
  return store;
}

/** One value read from the demo's state, re-rendering only when it changes. */
export function useDemoView<T>(select: (view: DemoView) => T): T {
  const store = useDemoStore();
  return useSyncExternalStore(store.subscribe, () => select(store.get()), () => select(store.get()));
}
