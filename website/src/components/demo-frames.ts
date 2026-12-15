import { useEffect, type RefObject } from "react";

/**
 * Lets the reader click only the frames under `rootRef`: its `[data-demo-window]`
 * must not be inert, so everything off the path from the window to each frame
 * is made inert instead, again whenever the Wall renders. Pair it with
 * `pointer-events-none [&_iframe]:pointer-events-auto` on the root.
 */
export function useFramesOnly(rootRef: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const root = rootRef.current;
    const win = root?.closest<HTMLElement>("[data-demo-window]");
    if (!enabled || !root || !win) return;
    const inerted = new WeakSet<Element>();
    const isolate = () => {
      const path = new Set<Element>([root]);
      for (let node: Element | null = root; node && node !== win; node = node.parentElement) path.add(node);
      for (const frame of root.querySelectorAll("iframe")) {
        for (let node: Element | null = frame; node && node !== root; node = node.parentElement) path.add(node);
      }
      for (const node of path) {
        if (inerted.has(node)) node.removeAttribute("inert");
        for (const sibling of node === root ? root.children : node.parentElement?.children ?? []) {
          if (path.has(sibling) || sibling.hasAttribute("inert")) continue;
          sibling.setAttribute("inert", "");
          inerted.add(sibling);
        }
      }
    };
    isolate();
    const observer = new MutationObserver(isolate);
    observer.observe(win, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [rootRef, enabled]);
}
