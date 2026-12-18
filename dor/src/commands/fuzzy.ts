/**
 * The pickers' matcher (`docs/specs/dor-tool.md` -> Choosing a file): fzf's
 * v1 shape — find a subsequence, tighten it from the right, score it by the
 * boundaries it starts words on and the runs it keeps contiguous.
 */

export interface FuzzyMatch {
  score: number;
  /** Matched UTF-16 indices into the text, ascending. */
  positions: number[];
}

const MATCH = 16;
const GAP_START = -3;
const GAP_EXTENSION = -1;
const BOUNDARY_PATH = 10;
const BOUNDARY_WORD = 8;
const BOUNDARY_CAMEL = 7;
const CONSECUTIVE = 6;
/** A term matching wholly inside the basename outranks one spread over directories. */
const BASENAME = 12;

/** A query's whitespace-separated terms: an all-lowercase term matches
 *  case-insensitively, any uppercase makes it exact (smart case). */
interface Term { text: string; fold: boolean }

function compile(query: string): Term[] {
  return query.split(/\s+/).filter(Boolean).map(text => ({ text, fold: text === text.toLowerCase() }));
}

/** Every term must match; an empty query matches everything with score 0. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const positions: number[] = [];
  const score = matchTerms(compile(query), text, positions);
  return score === null ? null : { score, positions };
}

/** The score, filling `positions` when given; null when a term misses. */
function matchTerms(terms: readonly Term[], text: string, positions: number[] | null): number | null {
  let folded: string | undefined;
  const base = text.lastIndexOf('/') + 1;
  let score = 0;
  for (const term of terms) {
    if (term.fold && folded === undefined) {
      folded = text.toLowerCase();
      if (folded.length !== text.length) {
        // Keep UTF-16 offsets stable when lowercasing expands a character like İ.
        folded = '';
        for (let i = 0; i < text.length; i++) {
          const char = text[i].toLowerCase();
          folded += char.length === 1 ? char : text[i];
        }
      }
    }
    const haystack = term.fold ? folded! : text;
    const start = positions?.length ?? 0;
    const whole = matchRange(term.text, haystack, text, 0, positions);
    if (whole === null) return null;
    // A whole-path hit starting in the basename already has its earliest possible end.
    if (base === 0 || (positions && positions[start] >= base)) {
      score += whole + BASENAME;
      continue;
    }
    const baseHits = positions ? [] : null;
    const inBase = matchRange(term.text, haystack, text, base, baseHits);
    if (inBase !== null && inBase + BASENAME > whole) {
      score += inBase + BASENAME;
      if (baseHits && positions) positions.splice(start, positions.length - start, ...baseHits);
    } else score += whole;
  }
  if (positions && terms.length > 1) {
    const unique = [...new Set(positions)].sort((a, b) => a - b);
    positions.splice(0, positions.length, ...unique);
  }
  return score;
}

/** The tightest window in `haystack[from..]` holding `term` as a subsequence. */
function matchRange(term: string, haystack: string, text: string, from: number, positions: number[] | null): number | null {
  let end = from - 1;
  for (let k = 0; k < term.length; k++) {
    end = haystack.indexOf(term[k], end + 1);
    if (end < 0) return null;
  }
  // The forward match guarantees the remaining characters occur before the end.
  let start = end;
  for (let k = term.length - 2; k >= 0; k--) {
    do { start--; } while (haystack[start] !== term[k]);
  }
  let score = 0;
  let previous = -2;
  let runBonus = 0;
  for (let i = start, k = 0; i <= end && k < term.length; i++) {
    if (haystack[i] !== term[k]) continue;
    const bonus = boundaryBonus(text, i);
    if (previous === i - 1) runBonus = Math.max(runBonus, bonus, CONSECUTIVE);
    else {
      if (previous >= 0) score += GAP_START + GAP_EXTENSION * (i - previous - 2);
      runBonus = bonus;
    }
    score += MATCH + runBonus;
    positions?.push(i);
    previous = i;
    k++;
  }
  return score;
}

/** `setImmediate` where Node has it; the website playground's picker has only timers. */
const defer: (fn: () => void) => void = globalThis.setImmediate ?? ((fn) => { setTimeout(fn, 0); });

function boundaryBonus(text: string, i: number): number {
  if (i === 0) return BOUNDARY_PATH;
  const before = text.charCodeAt(i - 1);
  if (before === 47 /* / */ || before === 92 /* \ */) return BOUNDARY_PATH;
  if (before === 95 /* _ */ || before === 45 /* - */ || before === 46 /* . */ || before === 32) return BOUNDARY_WORD;
  const current = text.charCodeAt(i);
  const lowerOrDigit = (before >= 97 && before <= 122) || (before >= 48 && before <= 57);
  return lowerOrDigit && current >= 65 && current <= 90 ? BOUNDARY_CAMEL : 0;
}

interface Entry { index: number; score: number }

/** How long one ranking slice may hold the event loop. */
const SLICE_MS = 8;

/**
 * Ranks a growing list against a changing query a time slice at a time, so a
 * keystroke never waits on a large list. A query extending the last one
 * rescans only its matches so far plus what it had not reached. Best first;
 * ties prefer the shorter path, then the earlier item, so the order is total.
 * An empty query keeps the list order. It also holds the selection, by item,
 * so arriving results never move what the person chose.
 */
export class Ranker {
  private readonly items: string[] = [];
  private query = '';
  private terms: Term[] = [];
  /** Item indices the scan tests, or null for every item in order. */
  private queue: number[] | null = null;
  private next = 0;
  /** Sorted matches, and matches found since, merged when the order is read. */
  private ranked: Entry[] = [];
  private pending: Entry[] = [];
  /** The chosen entry; none follows the best match. */
  private selected: Entry | undefined;
  private scheduled = false;
  private disposed = false;

  constructor(private readonly onChange: () => void) {}

  /** Every item listed so far. */
  get size(): number { return this.items.length; }
  /** The items matching so far. */
  get count(): number { return this.terms.length ? this.ranked.length + this.pending.length : this.items.length; }
  /** Whether matches may still arrive for the items listed so far. */
  get scanning(): boolean { return this.terms.length > 0 && this.next < this.scanLength(); }

  /** Where the current query hits `text`, for a painted row; the scan skips
   *  positions, so only visible rows pay for them. */
  highlights(text: string): number[] {
    const positions: number[] = [];
    if (this.terms.length) matchTerms(this.terms, text, positions);
    return positions;
  }

  at(position: number): string | undefined {
    const index = this.indexAt(position);
    return index === undefined ? undefined : this.items[index];
  }

  /** Where the item ranked at `position` was added, counting from 0. */
  indexAt(position: number): number | undefined {
    if (!this.terms.length) return position < this.items.length ? position : undefined;
    this.settle();
    return this.ranked[position]?.index;
  }

  /** Where the selection ranks now: 0 when nothing is chosen. */
  get cursor(): number {
    if (!this.selected) return 0;
    if (!this.terms.length) return this.selected.index;
    this.settle();
    // The order is total, so the chosen entry's place is a binary search.
    let low = 0;
    let high = this.ranked.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.compare(this.ranked[middle], this.selected) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  select(position: number): void {
    if (!this.terms.length) {
      this.selected = position < this.items.length ? { index: position, score: 0 } : undefined;
      return;
    }
    this.settle();
    this.selected = this.ranked[position];
  }

  add(paths: readonly string[]): void {
    const start = this.items.length;
    for (const path of paths) this.items.push(path);
    if (this.queue) for (let i = start; i < this.items.length; i++) this.queue.push(i);
    if (this.terms.length) this.schedule();
    else this.onChange();
  }

  setQuery(query: string): void {
    // A longer query matches a subset of what the shorter one matched (smart
    // case included), so only those and the unscanned rest need testing.
    if (this.terms.length && query.startsWith(this.query)) {
      const queue = this.ranked.map(entry => entry.index);
      for (const entry of this.pending) queue.push(entry.index);
      const end = this.scanLength();
      for (let i = this.next; i < end; i++) queue.push(this.queue ? this.queue[i] : i);
      this.queue = queue;
    } else {
      this.queue = null;
    }
    this.query = query;
    this.terms = compile(query);
    this.next = 0;
    this.ranked = [];
    this.pending = [];
    this.selected = undefined;
    this.schedule();
  }

  /** One bounded slice now, so a frame drawn right away shows matches. */
  seed(): void {
    if (this.scanning) this.step(SLICE_MS);
  }

  /** Ranks everything listed so far, now: Enter opens what is best. */
  flush(): void {
    if (this.scanning) this.step(Infinity);
  }

  dispose(): void {
    this.disposed = true;
  }

  private scanLength(): number {
    return this.queue ? this.queue.length : this.items.length;
  }

  private schedule(): void {
    if (this.scheduled || this.disposed || !this.scanning) return;
    this.scheduled = true;
    defer(() => {
      this.scheduled = false;
      if (this.disposed) return;
      this.step(SLICE_MS);
      this.onChange();
      this.schedule();
    });
  }

  private step(sliceMs: number): void {
    if (!this.terms.length) return;
    const deadline = performance.now() + sliceMs;
    const end = this.scanLength();
    while (this.next < end) {
      const index = this.queue ? this.queue[this.next] : this.next;
      this.next++;
      const score = matchTerms(this.terms, this.items[index], null);
      if (score !== null) this.pending.push({ index, score });
      if ((this.next & 1023) === 0 && performance.now() > deadline) break;
    }
  }

  private settle(): void {
    if (!this.pending.length) return;
    const a = this.ranked;
    const b = this.pending.sort(this.compare);
    const out: Entry[] = new Array(a.length + b.length);
    let i = 0;
    let j = 0;
    let k = 0;
    while (i < a.length && j < b.length) out[k++] = this.compare(a[i], b[j]) <= 0 ? a[i++] : b[j++];
    while (i < a.length) out[k++] = a[i++];
    while (j < b.length) out[k++] = b[j++];
    this.ranked = out;
    this.pending = [];
  }

  private readonly compare = (a: Entry, b: Entry): number =>
    b.score - a.score || this.items[a.index].length - this.items[b.index].length || a.index - b.index;
}
