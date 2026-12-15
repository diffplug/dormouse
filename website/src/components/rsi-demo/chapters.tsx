import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

/** The /rsi demo's beats, in the order its tour plays them, each with the line
 *  the page shows while it plays. */
export const CHAPTERS = [
  { id: "run", title: "Run a script", line: "A script that serves this folder as a page." },
  { id: "open", title: "Open its port", line: "Right-click the terminal: it knows the port. Open it beside it." },
  { id: "fold", title: "Fold it", line: "Fold the terminal back behind the browser. That's a Dor Tool." },
  { id: "code", title: "Click a source file", line: "A click previews the file: the Tool's own source, in a real code editor." },
  { id: "markdown", title: "Click a Markdown file", line: "Markdown opens as a document you can edit, not as text." },
  { id: "explode", title: "Look behind", line: "Each of these is just an iframe in front of a terminal." },
  { id: "wish", title: "Wish it were different", line: "Wish it showed what changed? Right-click: Improve this Tool." },
  { id: "agent", title: "Ask for it", line: "An agent opens at the Tool's source, edits it, and restarts it in place." },
  { id: "improved", title: "Keep going", line: "The Tool you were using is now the one you wished for." },
] as const;

export type ChapterId = (typeof CHAPTERS)[number]["id"];

export interface RsiChapter {
  current: ChapterId | null;
  set(id: ChapterId | null): void;
}

/** The demo's state the page around the window shows and drives. */
export interface RsiDemoState extends RsiChapter {
  /** The tour is over, or the reader took the window: its frames are theirs. */
  readerTurn: boolean;
  setReaderTurn(turn: boolean): void;
  /** Counts the reader's asks to play the tour again from the start. */
  replays: number;
  replay(): void;
}

const ChapterContext = createContext<RsiDemoState>({
  current: null, set: () => {}, readerTurn: false, setReaderTurn: () => {}, replays: 0, replay: () => {},
});

export function RsiChapterProvider({ children }: { children: ReactNode }) {
  const [current, set] = useState<ChapterId | null>(null);
  const [readerTurn, setReaderTurn] = useState(false);
  const [replays, setReplays] = useState(0);
  const value = useMemo(() => ({
    current, set, readerTurn, setReaderTurn, replays, replay: () => setReplays((n) => n + 1),
  }), [current, readerTurn, replays]);
  return <ChapterContext.Provider value={value}>{children}</ChapterContext.Provider>;
}

export function useRsiChapter(): RsiDemoState {
  return useContext(ChapterContext);
}
