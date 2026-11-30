// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hosted.example.test/"}
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ENROLLMENT_KEY, ENROLLMENT_TTL_MS, forgetEnrollment, keptEnrollment, takeEnrollment } from "./enrollment";

const at = (path: string) => history.replaceState(null, "", path);

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

it("keeps a link's code and purpose through a provider's sign-in for ten minutes, and nowhere else", () => {
  at("/enroll?purpose=voice#7kqm-x4td");
  expect(takeEnrollment()).toEqual({ code: "7KQM-X4TD", purpose: "voice" });
  expect(location.pathname + location.search + location.hash).toBe("/enroll?purpose=voice");
  expect(Object.keys(JSON.parse(sessionStorage.getItem(ENROLLMENT_KEY)!)).sort()).toEqual(["at", "code", "purpose"]);
  for (const elsewhere of ["/checkout", "/billing", "/closed"]) {
    at(elsewhere);
    expect(keptEnrollment(), elsewhere).toBeNull();
  }
  for (const back of ["/account", "/login", "/enroll"]) {
    at(back);
    expect(keptEnrollment(), back).toEqual({ code: "7KQM-X4TD", purpose: "voice" });
  }
  vi.advanceTimersByTime(ENROLLMENT_TTL_MS);
  at("/account");
  expect(keptEnrollment()).toBeNull();
  expect(sessionStorage.getItem(ENROLLMENT_KEY)).toBeNull();
});

it("a link without a valid code ends the kept one, as does forgetting it", () => {
  at("/enroll#7KQM-X4TD");
  takeEnrollment();
  at("/enroll#nonsense");
  expect(takeEnrollment()).toEqual({ code: null });
  at("/account");
  expect(keptEnrollment()).toBeNull();
  at("/enroll#7KQM-X4TD");
  takeEnrollment();
  forgetEnrollment();
  expect(keptEnrollment()).toBeNull();
});
