import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";

/** The /tools demo's chapters, one frame of the page each, in the order its
 *  tour plays them: each with the line its frame shows, and its length in tour
 *  units, which its frame's scroll band is shared out over. */
export const CHAPTERS = [
  { id: "run", span: 3, title: "Run a script", line: "Run something at the terminal which opens a port." },
  { id: "open", span: 4, title: "Open its port", line: "Right-click the terminal, it sees the port from the process tree." },
  { id: "fold", span: 4, title: "Fold it", line: "OSC 367 (d-o-r) asks the host terminal to open a browser over top of the terminal." },
  { id: "code", span: 3, title: "Click a source file", line: "A click previews the file: the Tool's own source, in a real code editor." },
  { id: "markdown", span: 3, title: "Click a Markdown file", line: "Markdown opens as WYSIWYG." },
  { id: "explode", span: 4.5, title: "Look behind", line: "Each of these is just an iframe in front of a terminal." },
  { id: "wish", span: 4.6, title: "Want a change", line: "Wish it showed what changed? Right-click: Improve this Tool." },
  { id: "agent", span: 9, title: "Ask for it", line: "An agent opens at the Tool's source, edits it, and restarts it in place." },
  { id: "improved", span: 2.5, title: "Keep going", line: "The Tool you were using is now the one you wished for." },
] as const;

export type ChapterId = (typeof CHAPTERS)[number]["id"];

/** Where each chapter starts, in tour units, and past the last, where the tour ends. */
export const BOUNDARIES: readonly number[] = CHAPTERS.reduce((at, { span }) => [...at, at[at.length - 1] + span], [0]);
export const TOUR_LENGTH = BOUNDARIES[BOUNDARIES.length - 1];

interface DemoView {
  /** Where the tour is, in tour units. */
  x: number;
  /** The tour is over and caught up: the Wall's pages are the reader's. */
  readerTurn: boolean;
  /** The Wall has drawn every page and shows the tour. */
  ready: boolean;
}

/** The demo's state, shared between the frames that play it and the Wall
 *  that shows it, without re-rendering either on every played frame. */
export class DemoStore {
  private view: DemoView = { x: 0, readerTurn: false, ready: false };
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
