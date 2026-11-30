// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hosted.example.test/"}
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ENROLLMENT_TTL_MS } from "../server/policy-constants";
import { forgetEnrollment, keptEnrollment, takeEnrollment } from "./enrollment";

const at = (path: string) => history.replaceState(null, "", path);

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

it("keeps a link's code and purpose through a provider's sign-in for the code's life, and nowhere else", () => {
  at("/enroll?purpose=voice#7kqm-x4td");
  expect(takeEnrollment()).toEqual({ code: "7KQM-X4TD", purpose: "voice" });
  expect(location.pathname + location.search + location.hash).toBe("/enroll?purpose=voice");
  at("/checkout");
  expect(keptEnrollment()).toBeNull();
  at("/account");
  expect(keptEnrollment()).toEqual({ code: "7KQM-X4TD", purpose: "voice" });
  vi.advanceTimersByTime(ENROLLMENT_TTL_MS);
  expect(keptEnrollment()).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

it("a link without a valid code ends the kept one, as does forgetting it", () => {
  at("/enroll#7KQM-X4TD");
  takeEnrollment();
  at("/enroll#nonsense");
  expect(takeEnrollment()).toEqual({ code: null });
  expect(keptEnrollment()).toBeNull();
  at("/enroll#7KQM-X4TD");
  takeEnrollment();
  forgetEnrollment();
  expect(keptEnrollment()).toBeNull();
});
