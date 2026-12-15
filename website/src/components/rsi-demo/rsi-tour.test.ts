import { describe, expect, it } from "vitest";
import { TOUR_LENGTH } from "./chapters";
import { frameAt, IDS } from "./rsi-tour";

const STEPS = Array.from({ length: Math.ceil(TOUR_LENGTH * 40) + 1 }, (_, i) => i / 40);

describe("the /rsi tour", () => {
  it("lays out only its own Surfaces, in shares `dor arrange` takes", () => {
    const ids: string[] = Object.values(IDS);
    for (const x of STEPS) {
      const operands = frameAt(x).layout.split(" | ");
      for (const operand of operands) expect(ids, `${operand} at ${x}`).toContain(operand.split(" ")[0]);
      if (operands.length === 1) continue;
      const shares = operands.map((operand) => Number(/ (\d+)%$/.exec(operand)?.[1]));
      expect(shares.every((share) => share >= 1 && share <= 99), `shares at ${x}`).toBe(true);
      expect(shares.reduce((a, b) => a + b), `shares at ${x}`).toBe(100);
    }
  });

  it("shows the same frame at a scroll position however the reader got there", () => {
    const shown = (x: number) => JSON.stringify(frameAt(x));
    const first = STEPS.map(shown);
    const backward = [...STEPS].reverse().map(shown).reverse();
    expect(backward).toEqual(first);
  });
});
