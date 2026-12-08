// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hosted.example.test/login"}
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import * as api from "./api";
import { takeEnrollment, type Enrollment } from "./enrollment";
import type { BillingSummary } from "../server/billing-summary";
import { takeCheckout, type CheckoutIntent } from "./billing";
import { presentedLines } from "../server/disclosure";
import { CHECKOUT_CLOSED, ENROLLMENT_POLL_INTERVAL_S, PRICE_CHANGED, TERMS_VERSION, VOICE_DAILY_CAP, termsArchiveUrl } from "../server/policy-constants";
import { NOT_ENTITLED_ERROR } from "../../remote-lib-common/src/remote/wire.ts";
import { MODEL_WITHDRAWAL_FORM, WITHDRAWAL_STATEMENT } from "dormouse-lib/site/hosted-withdrawal";
import { FOUNDING_LADDER } from "dormouse-lib/site/hosted-pricing";

vi.mock("./api", async (original) => ({
  ...await original<typeof import("./api")>(),
  getSession: vi.fn(), getProviders: vi.fn(), getAccounts: vi.fn(),
  getHostedVoice: vi.fn(), getComputers: vi.fn(), getPasskeys: vi.fn(),
  getApproval: vi.fn(), approveEnrollment: vi.fn(), acceptTerms: vi.fn(),
  post: vi.fn(), turnOffHostedVoice: vi.fn(),
  getBilling: vi.fn(), startCheckout: vi.fn(), confirmCheckout: vi.fn(),
  openPortal: vi.fn(), joinFounders: vi.fn(), leaveFounders: vi.fn(), withdraw: vi.fn(), closeAccount: vi.fn(),
}));

const NOW = Date.UTC(2026, 9, 21, 12);
const ENROLLMENT: Enrollment = { code: "7KQM-X4TD", purpose: "remote" };
const login = (age = 0): api.Session => ({
  user: { id: "account-one", email: "member@example.com", name: "Member" },
  session: {
    createdAt: new Date(NOW - age).toISOString(),
    expiresAt: new Date(NOW + 86_400_000).toISOString(),
  },
});
let root: Root;
let container: HTMLDivElement;

// jsdom has no modal dialog methods; Vitest isolates this file's prototype.
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.resetAllMocks();
  history.replaceState(null, "", "/login");
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(api.getSession).mockResolvedValue(null);
  vi.mocked(api.getProviders).mockResolvedValue(["github"]);
  vi.mocked(api.getAccounts).mockResolvedValue([]);
  vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: true, on: false });
  vi.mocked(api.getComputers).mockResolvedValue([]);
  vi.mocked(api.getPasskeys).mockResolvedValue([]);
  vi.mocked(api.getApproval).mockResolvedValue({ mismatched: false, redeemed: false });
  vi.mocked(api.acceptTerms).mockResolvedValue(true);
  vi.mocked(api.post).mockResolvedValue({});
  vi.mocked(api.getBilling).mockResolvedValue("closed");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function mount(enrollment: Enrollment | null, start: { checkout?: CheckoutIntent; confirming?: string; toWithdraw?: boolean } = {}) {
  await act(async () => root.render(<App enrollment={enrollment} {...start} />));
}
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);
  expect(found, `button: ${text}`).toBeDefined();
  return found!;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
async function input(id: string, value: string) {
  const field = container.querySelector<HTMLInputElement>(`#${id}`)!;
  expect(field).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () => container.querySelector("form")!.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true }),
  ));
}
async function signIn() {
  await input("email", "member@example.com");
  await submit();
  expect(api.post).toHaveBeenCalledWith("email-otp/send-verification-otp", {
    email: "member@example.com", type: "sign-in",
  });
  expect(document.activeElement).toBe(container.querySelector("#code"));
  await input("code", "12345678");
  vi.mocked(api.getSession).mockResolvedValue(login());
  await submit();
  expect(api.post).toHaveBeenCalledWith("sign-in/email-otp", {
    email: "member@example.com", otp: "12345678",
  });
  expect(api.acceptTerms).toHaveBeenCalledWith(TERMS_VERSION);
}
async function tick(id: string) {
  await act(async () => container.querySelector<HTMLInputElement>(`#${id}`)!.click());
}
async function leave(id: string) {
  await act(async () => container.querySelector<HTMLInputElement>(`#${id}`)!.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
}
async function approve() {
  await input("confirm-digits", "47");
  await submit();
}

it("email sign-in retains the enrollment and submits its code, and approving forgets it", async () => {
  history.replaceState(null, "", "/enroll#7kqm-x4td");
  await mount(takeEnrollment());
  expect(sessionStorage.length).toBe(1);
  await signIn();
  expect(location.pathname).toBe("/enroll");
  expect(container.querySelector("h1")?.textContent).toBe("Enroll remote control");
  await approve();
  // A link with no purpose leaves it for the server's default, remote control.
  expect(api.approveEnrollment).toHaveBeenCalledWith("7KQM-X4TD", undefined, "47");
  expect(sessionStorage.length).toBe(0);
});

it.each(["remote", "voice"] as const)("stale-login reauthentication retains the %s purpose", async (purpose) => {
  vi.mocked(api.getSession).mockResolvedValue(login(11 * 60_000));
  await mount({ ...ENROLLMENT, purpose });
  expect(container.querySelector("#confirm-digits")).toBeNull();
  vi.mocked(api.getSession).mockResolvedValue(null);
  await click("Sign in again");
  expect(api.post).toHaveBeenCalledWith("sign-out");
  expect(location.pathname).toBe("/enroll");
  await signIn();
  expect(container.querySelector("h1")?.textContent).toBe(
    purpose === "voice" ? "Turn on Natural Voice" : "Enroll remote control",
  );
  await approve();
  expect(api.approveEnrollment).toHaveBeenCalledWith("7KQM-X4TD", purpose, "47");
});

it.each(["remote", "voice"] as const)("%s approval returns to the account and waits for desktop completion", async (purpose) => {
  vi.mocked(api.getSession).mockResolvedValue(login());
  await mount({ ...ENROLLMENT, purpose });
  await approve();
  expect(location.pathname).toBe("/account");
  expect(container.querySelector("h1")?.textContent).toBe("Your account");
  expect(container.querySelector("[role=status]")?.textContent).toContain("Waiting for Dormouse");
  if (purpose === "voice") {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: true, on: true });
  } else {
    vi.mocked(api.getComputers).mockResolvedValue([{ burrowId: "new-computer", label: null, enrolledAt: new Date(NOW).toISOString() }]);
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(ENROLLMENT_POLL_INTERVAL_S * 1000); });
  expect(container.querySelector("[role=status]")?.textContent).toBe(
    purpose === "voice" ? "Natural Voice is on." : "Your computer is enrolled.",
  );
  expect(api.getApproval).toHaveBeenCalledWith("7KQM-X4TD");
});

it("lists each computer by the name it enrolled under, else its short id, and each passkey's computer the same way", async () => {
  vi.mocked(api.getSession).mockResolvedValue(login());
  const enrolledAt = new Date(NOW).toISOString();
  vi.mocked(api.getComputers).mockResolvedValue([
    { burrowId: "named-computer-id", label: "studio", enrolledAt },
    { burrowId: "older-computer-id", label: null, enrolledAt },
  ]);
  vi.mocked(api.getPasskeys).mockResolvedValue([
    { credentialId: "one", label: "iPhone", createdAt: enrolledAt, burrowId: "named-computer-id" },
    { credentialId: "two", label: "iPad", createdAt: enrolledAt, burrowId: "older-computer-id" },
  ]);
  history.replaceState(null, "", "/account#remote");
  await mount(null);
  const rows = (section: string) =>
    [...container.querySelectorAll(`section[aria-labelledby=${section}-title] > div`)].map((row) => row.querySelector("span")?.textContent);
  expect(rows("computers")).toEqual([
    expect.stringMatching(/^studionamed-co/),
    expect.stringMatching(/^Computerolder-co/),
  ]);
  expect(rows("passkeys")).toEqual([
    expect.stringMatching(/from studio$/),
    expect.stringMatching(/from Computer older-co$/),
  ]);
});

it("an account without a plan sees its computers and passkeys only while it has some", async () => {
  vi.mocked(api.getSession).mockResolvedValue(login());
  vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
  history.replaceState(null, "", "/account#remote");
  await mount(null);
  const sections = () => [...container.querySelectorAll("section[aria-labelledby]")].map((section) => section.getAttribute("aria-labelledby"));
  // A section the account does not have opens the overview, which does not offer it.
  expect(container.querySelector('a[href="#remote"]')).toBeNull();
  expect(sections()).not.toContain("computers-title");
  expect(sections()).not.toContain("passkeys-title");

  const enrolledAt = new Date(NOW).toISOString();
  vi.mocked(api.getComputers).mockResolvedValue([{ burrowId: "kept-computer-id", label: "studio", enrolledAt }]);
  vi.mocked(api.getPasskeys).mockResolvedValue([{ credentialId: "one", label: "iPhone", createdAt: enrolledAt, burrowId: null }]);
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount(null);
  expect(sections()).toEqual(expect.arrayContaining(["computers-title", "passkeys-title"]));
  expect(container.querySelector("section[aria-labelledby=computers-title] button")?.textContent).toBe("Remove");
});

it("opens the section the fragment names, keeps it through a read, and follows a link to another", async () => {
  vi.mocked(api.getSession).mockResolvedValue(login());
  history.replaceState(null, "", "/account#sign-in");
  await mount(null);
  expect(container.querySelector("h1")?.textContent).toBe("Sign-in");
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(location.pathname + location.hash).toBe("/account#sign-in");
  await act(async () => {
    history.replaceState(null, "", "/account#remote");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(container.querySelector("h1")?.textContent).toBe("Remote control");
  // A name every object inherits is no section.
  await act(async () => {
    history.replaceState(null, "", "/account#constructor");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(container.querySelector("h1")?.textContent).toBe("Your account");
});

it("an approval that completes after a newer link opened keeps the newer code", async () => {
  vi.mocked(api.getSession).mockResolvedValue(login());
  let resolve!: () => void;
  vi.mocked(api.approveEnrollment).mockReturnValue(new Promise<void>((done) => { resolve = done; }));
  await mount(ENROLLMENT);
  await approve();
  await act(async () => {
    history.replaceState(null, "", "/enroll#9PRW-H3NC");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await act(async () => resolve());
  expect(location.pathname).toBe("/enroll");
  expect(container.querySelector("h1")?.textContent).toBe("Enroll remote control");
  expect(container.querySelector("[role=status]")?.textContent).toContain("Approved 7KQM-X4TD");
  vi.mocked(api.approveEnrollment).mockResolvedValue();
  await approve();
  expect(api.approveEnrollment).toHaveBeenLastCalledWith("9PRW-H3NC", undefined, "47");
});

it("marks the configured sign-in method this browser last used", async () => {
  vi.mocked(api.getProviders).mockResolvedValue(["github", "google"]);
  const marked = async (method: string) => {
    document.cookie = `__Host-pgstencil.last_login_method=${method}; path=/; secure`;
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(null);
    return [...container.querySelectorAll("button, label")].filter((each) => each.textContent?.includes("Last used")).map((each) => each.textContent);
  };
  expect(await marked("google")).toEqual(["Continue with GoogleLast used"]);
  expect(await marked("email")).toEqual(["Email address · Last used"]);
  expect(await marked("apple")).toEqual([]);
  document.cookie = "__Host-pgstencil.last_login_method=; max-age=0; path=/; secure";
});

describe("a rate-limited code send", () => {
  beforeEach(async () => {
    vi.mocked(api.post).mockRejectedValue(new api.RateLimitedError("Too many attempts. Wait a minute before trying again."));
    await mount(null);
    await input("email", "member@example.com");
    await submit();
  });
  it("asks the user to wait, without offering to retry a connection", () => {
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Too many attempts.");
    expect(container.textContent).not.toContain("Retry connection");
  });
  it("drops the error once the user switches to a code they already have", async () => {
    await click("I already have a code");
    expect(container.querySelector("#code")).not.toBeNull();
    expect(container.textContent).not.toContain("Too many attempts.");
  });
});

describe("Natural Voice confirmation", () => {
  beforeEach(() => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: true, on: true });
    history.replaceState(null, "", "/account#voice");
  });
  it("opens on Turn off, and cancels without changing the account", async () => {
    await mount(null);
    await click("Turn off Natural Voice");
    expect(container.querySelector("dialog")!.open).toBe(true);
    expect(document.activeElement).toBe(button("Turn off"));
    await click("Cancel");
    expect(container.querySelector("dialog")!.open).toBe(false);
    expect(api.turnOffHostedVoice).not.toHaveBeenCalled();
  });
  it("closes after completion and displays the refreshed state", async () => {
    await mount(null);
    await click("Turn off Natural Voice");
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: true, on: false });
    await click("Turn off");
    expect(api.turnOffHostedVoice).toHaveBeenCalledOnce();
    // Turned off, its section shows no button that opens it.
    expect(container.querySelector("dialog")).toBeNull();
    expect(container.querySelector("[role=status]")?.textContent).toBe("Natural Voice is off. Your computers use the system voice.");
    expect(container.textContent).toContain("To turn on Natural Voice");
    // Its opener is gone, so focus lands on the section's heading, not the page.
    expect(document.activeElement).toBe(container.querySelector("h1"));
  });
  it("lands focus on the overview's heading when turning off hides the section", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: true });
    await mount(null);
    await click("Turn off Natural Voice");
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    await click("Turn off");
    expect(container.querySelector("h1")?.textContent).toBe("Your account");
    expect(document.activeElement).toBe(container.querySelector("h1"));
  });
  it("closes after failure and leaves the error and retry on the account", async () => {
    vi.mocked(api.turnOffHostedVoice).mockRejectedValue(new Error("Voice service unavailable."));
    await mount(null);
    await click("Turn off Natural Voice");
    await click("Turn off");
    expect(container.querySelector("dialog")!.open).toBe(false);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Voice service unavailable.");
    expect(button("Turn off Natural Voice").disabled).toBe(false);
    expect(button("Retry connection").disabled).toBe(false);
  });
});

describe("an account with no plan", () => {
  const noPlanShown = () => container.textContent!.includes("has no Hosted plan yet");
  beforeEach(() => {
    vi.mocked(api.getSession).mockResolvedValue(login());
  });

  it.each(["remote", "voice"] as const)("is told before typing digits for %s", async (purpose) => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    await mount({ ...ENROLLMENT, purpose });
    expect(container.querySelector("#confirm-digits")).toBeNull();
    expect(noPlanShown()).toBe(true);
    expect(button("Don’t approve").disabled).toBe(false);
    // The Hosted page's three cards; Free is self-hosting, in another tab, so
    // this one keeps the code that lives only in memory.
    expect(buyButton("Hosted monthly")).not.toBeNull();
    expect(buyButton("Founding")).not.toBeNull();
    const selfHost = [...container.querySelectorAll<HTMLAnchorElement>("a")].find((a) => a.textContent === "Self-host")!;
    expect(selfHost.href).toBe("https://dormouse.sh/self-host/");
    expect(selfHost.target).toBe("_blank");
  });

  it("never offers a lapsed founder founding", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    vi.mocked(api.getBilling).mockResolvedValue({ ...NO_PLAN, founding: null, foundingLapsed: true });
    await mount(ENROLLMENT);
    expect(noPlanShown()).toBe(true);
    expect(buyButton("Hosted monthly")).not.toBeNull();
    expect(buyButton("Founding")).toBeNull();
  });

  it("tells a lapsed founder why a card's checkout is at the list price", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    vi.mocked(api.getBilling).mockResolvedValue({ ...NO_PLAN, founding: null, foundingLapsed: true });
    await mount(ENROLLMENT);
    await act(async () => buyButton("Hosted monthly")!.click());
    expect(button("Continue to payment").disabled).toBe(true);
    expect(text()).toContain("subscribing again is at the list price");
  });

  it("offers founding at the server's open cohort, the price checkout charges", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    vi.mocked(api.getBilling).mockResolvedValue({ ...NO_PLAN, founding: { cohort: 1, seatsLeft: 3 } });
    await mount(ENROLLMENT);
    // The count reads into the price; a screen reader hears the struck one as the regular price.
    expect(text()).toContain(`3 of 100 seats left atregular price $100$${FOUNDING_LADDER[1]}/year`);
  });

  it("offers founding at the live open cohort while billing is closed", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ cohort: 1, seatsLeft: 9 }));
    await mount(ENROLLMENT);
    expect(text()).toContain(`9 of 100 seats left atregular price $100$${FOUNDING_LADDER[1]}/year`);
  });

  it("buys a plan from its card, carrying the no-plan ref", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    await mount(ENROLLMENT);
    await act(async () => buyButton("Hosted monthly")!.click());
    // The card chose: it stays alone, beside the purchase.
    expect(cards()).toEqual(["Hosted"]);
    await tick("agree-terms");
    await tick("agree-renewal");
    await click("Continue to payment");
    expect(api.startCheckout).toHaveBeenCalledWith("monthly", 10, "hosted-no-plan");
    await click("Change plan");
    expect(buyButton("Founding")).not.toBeNull();
  });

  it("says checkout is closed when a card's button is pressed before it opens", async () => {
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: false, on: false });
    await mount(ENROLLMENT);
    await act(async () => buyButton("Founding")!.click());
    expect(text()).toContain(CHECKOUT_CLOSED);
  });

  it("is told when the approval is refused for want of a plan", async () => {
    vi.mocked(api.approveEnrollment).mockRejectedValue(new api.NoPlanError(NOT_ENTITLED_ERROR));
    await mount(ENROLLMENT);
    await approve();
    expect(container.querySelector("#confirm-digits")).toBeNull();
    expect(noPlanShown()).toBe(true);
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(location.pathname).toBe("/enroll");
  });

  it("offers the digits again once a plan is bought in another tab", async () => {
    vi.mocked(api.approveEnrollment).mockRejectedValueOnce(new api.NoPlanError(NOT_ENTITLED_ERROR));
    await mount(ENROLLMENT);
    await approve();
    expect(noPlanShown()).toBe(true);
    vi.mocked(api.getHostedVoice).mockResolvedValue({ entitled: true, on: false });
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(noPlanShown()).toBe(false);
    await approve();
    expect(api.approveEnrollment).toHaveBeenLastCalledWith("7KQM-X4TD", "remote", "47");
  });

  it("is never assumed from a failed read or a failed approval", async () => {
    vi.mocked(api.getHostedVoice).mockRejectedValue(new Error("Could not connect."));
    vi.mocked(api.getComputers).mockRejectedValue(new Error("Could not connect."));
    vi.mocked(api.approveEnrollment).mockRejectedValue(new Error("Could not connect."));
    await mount(ENROLLMENT);
    expect(noPlanShown()).toBe(false);
    await approve();
    expect(noPlanShown()).toBe(false);
    expect(container.querySelector("#confirm-digits")).not.toBeNull();
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Could not connect.");
  });

  it("keeps the code through Use another account", async () => {
    vi.mocked(api.approveEnrollment).mockRejectedValueOnce(new api.NoPlanError(NOT_ENTITLED_ERROR));
    await mount(ENROLLMENT);
    await approve();
    vi.mocked(api.getSession).mockResolvedValue(null);
    await click("Use another account");
    expect(api.post).toHaveBeenCalledWith("sign-out");
    expect(location.pathname).toBe("/enroll");
    await signIn();
    await approve();
    expect(api.approveEnrollment).toHaveBeenLastCalledWith("7KQM-X4TD", "remote", "47");
    expect(location.pathname).toBe("/account");
  });
});

describe("approveEnrollment", () => {
  const actual = () => vi.importActual<typeof import("./api")>("./api");
  const answer = (status: number, message: string) =>
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ message }, { status }));
  afterEach(() => vi.restoreAllMocks());

  it("reads a 403 NOT_ENTITLED_ERROR as no plan", async () => {
    const { approveEnrollment, NoPlanError } = await actual();
    answer(403, NOT_ENTITLED_ERROR);
    await expect(approveEnrollment("7KQM-X4TD", "remote", "47")).rejects.toBeInstanceOf(NoPlanError);
  });
  it("reads any other refusal as its message", async () => {
    const { approveEnrollment, NoPlanError } = await actual();
    answer(403, "Sign in again to approve.");
    const refusal = approveEnrollment("7KQM-X4TD", "remote", "47");
    await expect(refusal).rejects.toThrow("Sign in again to approve.");
    await expect(refusal).rejects.not.toBeInstanceOf(NoPlanError);
  });
});

const NO_PLAN: BillingSummary = {
  plan: null, price: null, active: false, until: null, renews: false, entitled: false, suspended: false,
  founding: { cohort: 0, seatsLeft: 42 }, foundingLapsed: false, founder: { offered: false, name: null, picture: false, useInitials: false }, consent: null, withdrawal: null, withdrawn: null,
};
const FOUNDING: BillingSummary = {
  ...NO_PLAN, plan: "founding", price: 50, active: true, until: "2027-10-21T12:00:00Z", renews: true, entitled: true,
  founder: { offered: true, name: null, picture: false, useInitials: false },
  consent: { termsVersion: TERMS_VERSION, consentedAt: "2026-10-21T12:00:00Z" },
};
const text = () => container.textContent!;
const cards = () => [...container.querySelectorAll("h3")].map((el) => el.textContent);
const buyButton = (plan: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="Buy ${plan}"]`);

describe("checkout", () => {
  const heading = () => container.querySelector("h1")?.textContent;
  const step = () => container.querySelector("h2")?.textContent;

  it("asks a signed-out buyer to sign in and keeps the plan", async () => {
    history.replaceState(null, "", "/checkout");
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    await mount(null, { checkout: { plan: "yearly", ref: "settings-voice" } });
    expect(step()).toBe("Sign in to subscribe");
    // The card the buyer clicked on the Hosted page, in its place from the start.
    expect(cards()).toEqual(["Hosted"]);
    expect(text()).toContain("$100/year");
    // A reload signed out still lands on checkout.
    expect(location.pathname).toBe("/checkout");
    expect(container.querySelector("#email")).not.toBeNull();
    await signIn();
    expect(location.pathname).toBe("/checkout");
    expect(step()).toBe("Review and pay");
    expect(cards()).toEqual(["Hosted"]);
    expect(text()).toContain("renews automatically every year at $100");
  });

  it("shows the card while the account is still being read", async () => {
    vi.mocked(api.getSession).mockReturnValue(new Promise(() => {}));
    await mount(null, { checkout: { plan: "founding", ref: null } });
    expect(text()).toContain("Checking your account…");
    expect(cards()).toEqual(["Founding"]);
  });

  it("offers every plan on a link that named none, and keeps the one chosen through a sign-in", async () => {
    history.replaceState(null, "", "/checkout");
    const checkout = takeCheckout()!;
    await mount(null, { checkout });
    expect(cards()).toEqual(["Free", "Hosted", "Founding"]);
    await act(async () => buyButton("Founding")!.click());
    expect(cards()).toEqual(["Founding"]);
    expect(step()).toBe("Sign in to subscribe");
    history.replaceState(null, "", "/account");
    expect(takeCheckout()).toEqual({ plan: "founding", ref: null });
  });

  it("starts only once both agreements are ticked, with the plan and the ref it arrived with", async () => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    await mount(null, { checkout: { plan: "yearly", ref: "hosted-no-plan" } });
    const go = () => button("Continue to payment");
    expect(go().disabled).toBe(true);
    expect(container.querySelector("#agree-terms")!.closest("label")!.querySelector("a")!.href).toBe(termsArchiveUrl(TERMS_VERSION));
    await tick("agree-terms");
    expect(go().disabled).toBe(true);
    await tick("agree-renewal");
    expect(go().disabled).toBe(false);
    // Renewal was agreed at the yearly price: the other period asks again.
    await click("Monthly");
    expect(container.querySelector<HTMLInputElement>("#agree-renewal")!.checked).toBe(false);
    expect(text()).toContain("renews automatically every month at $10");
    expect(go().disabled).toBe(true);
    await tick("agree-renewal");
    await click("Continue to payment");
    expect(api.startCheckout).toHaveBeenCalledWith("monthly", 10, "hosted-no-plan");
  });

  it.each([
    ["monthly", "$10 a month", "first payment for a full refund, which ends the plan. Monthly renewals are outside this guarantee."],
    ["yearly", "$100 a year", "first payment or of a yearly renewal for a full refund, which ends the plan."],
    ["founding", "$50 a year", "first payment or of a yearly renewal for a full refund, which ends the plan."],
  ] as const)("discloses %s's price, its refund, limits, and withdrawal, and everything its consent records", async (plan, usd, refund) => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    await mount(null, { checkout: { plan, ref: null } });
    expect(text()).toContain(`${usd}, plus any applicable tax.`);
    expect(text()).toContain(`Ask within 30 days of your ${refund}`);
    if (plan !== "monthly") expect(text()).not.toContain("Monthly renewals are outside");
    expect(text()).toContain(`For one person, including work use, with no device limit. Natural Voice speaks up to ${VOICE_DAILY_CAP} alarms a day`);
    expect(text()).toContain("you can withdraw within 14 days of buying");
    expect(text()).toContain("Use Withdraw from contract on your billing page, or email support@dormouse.sh");
    expect(text()).toContain(MODEL_WITHDRAWAL_FORM);
    expect(container.querySelector<HTMLAnchorElement>("details a")!.href).toBe(`${termsArchiveUrl(TERMS_VERSION)}#withdrawal`);
    const price = Number(/\$(\d+)/.exec(usd)![1]);
    for (const line of presentedLines(plan, price, TERMS_VERSION)) expect(text()).toContain(line);
  });

  it("offers a lapsed founder the list plans, saying why, on a link that named founding", async () => {
    history.replaceState(null, "", "/checkout");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue({ ...NO_PLAN, founding: null, foundingLapsed: true });
    await mount(null, { checkout: { plan: "founding", ref: null } });
    expect(cards()).toEqual(["Free", "Hosted"]);
    expect(text()).toContain("subscribing again is at the list price");
  });

  it("reads the new price when the cohort sold out meanwhile, and asks for agreement again", async () => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    vi.mocked(api.startCheckout).mockRejectedValueOnce(new api.PriceChangedError(PRICE_CHANGED));
    await mount(null, { checkout: { plan: "founding", ref: null } });
    await tick("agree-terms");
    await tick("agree-renewal");
    vi.mocked(api.getBilling).mockResolvedValue({ ...NO_PLAN, founding: { cohort: 1, seatsLeft: 100 } });
    await click("Continue to payment");
    expect(api.startCheckout).toHaveBeenLastCalledWith("founding", 50, null);
    expect(container.querySelector("[role=alert]")?.textContent).toBe(PRICE_CHANGED);
    expect(text()).toContain("renews automatically every year at $60");
    for (const box of ["agree-terms", "agree-renewal"])
      expect(container.querySelector<HTMLInputElement>(`#${box}`)!.checked, box).toBe(false);
    await tick("agree-terms");
    await tick("agree-renewal");
    await click("Continue to payment");
    expect(api.startCheckout).toHaveBeenLastCalledWith("founding", 60, null);
  });

  it("says when checkout is not open, and offers a held plan the portal instead", async () => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    await mount(null, { checkout: { plan: "founding", ref: null } });
    expect(text()).toContain("Checkout is not open yet.");
    expect(container.querySelector("#agree-terms")).toBeNull();
    vi.mocked(api.getBilling).mockResolvedValue(FOUNDING);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(text()).toContain("This account already has Founding.");
    await click("Manage billing");
    expect(api.openPortal).toHaveBeenCalled();
    await click("Go to your account");
    expect(location.pathname).toBe("/account");
    expect(heading()).toBe("Your account");
  });
});

describe("billing", () => {
  it("reads the account again on coming back, once for both of its events", async () => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    await mount(null);
    expect(api.getBilling).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(api.getComputers).toHaveBeenCalledTimes(2);
    expect(api.getBilling).toHaveBeenCalledTimes(2);
  });

  it("confirms the checkout Stripe returned from once, then keeps its confirmation", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.confirmCheckout).mockResolvedValue(FOUNDING);
    await mount(null, { confirming: "op_1" });
    expect(api.confirmCheckout).toHaveBeenCalledWith("op_1");
    expect(api.getBilling).not.toHaveBeenCalled();
    expect(location.pathname).toBe("/billing");
    expect(container.querySelector("h1")?.textContent).toBe("You’re subscribed");
    expect(text()).toContain(`To the Terms (version ${TERMS_VERSION}) and to automatic renewal`);
    expect(container.querySelector<HTMLAnchorElement>(`a[href="${termsArchiveUrl(TERMS_VERSION)}"]`)?.textContent).toBe(
      `Terms (version ${TERMS_VERSION})`,
    );
    expect(text()).toContain("at $50 plus any applicable tax");
    vi.mocked(api.getBilling).mockResolvedValue(FOUNDING);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(api.confirmCheckout).toHaveBeenCalledTimes(1);
  });

  it("confirms again on Retry when the confirm could not reach the server", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    vi.mocked(api.confirmCheckout).mockRejectedValueOnce(new Error("Billing is temporarily unavailable. Try again."));
    await mount(null, { confirming: "op_1" });
    expect(text()).toContain("Billing is temporarily unavailable. Try again.");
    vi.mocked(api.confirmCheckout).mockResolvedValue(FOUNDING);
    await click("Retry connection");
    expect(api.confirmCheckout).toHaveBeenCalledTimes(2);
    expect(api.confirmCheckout).toHaveBeenLastCalledWith("op_1");
    expect(container.querySelector("h1")?.textContent).toBe("You’re subscribed");
  });

  it("does not confirm again a checkout the server refused", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    vi.mocked(api.confirmCheckout).mockRejectedValue(new api.CheckoutRefusedError("Checkout not found."));
    await mount(null, { confirming: "op_1" });
    expect(text()).toContain("Checkout not found.");
    await click("Retry connection");
    expect(api.confirmCheckout).toHaveBeenCalledTimes(1);
  });

  it("offers a founder with no picture the row unticked, saves the tick at once, and new initials when they leave the field", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(FOUNDING);
    vi.mocked(api.joinFounders).mockImplementation(async (name, useInitials) => ({ ...FOUNDING, founder: { offered: true, name, picture: false, useInitials } }));
    await mount(null);
    expect(text()).toContain("Show my initials in the founders row on the Hosted page");
    expect(container.querySelector<HTMLInputElement>("#founder-shown")!.checked).toBe(false);
    expect(container.querySelector("#founder-initials")).toBeNull();
    await tick("founder-shown");
    expect(api.joinFounders).toHaveBeenCalledWith("M", false);
    // No picture, so no choice of one.
    expect(container.querySelector("#founder-use-initials")).toBeNull();
    expect(container.querySelector<HTMLInputElement>("#founder-shown")!.checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>("#founder-initials")!.value).toBe("M");
    // The field takes no more than 3 characters.
    await input("founder-initials", "🐭 Lovelace");
    expect(container.querySelector<HTMLInputElement>("#founder-initials")!.value).toBe("🐭 L");
    await input("founder-initials", "  ");
    await leave("founder-initials");
    expect(api.joinFounders).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Use 1 to 3 characters.");
    await input("founder-initials", " AL ");
    await leave("founder-initials");
    expect(api.joinFounders).toHaveBeenLastCalledWith("AL", false);
    expect(text()).toContain("You are in the founders row as AL.");
  });

  it("shows a founder's picture, or their initials once they ask for them", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    const pictured = { ...FOUNDING, founder: { ...FOUNDING.founder, picture: true } };
    vi.mocked(api.getBilling).mockResolvedValue(pictured);
    vi.mocked(api.joinFounders).mockImplementation(async (name, useInitials) => ({ ...pictured, founder: { ...pictured.founder, name, useInitials } }));
    await mount(null);
    expect(text()).toContain("Show my profile picture or initials in the founders row on the Hosted page");
    await tick("founder-shown");
    expect(api.joinFounders).toHaveBeenCalledWith("M", false);
    expect(text()).toContain("You are in the founders row with your profile picture.");
    expect(container.querySelector("#founder-initials")).toBeNull();
    await tick("founder-use-initials");
    expect(api.joinFounders).toHaveBeenLastCalledWith("M", true);
    expect(container.querySelector<HTMLInputElement>("#founder-initials")!.value).toBe("M");
    await input("founder-initials", "NT");
    await leave("founder-initials");
    expect(api.joinFounders).toHaveBeenLastCalledWith("NT", true);
    expect(text()).toContain("You are in the founders row as NT.");
    await tick("founder-use-initials");
    expect(api.joinFounders).toHaveBeenLastCalledWith("NT", false);
    expect(container.querySelector("#founder-initials")).toBeNull();
  });

  it.each([
    [true, "with the profile picture from the account you signed in with"],
    [false, "so the row shows your initials"],
  ])("says what the row will draw, picture %s, and links the Hosted page", async (picture, copy) => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue({ ...FOUNDING, founder: { ...FOUNDING.founder, picture, useInitials: false } });
    await mount(null);
    expect(text()).toContain(copy);
    expect(container.querySelector<HTMLAnchorElement>('form[aria-label="Founders row"] a')!.href).toBe("https://dormouse.sh/hosted/");
  });

  it("keeps a click on a box's label right after editing the initials", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue({ ...FOUNDING, founder: { offered: true, name: "M", picture: false, useInitials: false } });
    vi.mocked(api.leaveFounders).mockResolvedValue(undefined);
    await mount(null);
    const field = container.querySelector<HTMLInputElement>("#founder-initials")!;
    field.focus();
    await input("founder-initials", "AL");
    // A label isn't focusable: unless its mousedown is cancelled, the field blurs with no relatedTarget.
    const label = container.querySelector("#founder-shown")!.closest("label")!;
    await act(async () => {
      const kept = !label.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      if (!kept) field.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      label.click();
    });
    expect(api.joinFounders).not.toHaveBeenCalled();
    expect(api.leaveFounders).toHaveBeenCalled();
  });

  it("saves initials left through a box the founder then moves past", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue({ ...FOUNDING, founder: { offered: true, name: "M", picture: false, useInitials: false } });
    vi.mocked(api.joinFounders).mockImplementation(async (name, useInitials) => ({ ...FOUNDING, founder: { offered: true, name, picture: false, useInitials } }));
    await mount(null);
    await input("founder-initials", "AL");
    const box = container.querySelector<HTMLInputElement>("#founder-shown")!;
    await act(async () => {
      container.querySelector("#founder-initials")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: box }));
    });
    expect(api.joinFounders).not.toHaveBeenCalled();
    await act(async () => box.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null })));
    expect(api.joinFounders).toHaveBeenCalledWith("AL", false);
  });

  it("offers the name's initials, not the stored placeholder, to a picture founder who asks for initials", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue({ ...FOUNDING, founder: { offered: true, name: "?", picture: true, useInitials: false } });
    vi.mocked(api.joinFounders).mockImplementation(async (name, useInitials) => ({ ...FOUNDING, founder: { offered: true, name, picture: true, useInitials } }));
    await mount(null);
    await tick("founder-use-initials");
    expect(container.querySelector<HTMLInputElement>("#founder-initials")!.value).toBe("M");
    expect(api.joinFounders).toHaveBeenCalledWith("M", true);
  });

  it("unticks again when joining fails", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockResolvedValue(FOUNDING);
    vi.mocked(api.joinFounders).mockRejectedValue(new Error("Only a founding subscription can join the founders row."));
    await mount(null);
    await tick("founder-shown");
    expect(api.joinFounders).toHaveBeenCalledWith("M", false);
    expect(container.querySelector<HTMLInputElement>("#founder-shown")!.checked).toBe(false);
  });
});

describe("the plan section", () => {
  beforeEach(() => {
    vi.mocked(api.getSession).mockResolvedValue(login());
    history.replaceState(null, "", "/account#plan");
  });

  it("is absent while checkout is closed", async () => {
    await mount(null);
    expect(container.querySelector('a[href="#plan"]')).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Your account");
  });

  it.each([
    [false, "so Natural Voice and the Hosted Relay are paused"],
    [true, "Hosted stays included with this account (admin)"],
  ])("keeps Manage billing for a payment that failed, entitled %s", async (entitled, copy) => {
    vi.mocked(api.getBilling).mockResolvedValue({ ...FOUNDING, active: false, entitled, founder: { offered: false, name: null, picture: false, useInitials: false } });
    await mount(null);
    expect(container.querySelector("h1")?.textContent).toBe("Plan");
    expect(text()).toContain(copy);
    await click("Manage billing");
    expect(api.openPortal).toHaveBeenCalled();
  });

  it("lets a lapsed founder leave the row", async () => {
    vi.mocked(api.getBilling).mockResolvedValue({ ...NO_PLAN, founder: { offered: false, name: "Ada", picture: false, useInitials: false } });
    vi.mocked(api.leaveFounders).mockResolvedValue(undefined);
    await mount(null);
    expect(container.querySelector('a[href="/checkout"]')).not.toBeNull();
    vi.mocked(api.getBilling).mockResolvedValue(NO_PLAN);
    await click("Leave the founders row");
    expect(api.leaveFounders).toHaveBeenCalled();
    // The page reads the plan again, with the name gone.
    expect(text()).toContain("You left the founders row.");
    expect(text()).not.toContain("Leave the founders row");
  });
});

describe("withdrawal and closure", () => {
  const OFFER = {
    subscription: "sub_contract1",
    startedAt: "2026-10-21T12:00:00Z",
    until: "2026-11-11T12:00:00Z",
    email: "billing@example.com",
  };
  const WITHDRAWABLE: BillingSummary = { ...FOUNDING, withdrawal: OFFER };
  const heading = () => container.querySelector("h1")?.textContent;
  beforeEach(() => {
    vi.mocked(api.getSession).mockResolvedValue(login());
  });

  it("shows the contract and statement in a dialog that opens on keeping the plan, and keeps the acknowledgement after", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getBilling).mockResolvedValue(WITHDRAWABLE);
    const withdrawn = {
      reference: "wd-reference-1", subscription: OFFER.subscription, plan: "founding", startedAt: OFFER.startedAt,
      submittedAt: "2026-10-22T09:30:00Z", acknowledged: true, settled: true,
    };
    vi.mocked(api.withdraw).mockResolvedValue({ ...NO_PLAN, withdrawn });
    await mount(null);
    expect(text()).toContain("Model withdrawal form");
    const dialog = container.querySelector("dialog")!;
    expect(dialog.open).toBe(false);
    await click("Withdraw from contract");
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(button("Keep my plan"));
    expect(api.withdraw).not.toHaveBeenCalled();
    for (const shown of [OFFER.subscription, OFFER.email, WITHDRAWAL_STATEMENT]) expect(dialog.textContent).toContain(shown);
    await click("Keep my plan");
    expect(dialog.open).toBe(false);
    await click("Withdraw from contract");
    await click("Confirm withdrawal");
    expect(api.withdraw).toHaveBeenCalledWith(OFFER.subscription);
    expect(text()).toContain("Withdrawal received");
    expect(text()).toContain("wd-reference-1");
    expect(text()).toContain("We emailed this acknowledgement");
    expect(container.querySelector("#withdraw")).toBeNull();
    expect(document.activeElement).toBe(container.querySelector("#withdrawn-title"));
  });

  it("links the withdrawal section of the Terms version the member agreed to", async () => {
    history.replaceState(null, "", "/billing");
    const agreed = "2026-10-30";
    vi.mocked(api.getBilling).mockResolvedValue({ ...WITHDRAWABLE, consent: { termsVersion: agreed, consentedAt: OFFER.startedAt } });
    await mount(null);
    expect(container.querySelector<HTMLAnchorElement>("details a")!.href).toBe(`${termsArchiveUrl(agreed)}#withdrawal`);
  });

  it("brings the withdrawal section into view once it renders, when the link named it", async () => {
    history.replaceState(null, "", "/billing");
    vi.mocked(api.getBilling).mockResolvedValue(WITHDRAWABLE);
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      await mount(null, { toWithdraw: true });
      expect(scrolled).toEqual([container.querySelector("#withdraw")]);
      expect(scrolled[0]).not.toBeNull();
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("explains what closing does to the plan before closing, then confirms it signed out", async () => {
    history.replaceState(null, "", "/account#sign-in");
    const { origin } = location;
    vi.mocked(api.getBilling).mockResolvedValue(WITHDRAWABLE);
    vi.mocked(api.closeAccount).mockResolvedValue(undefined);
    await mount(null);
    await click("Close account…");
    expect(container.querySelector("dialog")!.open).toBe(true);
    expect(document.activeElement).toBe(button("Keep my account"));
    for (const said of ["Your Founding plan ends now instead of on", "closing refunds that payment in full", "Closing does not withdraw", "cancel renewal in Manage billing"])
      expect(text()).toContain(said);
    expect(api.closeAccount).not.toHaveBeenCalled();
    vi.mocked(api.getSession).mockResolvedValue(null);
    await click("Close account");
    expect(api.closeAccount).toHaveBeenCalled();
    // It stays there, on this origin: a later read of the account, signed out, never moves it.
    for (const settle of [() => {}, () => window.dispatchEvent(new Event("focus"))]) {
      await act(async () => {
        settle();
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(heading()).toBe("Your account is closed");
      expect(location.pathname).toBe("/closed");
      expect(location.origin).toBe(origin);
    }
    for (const said of ["we refund that payment in full, including tax, to the original payment method", "Otherwise closing refunds nothing"])
      expect(text()).toContain(said);
  });

  it("says the closure on a reload of its page, and gives way to an account signed in", async () => {
    history.replaceState(null, "", "/closed");
    vi.mocked(api.getSession).mockResolvedValue(null);
    await mount(null);
    expect(heading()).toBe("Your account is closed");
    expect(location.pathname).toBe("/closed");
    expect(container.querySelector("form")).toBeNull();

    vi.mocked(api.getSession).mockResolvedValue(login());
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(heading()).toBe("Your account");
    expect(location.pathname).toBe("/account");
  });

  it("needs a recent login, and a plan it could read, to close", async () => {
    history.replaceState(null, "", "/account#sign-in");
    vi.mocked(api.getSession).mockResolvedValue(login(60 * 60 * 1000));
    vi.mocked(api.getBilling).mockResolvedValue(WITHDRAWABLE);
    await mount(null);
    expect(button("Close account…").disabled).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(container);
    vi.mocked(api.getSession).mockResolvedValue(login());
    vi.mocked(api.getBilling).mockRejectedValue(new Error("Billing is temporarily unavailable. Try again."));
    await mount(null);
    await click("Close account…");
    expect(button("Close account").disabled).toBe(true);
    expect(text()).toContain("Your plan could not load");
  });
});

describe("billing reads", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads closed billing from a 200's body, and any 5xx as an outage", async () => {
    const { getBilling, closeAccount } = await vi.importActual<typeof import("./api")>("./api");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ closed: true }));
    expect(await getBilling()).toBe("closed");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ message: CHECKOUT_CLOSED }, { status: 503 }));
    await expect(getBilling()).rejects.toThrow("Billing is temporarily unavailable");
    // A closure billing refuses shows the server's message.
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ message: "Email support." }, { status: 409 }));
    await expect(closeAccount()).rejects.toThrow("Email support.");
  });
});

describe("startCheckout", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads a 409 PRICE_CHANGED as a price change, and any other 409 as its message", async () => {
    const { startCheckout, PriceChangedError } = await vi.importActual<typeof import("./api")>("./api");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ message: PRICE_CHANGED }, { status: 409 }));
    await expect(startCheckout("founding", 50, null)).rejects.toBeInstanceOf(PriceChangedError);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ message: "Founding is closed." }, { status: 409 }));
    const closed = startCheckout("founding", 50, null);
    await expect(closed).rejects.toThrow("Founding is closed.");
    await expect(closed).rejects.not.toBeInstanceOf(PriceChangedError);
  });

  it("agrees to the current terms and to renewal, and leaves only for an https page", async () => {
    const { startCheckout } = await vi.importActual<typeof import("./api")>("./api");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ url: "javascript:alert(1)" }));
    await expect(startCheckout("yearly", 100, "settings-voice")).rejects.toThrow("Billing is temporarily unavailable");
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({
      plan: "yearly", ref: "settings-voice", terms: TERMS_VERSION, autoRenew: true, price: 100,
    });
  });
});
