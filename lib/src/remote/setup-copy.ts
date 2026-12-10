/**
 * Copy that both ends of the setup ceremony have to agree on.
 *
 * The laptop's setup-code panel tells the user which control to tap in Pocket,
 * and Pocket labels that control — two surfaces in different bundles naming one
 * button. A literal on each side rots silently: renaming the button would leave
 * the laptop directing people to a control that no longer exists, and nothing
 * would fail. A React-free leaf both can import is the cheapest place for it;
 * `remote-lib-common` is the wrong home, being the wire contract rather than UI
 * copy.
 */

/**
 * The laptop's button that pairs a phone: it shows a setup code once this
 * machine is enrolled, and unfolds the enrollment before that.
 */
export const SETUP_BUTTON = 'Pair with Pocket';

/** The laptop's button for a one-time connection, the counterpart of {@link SETUP_BUTTON}. */
export const TRY_BUTTON = 'Try Pocket';

/** Where that button is, as the phone directs a person to it. */
export const SETUP_PATH = `Settings → Remote control → ${SETUP_BUTTON}`;

/**
 * Pocket's one way in, named for the thing the laptop is actually showing — the
 * setup code under {@link SETUP_PATH}.
 *
 * Mirrored in `scripts/pairing-walkthrough/steps.mjs`, a Node harness that
 * cannot import this file; pinned by `lib/src/lib/mirrored-constants.test.ts`.
 */
export const SCAN_LABEL = 'Scan a setup code';

/**
 * What a Burrow *is*, for the two screens that have to introduce the noun: the
 * laptop naming one, and the phone listing them. Defined in
 * `docs/specs/glossary.md` → Roles; this is its one user-facing wording, shared
 * for the same reason as {@link SCAN_LABEL} — two bundles, one fact, and a
 * paraphrase on either side rots without failing.
 */
export const BURROW_IS_AN_APP =
  'A Burrow is one Dormouse app — Standalone, or VS Code.';
