/**
 * The founding card's live half: the open cohort and its seats left, and the
 * row of founders who chose to be shown.
 *
 * Read from the server, which reads the billing provider and holds the cache;
 * never derived here and never persisted. A count computed on the client is a
 * count a reader can edit, and a stored one outlives the cohort it describes
 * (docs/specs/pricing.md -> The Hosted page).
 *
 * Every failure — offline, 404 before the endpoint is deployed, a non-2xx, a
 * body that is not the shape below — drops the part it spoils, and the card
 * renders without it rather than showing an error. Without the open cohort,
 * the card shows the price this build prerendered, so a provider outage costs
 * the page nothing it sells.
 */
import { useEffect, useState } from "react";
import { FOUNDING_LADDER } from "./hosted-pricing";

/**
 * Where both come from, in one request: the site's Worker
 * (`website/public/_worker.js`) forwards it to the account Worker.
 */
export const COHORT_ENDPOINT = "/api/hosted/cohorts";

/** The most avatars the row draws; every other founder joins the `+N`. */
export const MAX_SHOWN_FOUNDERS = 40;

/** A founder who opted in at checkout. */
export type Founder = {
  /** The initials the founder chose, never a name. */
  name: string;
  /** A path on this origin, or absent: the row then draws the initials. */
  avatar?: string;
};

export type Founders = {
  /** Every founding buyer, shown or not. */
  total: number;
  shown: Founder[];
};

export type Cohort = {
  /** The open cohort, as its step on the founding ladder. */
  open: number | null;
  /** The open cohort's seats left. */
  seatsLeft: number | null;
  founders: Founders | null;
};

/** A whole, non-negative count, or nothing. */
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Only a path the Hosted origin serves. The server proxies each avatar so a
 * reader's browser never asks GitHub or Google about this page; a provider URL
 * reaching the client is a server bug, and drawing the initial keeps it from
 * becoming a leak.
 */
function sameOriginPath(value: unknown): string | undefined {
  // URL parsing removes these characters before resolving the authority.
  return typeof value === "string" && !/[\t\r\n]/.test(value) && /^\/(?![/\\])/.test(value) ? value : undefined;
}

function founder(value: unknown): Founder | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { name, avatar } = value as Record<string, unknown>;
  if (typeof name !== "string") return undefined;
  const initials = name.trim();
  // The server sends only initials; anything longer is no founder of ours, so no name is drawn.
  if (initials === "" || [...initials].length > 3) return undefined;
  const path = sameOriginPath(avatar);
  return path ? { name: initials, avatar: path } : { name: initials };
}

function founders(value: unknown): Founders | null {
  if (typeof value !== "object" || value === null) return null;
  const { total, shown } = value as Record<string, unknown>;
  const all = count(total);
  if (all === undefined || all === 0 || !Array.isArray(shown)) return null;
  const valid = shown
    .map(founder)
    .filter((f): f is Founder => f !== undefined)
    .slice(0, Math.min(MAX_SHOWN_FOUNDERS, all));
  return { total: all, shown: valid };
}

/** What the founding card shows before, or without, the endpoint's answer. */
export const NO_COHORT: Cohort = { open: null, seatsLeft: null, founders: null };

/** The open cohort, fetched once on mount. */
export function useCohort(): Cohort {
  const [cohort, setCohort] = useState(NO_COHORT);
  useEffect(() => {
    const controller = new AbortController();
    void fetchCohort(controller.signal).then(setCohort);
    return () => controller.abort();
  }, []);
  return cohort;
}

export async function fetchCohort(signal?: AbortSignal): Promise<Cohort> {
  try {
    const response = await fetch(COHORT_ENDPOINT, { signal, headers: { accept: "application/json" } });
    if (!response.ok) return NO_COHORT;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return NO_COHORT;
    const fields = body as Record<string, unknown>;
    const shown = founders(fields.founders);
    // Seats only with the cohort they belong to, whose price the card then shows.
    const open = count(fields.cohort);
    if (open === undefined || open >= FOUNDING_LADDER.length) return { ...NO_COHORT, founders: shown };
    return { open, seatsLeft: count(fields.seatsLeft) ?? null, founders: shown };
  } catch {
    return NO_COHORT;
  }
}
