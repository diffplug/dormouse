# Pricing

> - See `docs/specs/glossary.md` for Burrow / Client / Relay and Pane / Session vocabulary.
> - **Owns:** the plans, the founding ladder, what a plan grants, how a desktop proves membership, the managed-voice boundary, and the content contract of the Hosted page.
> - **Defers:** page chrome, rail, and link obligations to `docs/specs/website-docs.md` -> "Reference page chrome"; the Hosted Relay's accounts, enrollment, and entitlement, and managed voice's routes, to `docs/specs/hosted.md`; the cloud-hosted trust boundary to `docs/specs/security-remote.md` -> "Cloud-hosted mode"; alarm delivery to `docs/specs/alert.md` -> "Spoken alarms".
> - **Status:** the Hosted page publishes the plans and the FAQ, a desktop enrolls with Hosted for managed voice and the Hosted Relay, the account's subscription is the entitlement, and the buy buttons, the account pages that sell, and the founding card's live half are built; what remains is under [Future](#future).

## The Hosted page

**`/hosted` is canonical; `/pricing` 301-redirects to it.** The tool is free and open source, and Hosted is the optional service with a price, so pricing is a section of the Hosted page, never a page of its own.

**Settings is the front door.** A Hosted build turns on managed voice and the Hosted Relay there, and an account with no plan is linked to `#pricing` from Settings and the baseboard alarm buttons (`docs/specs/alert.md` -> "Settings dialog"); the Pocket playground tutorial lands on `/hosted#pricing`. `#pricing` (the plan cards, which each JSON-LD `Offer` url names) keeps resolving as a section id.

**Must give every non-navigation, non-policy link to the page a `?ref=` from `HOSTED_REFS`, one per link, ahead of its fragment, and strip it from the address bar on arrival**, so a copied link never carries it. `takeVisitRef` answers it, an unlisted value as `other`, and the page's pageview carries it (`docs/specs/website-docs.md` -> "Visit analytics"). Source of truth: `lib/src/lib/hosted-links.ts`; `takeVisitRef` in `website/src/lib/hosted-ref.ts`.

**Prices, inclusions, and the FAQ are prerendered text**, and the page emits `Product` / `Offer` JSON-LD carrying one `InStock` `Offer` per paid plan at its current price, so an assistant fetching the page can quote it.

**Every price on the site has one owner**, `lib/src/site/hosted-pricing.ts`; site code reads it rather than restating a number.

**Must describe both grants as live, never upcoming.**

### Plan cards

- **A buy button links to the account origin's `/checkout?plan=`, carrying the visit's `ref` and the reader's theme (`docs/specs/theme.md` -> "Where the user picks a theme").**
- **`/checkout` sells the one plan its link named**; a link naming none on sale shows every card.
- **Hosted's `/enroll` sells through the same cards to an account with no plan**, founding only as checkout sells it; a buy button opens checkout there. Stripe returns to `/billing`, so the buyer opens Dormouse's link again (`docs/specs/hosted.md` -> "Burrow enrollment").

### The founding card's live half

The open cohort, its seats left, and the founders row load after hydration from `/api/hosted/cohorts`, which the site's Worker forwards to the account Worker (`docs/specs/hosted.md` -> "Billing").

- **Count seats on the server** from the billing provider behind a cache of at most 60 seconds, never on the client and never stored. **Never show a count for a closed cohort.**
- **Show a founder only if they opted in, and only while their founding subscription holds**; the box starts unticked and the account can untick it. Every other founder counts toward the `+N` that ends the row, as does everyone past the row's cap.
- **Never show a founder's name**: only their picture, or their initials (at most 3 characters) when they have none or choose them.
- **Must serve avatars from this origin, never the OAuth provider**, so loading the page tells no provider about the reader. The client draws the initials for any avatar that is not a same-origin path after URL normalization, or that fails to load.
- **The page prerenders without the endpoint**: an unreachable endpoint, a non-2xx, or a malformed field drops only that field, never an error.
- **Must show the answer's open cohort's price on the founding card once it loads.** The prerendered price and the JSON-LD `Offer` are `FOUNDING_COHORTS_CLOSED`'s step, so a cohort closing reaches them only at the next deploy. **Never show seats without the answer's `cohort`**, so they never sit beside another cohort's price.

### Published prices

Prices in USD; DiffPlug adds or includes applicable tax by jurisdiction.

| Plan | Price | Cadence |
|---|---|---|
| Hosted monthly | $10 | monthly; the reference price |
| Hosted yearly | $100 | yearly; the list founding is read against |
| Founding | $50, rising $10 per closed cohort of 100 | yearly |

- **Never discount the monthly price**; every other price is read against it.
- **Yearly is two months free** against monthly ($100 against $120).
- **The step is $10 per cohort of 100, fixed**, and the ladder's last step is the one below list — reaching list closes founding.
- **Show the current price, the struck list price, and the seats left at that price — never the next step or how many cohorts remain.**

Source of truth: `Hosted` in `website/src/pages/Hosted.tsx`; `PlanCards` in `lib/src/site/PlanCards.tsx`; `fetchCohort` in `lib/src/site/hosted-cohorts.ts`; the `/pricing` rule in `website/public/_redirects`, pinned by `checkPricingRedirect` in `scripts/public-docs-lint.mjs`. `website/src/pages/Hosted.test.tsx` pins the page contract.

## Checkout and entitlement

- **Must use Stripe Billing, Stripe-hosted Checkout, and its customer portal through `@pgstencil/stripe`; DiffPlug is the seller and merchant of record**, responsible for refunds and applicable tax registration, collection, filing, and remittance; Stripe Tax calculates the tax. **Never receive or store full card numbers in Dormouse.** A founding lock is a per-cohort Price; cohort counts come from the billing provider's completed subscriptions.
- **The entitlement is the account's subscription, read on the server on every voice and Relay request** (`docs/specs/hosted.md` -> "Entitlement"). No licence, no offline verification, and no grace but a short renewal one (rationale); a lapsed member's voices fall back to the system voice and its Burrows to `not-entitled`.
- **Cohorts close by count, never by date**: completed purchases at the billing provider; a purchase ending within the 30-day refund window, as a full refund or finally reversed payment ends it, returns its seat to its cohort. **Never reopen the ladder at a lower step** once a cohort has closed. **When a cohort closes the price rises one step and the counter resets to 100**, and **founding closes only when the ladder reaches list**: founding means bought at launch pricing, and the Hosted Relay shipping does not close it.
- **Never sell founding to an account whose earlier founding subscription ended and kept its seat**, by cancelling, non-payment, or a refund past the window: a lapsed founder subscribes again at list. One ended within the 30-day refund window returned its seat, so its buyer may buy founding again. The rule reads the account: a closure deletes it, so a closed founder returning under a new account is not recognized. The restoration "Tiers" promises is made in Stripe, on the founder's own Price, never through checkout, which only sells the open cohort's.
- **Checkout honors the price it opened at.** Concurrent checkouts may oversell a cohort by a few seats; the overage is the customer's, and the next cohort still opens at a full 100.
- **A full refund or a finally reversed payment ends the subscription it paid for**, so the next request is refused. A partial refund or a billing correction, a refund the operator marks as one (`docs/specs/hosted.md` -> "Billing"), never ends it, and an open dispute only suspends it until it closes.
- **Must license one individual, including work use, with no device limit and no per-device charge**; enrollment's abuse ceiling is far above what a person owns (`docs/specs/hosted.md` -> "Burrow enrollment").
- **Checkout starts from a Hosted account**: `/checkout` on the account origin asks for sign-in first, so the subscription belongs to an account from its first event.
- **Must obtain affirmative agreement to the versioned terms and express consent to automatic renewal at the purchase action**, two unticked boxes, disclosing beside it the price and tax, the interval and renewal price, cancellation, the refund conditions, and the material limits: one individual including work use, no device limit, and managed voice's daily cap. Checkout refuses a Price other than the one shown and records the consent with it and with what it presented (`docs/specs/hosted.md` -> "Billing").
- **Must keep a durable confirmation at `/billing` while the plan is held**: the plan and price, renewal, the terms version agreed and when, how to cancel, and refunds; Stripe's receipt emails carry each payment.
- **Must email a durable confirmation to the billing email when a checkout completes**, which outlasts the plan: the seller, the plan, the price and interval, automatic renewal, the terms version agreed and when with a link to its text, how to cancel, the refund conditions, the material limits, and the EEA and UK withdrawal right, where to withdraw, and the model form (`docs/specs/hosted.md` -> "Billing notices").
- **Founding offers the founders-row opt-in, unticked, once bought**; the account can leave at any time.
- **Must support EEA and UK consumer withdrawal**; the voluntary guarantee is additional (rationale):
  - **Must disclose the statutory withdrawal right, where the online withdrawal is, the support path, and the model form at checkout and in the `/billing` confirmation.**
  - **Must offer an online withdrawal function on `/billing` throughout the statutory period, distinct from cancelling renewal**: it names the contract and where the acknowledgement goes, takes a confirmation, and gives a durable acknowledgement with the statement and its date and time, on the page and by email (rationale).
  - **Must end a withdrawn contract at once and refund every payment for it in full, tax included, within 14 days**, with no use deduction or waiver for immediate access. An unambiguous notice by email or post needs no account access; support records it (`hosted/README.md` -> "Withdrawal by email or post"), and it settles as an online withdrawal does.
- **Every plan auto-renews; a member may cancel any time, and access runs to period end.**
- **Must let a member cancel without account recovery**: in the customer portal, or by email to support when access is lost.
- **Must offer a full refund within 30 days of the first Hosted payment or any yearly renewal**, including collected tax, by email to support; monthly renewals, plan changes, and resubscriptions do not restart this voluntary first-payment guarantee. **Must preserve mandatory legal remedies.**
- **Must refund unused prepaid service, including corresponding collected tax, on permanent discontinuation or termination unrelated to customer breach**, and offer the same remedy for a material service reduction or rejected material terms change during a prepaid term; the 30-day window never limits it. Support computes it by hand and ends the plan, which a partial refund does not.
- **Must preserve a founder's lock through billing-provider migrations and failures caused by DiffPlug, allowing payment restoration**, by a subscription support creates on the locked Price.
- **A failed founding renewal keeps its lock while Stripe retries: its card retry window must reach 30 days** (rationale).
- **Must email renewal notices, annual reminders, and price-change notices with cancellation instructions to the billing email, each recorded before it is sent, inside California's, Illinois's, and New York's windows**; a price change applies only from a renewal its notice reached in time, never to a founding Price (`docs/specs/hosted.md` -> "Billing notices"; rationale).
- **Must email the customer when a payment dispute suspends the subscription and when it is restored**, preserving refund and dispute rights.
- **Closing an account cancels its subscription at once** (`docs/specs/hosted.md` -> "Account closure"). **Closing within 30 days of a subscription's first payment, or of a yearly renewal payment, refunds that payment in full.** **Must say before closing** that access ends now and renewal stops, which payment it refunds, that withdrawal stays open through support, and that cancelling renewal keeps access instead. **Must confirm the closure once done**, stating which payments it refunds, to where, that withdrawal stays open through support, and how to ask about a refund.

Source of truth: `withBilling`, `openCohort`, and `foundingLapsed` in `hosted/server/billing.ts`; `Checkout` in `hosted/src/Checkout.tsx`; `disclosure` in `hosted/server/disclosure.ts`; `PlanConfirmation` in `hosted/src/Plan.tsx`; `WithdrawalFunction` in `hosted/src/Withdrawal.tsx`; `closureTerms` in `hosted/src/Closure.tsx`; the support paths in `hosted/README.md` -> "Support runbooks"; `docs/specs/hosted.md` -> "Billing" owns the rest.

## Future

**Scope: hosted-sales** — what remains, in staged order:

1. **The checkout survey** ("Checkout").
2. **Managed voice for members**: one voice per Pane.
3. **Transfer** ("Transfer").

Team and enterprise tiers are never sold through this page. A free hosted tier is undecided — see [Open questions](#open-questions).

### Tiers

What each plan grants; [Published prices](#published-prices) is the ladder as the page prints it today.

- **Founding grants the Individual plan plus a founding badge**; monthly and yearly grant the plan alone.
- **Must lock the founding base yearly price in USD while the subscription remains active**, excluding applicable taxes.
- **List may rise while founding is open, and never falls.** Monthly and yearly move together the same day, so list is always a price someone can buy at; the ladder keeps climbing $10 per cohort toward the new list; every founder's lock and the struck price they were shown are unchanged.
- **Founding badges are cosmetic**: in-app and on the credits page, never a capability.

### The Individual plan

| Grant | At launch |
|---|---|
| Natural Voice for spoken alarms on every machine the member signs in on | live |
| A member default voice, chosen from a curated set | live |
| The Hosted Relay: enrollment of the member's Burrows, sealed push, Pocket without a tailnet | live |
| Founding badge | live for founding |

- **The plan never grants team or enterprise capability** — org accounts, SSO, SCIM, BYOT, audit export.
- **The Hosted Relay is part of the plan, never a second purchase.** The entitlement reads it from the Hosted account's subscription ("Checkout and entitlement"), so a member never signs up twice.
- **Nothing shipped free is ever gated**: the terminal, `dor`, browser panes, alerts with the system voice, the self-host Relay, and Pocket over a self-hosted Relay stay free, with no login.

### Checkout

The rest of "Checkout and entitlement":

- **The success page asks the four Van Westendorp questions**, optional and unsent until answered: too expensive to consider, too cheap to trust, expensive but would consider, a bargain. Their answers inform later list changes.

### Managed voice

What is built — the endpoint, what a request carries, the daily cap, and the fallback — is `docs/specs/hosted.md` -> "Managed voice" and `docs/specs/alert.md` -> "Managed voice"; the disclosure is `docs/specs/alert.md` -> "Settings dialog".

- **Must disclose before enabling managed voice that labels can come from program-supplied titles, command labels, or directory names and that secret filtering is heuristic**, not a guarantee of confidentiality. Connection metadata remains visible to the serving infrastructure.
- **One voice per Pane.** The member default applies everywhere; a per-Pane override is persisted with the pane's settings and follows the Session through minimize and restore. Doors and headers show nothing new.
- **Pocket speaks only in the foreground** — a web app cannot voice a background push — so the desktop is the primary voice sink. A native Pocket is out of scope here.

### Transfer

- **A subscription is personal and non-transferable.**

### Paid-launch requirements

Part of **hosted-sales**; these remain unimplemented launch gates, not claims about the current account service.

EEA/UK representative appointment is excluded from the internal release gate by operator decision; applicable legal obligations remain unchanged (rationale).

- **Must confirm that Stripe's receipt emails, the purchase email, and the `/billing` confirmation meet each sales territory's durable-confirmation rule**, before charging; consent at the purchase action is "Checkout and entitlement".
- **Must confirm the built notices ("Checkout and entitlement") meet each sales territory's rules beyond California's**, and provide any additional legally required notice or consent process (rationale).
- **Must send notices other than subscription notices to the account contact email, or show them at sign-in when none exists**, recording delivery or presentation before a notice period starts.
- **Must give at least 30 days' advance notice of discontinuation, material reductions, or material terms changes**, except urgent legal or security requirements; no retroactive terms changes for disputes. Nothing sends or records these; `hosted/README.md` -> "Notices the first time" is the by-hand path, which cannot reach an account without an email.
- **Must name the support owner and exercise each of `hosted/README.md` -> "Support runbooks", with a monitored `support@dormouse.sh` and collected post, before charging**: they are written against the code and Terms, not yet run on a release candidate.
- **Must verify the permitted sales territories and tax setup before accepting payment**, and confirm refund, cancellation, failed-payment, and founder-lock behavior against the published offer. Stripe Billing does not transfer the seller's tax obligations.
- **Must support worldwide sales only where lawful**; EEA and UK withdrawal is "Checkout and entitlement".
- **Must complete the EEA and UK provider privacy arrangements before launch**: execute applicable processor agreements, document provider transfer safeguards and assessments, and publish the applicable contacts and means to obtain the safeguards. **Never claim a transfer certification, contract, or representative that has not been verified** (rationale).
- **Must recheck ElevenLabs' training opt-out or contractual no-training protection and the applicable processing agreement before enabling paid voices**, and keep the public disclosure consistent with the verified practice. History deletion alone is not evidence of either protection (rationale).
- **Must have a paid ElevenLabs plan in place before the grant plan converts to Free**, watching `docs/specs/hosted.md` -> "Supplier plan" and a dated reminder of the grant's end, in time for the 30 days' notice above if it cannot be (rationale).
- **Must obtain acceptance of the managed-voice customer provisions before granting paid voice access**, archive the incorporated provider requirements with the accepted terms, preserve mandatory consumer rights, and relay relevant provider notices. **Must apply the terms' age and government-use restrictions to managed voices** and verify the permitted voice selection. **Must obtain ElevenLabs' written approval before marketing that names it**; the Terms and Privacy policy name it because the provider requirements and disclosure law need them to. Provider requirement changes follow the published notice, renewed-agreement, service-reduction, and refund process (rationale).
- **Must complete the privacy notice from verified practices before paid launch**: purposes and applicable legal bases, retention periods or criteria, survey linkage, provider roles, and applicable international-transfer safeguards; describe unshipped practices conditionally. **Must record actual publication and applicability dates.** **Must apply the replacement terms to new accounts on acceptance and to existing accounts on the notified date at least 30 days after notice**, unless expressly accepted sooner; obtain renewed agreement where required, preserve previous terms until then, and never backdate replacement to the revision date (rationale).

### Open questions

- A free hosted tier, no card. It is the only way a stock binary can try Pocket, since the shipped bundle reaches only `*.dormouse.sh` (`docs/specs/relay.md` -> "Relay origin").
- Whether members may bring their own ElevenLabs voice id beyond the curated set.
