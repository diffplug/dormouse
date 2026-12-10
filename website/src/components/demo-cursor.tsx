import type { Ref } from "react";
import { offsetWithin } from "./pocket-demo/finger";

/** Where in `root` the cursor's tip goes to right-click `header`: a little way
 *  in from its left end. */
export function headerPoint(root: HTMLElement, header: HTMLElement): { x: number; y: number } {
  const at = offsetWithin(header, root);
  return { x: at.x + Math.min(90, header.offsetWidth / 3), y: at.y + header.offsetHeight / 2 };
}

/** A pointer arrow, its tip at its position. */
export function Cursor({ ref }: { ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="group pointer-events-none absolute left-0 top-0 z-50 opacity-0 transition-opacity duration-150">
      {/* The button: a ring that closes on the tip as it goes down, stays
          filled while held, and opens out and fades as it comes up. */}
      <span
        className={[
          "absolute -left-[11.5px] -top-[11.5px] h-[26px] w-[26px] rounded-full border-2 border-[#b47624] bg-[#b47624]/0",
          "shadow-[0_0_0_1px_rgba(0,0,0,0.35)] opacity-0 scale-[1.9] transition-[opacity,scale,background-color] duration-[420ms] ease-out",
          "group-data-[pressed=true]:scale-100 group-data-[pressed=true]:bg-[#b47624]/35 group-data-[pressed=true]:opacity-100 group-data-[pressed=true]:duration-[120ms]",
        ].join(" ")}
      />
      <svg width="20" height="28" viewBox="0 0 20 28" className="relative origin-top-left drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)] transition-[scale] duration-100 group-data-[pressed=true]:scale-[0.88]">
        <path d="M1.5 1.5v20.5l5.2-5 3.6 8.4 3.3-1.4-3.6-8.3h7.2z" fill="#000" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
