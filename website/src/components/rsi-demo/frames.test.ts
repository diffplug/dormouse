import { describe, expect, it } from "vitest";
import { BOUNDARIES } from "./chapters";
import { follow, slotAt, targetFor } from "./frames";

const B = BOUNDARIES;
const none = B.slice(1).map(() => 0);
const rises = (at: Record<number, number>) => none.map((r, i) => at[i] ?? r);

describe("the /tools frames", () => {
  it("scroll the tour through the last frame to start rising", () => {
    expect(targetFor(none)).toBe(0);
    expect(targetFor(rises({ 0: 1, 1: 0.5 }))).toBe((B[1] + B[2]) / 2);
    // Between frames, the one above holds its end.
    expect(targetFor(rises({ 0: 1, 1: 1 }))).toBe(B[2]);
    expect(targetFor(rises({ 0: 1, 1: 0.5 }), true)).toBe(B[2]);
  });

  it("keep the live window on a chapter's frame through its end", () => {
    expect(slotAt(0)).toBe(0);
    expect(slotAt(B[2])).toBe(1);
    expect(slotAt(B[2] + 0.01)).toBe(2);
    expect(slotAt(B[B.length - 1])).toBe(B.length - 2);
  });

  it("play toward the scroll a step at a time, either way", () => {
    expect(follow(B[3], B[4], 0.5)).toBe(B[3] + 0.5);
    expect(follow(B[4], B[3], 0.5)).toBe(B[4] - 0.5);
    expect(follow(B[3] + 0.2, B[3], 0.5)).toBe(B[3]);
    // Into the next chapter, through the rest of this one.
    expect(follow(B[3] - 1, B[3] + 1, 0.5)).toBe(B[3] - 0.5);
  });

  it("jump to a chapter past the next", () => {
    expect(follow(B[1], B[5] + 1, 0.5)).toBe(B[5] + 0.5);
    expect(follow(B[8], B[3] - 0.5, 0.25)).toBe(B[3] - 0.25);
  });
});
