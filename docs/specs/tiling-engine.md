# Tiling Engine (Lath)

> - See [glossary.md](glossary.md) for the Surface model, the `Window ⊃ Workspace ⊃ Pane ⊃ Surface` hierarchy, and the Pane / Door / baseboard / passthrough vocabulary used here.
> - **Owns** the engine internals: the pure core under `lib/src/lib/lath/` (model, layout, ops, animator, hit-testing) plus the Wall binding with native motion and hierarchical DnD.
> - **Defers** the interaction model on top to [layout.md](layout.md): selection, focus, modes, session lifecycle.
> - Evidence behind the rules: [tiling-engine.rationale.md](tiling-engine.rationale.md).

## Principles and non-goals

Lath is a headless geometry engine: it owns the split tree, rects, animation targets, and drag hit-testing — nothing else (rationale).

- Every operation is `(tree, args) → result`: no listeners, no event emitters, no timing assumptions.
- **The core must never import DOM, React, or Three.js types** — tree, `layout()`, ops, hit-testing, sash geometry, and the animator are plain data in and out, so the planned Three.js adapter (the VR Window item in [remote-api.md](remote-api.md)'s staged remainder) reuses every one unchanged.
- **Never give Lath a concept of selection, focus, mode, or activation** — those stay in the Wall, and the binding emits no activation events and never calls `.focus()`.
- Non-goals: tab stacking, floating groups, popout windows, the mobile compositions (MobileWall does not tile), and building the Three.js adapter itself.

## Core model

`LathTree` is a nullable root of leaf or weighted split nodes: a `'row'` split lays children left→right, `'col'` top→bottom. Trees are immutable. Nodes are addressed by path (child indexes from the root), and **paths are ephemeral** — valid only until the next op, never persisted.

Invariants, enforced by every op and checked by `validate(tree)`:

- A split has ≥ 2 children and **never directly contains a same-direction split** — same-direction children flatten on construction, i3-style, so every ancestor boundary is a real, distinct drop scope.
- Weights within a split are finite, > 0, and sum to 1.
- Leaf ids are unique. `root: null` is the empty Wall, and **no add / split / insert op accepts one** — the Wall seeds it with `leafTree(id)`, and `restore` alone reinserts into it. The "always one pane visible" auto-spawn rule stays app-level.

**Zoom is never in the tree.** It is presentation state (`zoomedId` in the wall store), so the tree, every other rect, and all leaf DOM stay unchanged beneath a zoomed leaf.

Source of truth: `LathTree` / `validate` in `lib/src/lib/lath/model.ts`.

## Layout

`layout(tree, rect, opts)` is pure. Children plus gaps tile each split's span exactly in integer pixels — adjacent panes never seam or overlap. Weights are clamped against `minLeaf` at layout time, and **stored weights are never rewritten by layout**; a split whose minimums exceed its span degrades to min-proportional allocation, honoring minimums only when feasible.

**Every derived query must be called with the same `rect` + `opts` the caller renders with**, or its geometry diverges from the screen:

- `neighbors` — spatial navigation: candidates lie beyond or touch the leaf's edge; secondary-axis overlap preferred, then nearest edge-to-edge, tie-broken by smaller y, then x, then id.
- `autoEdge` — the split heuristic: laid-out rect wider than tall → `'right'`, else `'bottom'` (`'right'` for a missing leaf).
- `sashes`, `nodeRectAtPath` — divider and interior-node geometry.

Source of truth: `lib/src/lib/lath/layout.ts`.

## Operations

All ops are pure and synchronous and return `{ tree, ok }` plus op-specific fields. **On `ok: false` the returned `tree` is the input object**, on `ok: true` a fresh one, except a `move` that changes nothing (below) — so identity comparison detects a rejected op.

| Operation | Behavior |
|---|---|
| `split` | Insert a new leaf beside a reference, taking half its weight. |
| `remove` | Remove a leaf and return its restore token; siblings absorb its weight proportionally. |
| `replace` / `swap` | Change leaf identities atomically, preserving geometry. |
| `move` | Remove and reinsert atomically. Beside a single leaf the two split that leaf in half; beside a group the leaf carries its old weight, and back in its own split the siblings keep their proportions. A move that leaves the arrangement unchanged returns the input tree; a target that cannot be re-found after the removal rejects. |
| `resize` | Move the visible boundary, clamped against recursive minimums; every other child keeps its rect. Callers pass the drag-start tree and the cumulative delta. |
| `insert` | Insert beside an edge target. Default to halving the target leaf. |
| `restore` | Reinsert from a persisted token through the tiers in [Restore tokens (Doors)](#restore-tokens-doors). |

A `DropTarget` is a leaf swap or an edge at an ancestor path, optionally narrowed to a contiguous child range of that split. **Must normalize a range away in the committed tree**, so persistence keeps its version-1 shape.

Source of truth: `lib/src/lib/lath/ops.ts`.

## Hierarchical drag and drop

Drags use pointer events only, never HTML5 DnD, so CDP drives them. **Must hit-test each preview and the release against the store's live tree**, including commits React has not rendered, so a background `dor split` / `dor kill` mid-drag shows in the next preview.

`hitTest` returns the one drop a point would commit: its target, its preview rect, and its scope. The scope model:

- A leaf's middle third on each axis yields `swap` (internal drags only, never with itself); its outer thirds drop beside the leaf, splitting it in half, for a Door drop too.
- **A boundary line drops across everything it borders**: a gutter, or the wall's edge just past its top and sides, scopes to the outermost ancestor sharing it (rationale).
- **A slide along an edge widens the scope** to the smallest one spanning anchor to pointer: the leaf, a contiguous range of an ancestor's children laid along the line, or a whole ancestor sharing the line. Equal spans resolve to the innermost (rationale); leaving the line drops the anchor.
- **Must anchor a slide only where the pointer pauses on an edge drop**, never on the dragged pane's own rejected edge, so sweeping a header along the header row drops beside one pane at a time (rationale).
- **An edge drop previews where it lands in the current layout**, before the dragged pane's slot closes: a speculative `insert` sized as the commit would be, plus `layout`, never a heuristic zone (rationale). A swap previews both panes' slots. Rejected moves and beside-itself no-ops yield no drop.

A pane drag starts on a leaf's header, and **never while zoomed or during a sash drag**. The press has already run the header's click path, so a drag begins from passthrough on that pane (rationale). **Must follow only the pressing pointer**: another pointer's move, release, or cancellation never touches the drag. Drops surface as proposals the Wall commits: drag start moves selection onto the dragged pane, a candidate drop `move`s it, and a release below the wall minimizes it with its token. Escape, pointer cancellation, a real window blur (`docs/specs/layout.md` → Corner cases #2), or a release on nothing cancels, and a Door stays. **Must shield every `<iframe>` from the pointer during a pane, Door, sash, or Workspace tab drag**, so Tool and browser panes drag and resize like terminals (`shieldFrames` in `lib/src/lib/frame-shield.ts`). **Must delegate pane drops on the strip or another shown Wall to `docs/specs/layout.md` → Moving Surfaces between Workspaces** before local hit-testing.

A Door drag-out **never starts while zoomed** and yields no swap. **Insert at the hit-tested position only if the Door still belongs to this Wall at release.** Ignore the token.

Source of truth: `createDragController` in `lib/src/components/wall/lath-drag-controller.ts`.

## Restore tokens (Doors)

**Must persist `RestoreToken` as the Door's sole restore payload.** Its fields and capture rules live beside `remove` in `lib/src/lib/lath/ops.ts`; a token persisted before the sibling-subtree fields existed keeps the older leaf-neighbor behavior. `restore` applies three tiers from the Wall's reattach:

```mermaid
flowchart TD
  EM{"tree empty?"} -- yes --> ROOT["leaf becomes the root"]
  EM -- no --> T{"Door has a token?"}
  T -- yes --> EX{"fingerprinted context around siblingId?"}
  EX -- yes --> T1["exact: original index and weight"]
  EX -- no --> NB{"siblingId still a leaf?"}
  NB -- yes --> T2["neighbor: split beside it on the original edge"]
  NB -- no --> FB{"fallbackRef live?"}
  FB -- yes --> T3["fallback: split beside it via autoEdge"]
  FB -- no --> NO["ok: false"]
  T -- no --> AL["Wall: addLeaf beside the last leaf via autoEdge"]
  NO --> AL
```

- A two-child split's lone-leaf survivor keeps exact, at its weight, while it is the root or its parent crosses the token's edge; else neighbor. A root-leaf removal reaches only fallback.
- A survivor that is a split subtree keeps exact, so `A | (B over C)` restores beside the whole `B/C` column rather than inside it — including after that subtree flattened into its grandparent; a changed group degrades to neighbor.
- **Must reject malformed restore tokens without changing the tree.** **Must ignore a Door token naming another Surface.** Reattach fallback: [layout.md](layout.md#reattach-click-door-entermd-on-door-or-drag-out).
- **Must supply a live `fallbackRef` when the exact and neighbor tiers fail in a nonempty tree.**

Source of truth: `RestoreToken` / `restore` in `lib/src/lib/lath/ops.ts`.

## Parked leaves

A parked leaf is mounted by the adapter but absent from the split tree: its DOM survives while it lays out nothing, paints nothing, and takes no pointer input. It exists for Surfaces whose state lives in the DOM — an `<iframe>`'s document, a screencast canvas — where a plain remove turns reattach into a reload. A parked leaf still carries a token: parking decides whether DOM survives, the token where it lands.

- **Every minimize doors, whatever the Surface kind; only a park also keeps the DOM.** **Must park browser and Tool Surfaces** (`shouldParkOnMinimize`), unlike terminals, whose persistent xterm instance remounts without replay ([glossary.md → View](glossary.md#view)). Surfaces created minimized, or by `dor split` / `dor ensure` targeting another Door, are born Doors with no pane to detach.
- **Parking must be one commit**: an id absent from both the tree and the parked set for even one render unmounts the leaf and loses its DOM state, so every re-admitting op unparks in the same commit.
- **One `leafMeta` map holds every leaf the Wall owns**, laid out or Doored, so **no Door record carries a metadata copy that can go stale**: title and params writes reach a Doored leaf by the same path as a visible one, and every reader goes through `lath.getMeta(id)` (rationale).
- **A parked leaf keeps its last rect**, hidden, never zero-extent to its guest (rationale). **Must never let a parked leaf's page keep the keyboard** or select its Surface: focus landing there returns to whichever Wall holds the keyboard (rationale).
- **Parked is a visibility signal**, reaching the body as `PaneProps.parked` ([Pane props contract](#pane-props-contract)).
- **Never evict parked browser or Tool DOM to enforce a count limit** — retention is unbounded until reattach or Surface destruction (rationale). A hidden Workspace parks nothing (`docs/specs/layout.md` → Workspace lifecycle).

Source of truth: `minimizePane` in `lib/src/components/Wall.tsx`; `doorLeaf` in `lib/src/components/wall/lath-wall-store.ts`.

## The wall store and engine

**Must keep `lath-wall-store.ts` authoritative** for the tree, `leafMeta`, parked set and `zoomedId`. **Must commit each mutation atomically**, publishing one frozen snapshot with the new revision before synchronous notification. **Never commit or notify on rejection.** **Must preserve untouched fields by identity** for LathHost and sash cancellation. **Must share `LATH_LAYOUT_OPTS`** between store and adapter.

**Must create one `lath-wall-engine.ts` instance per mounted Wall**, never shared across Workspaces. **Must list only tree leaves in pre-order** through `listPanes()`. `getMeta(id)` also resolves Doored and parked leaves.

Source of truth: `lib/src/components/wall/lath-wall-store.ts`; `lib/src/components/wall/lath-wall-engine.ts`.

## The HTML adapter (LathHost)

An adapter owns exactly three things: mapping input into Wall coordinates, applying animator frames to its scene each tick, and hosting pane content. LathHost is the engine's only non-headless part.

- **Must never re-parent, reorder, or unmount a leaf's div within one Wall** except on a remove commit, and **must render leaf divs in sorted-by-id DOM order, never tree order** — moving DOM nodes blurs the xterm inside one and reloads a moved `<iframe>`.
- **Must resolve header, body, and whole-leaf overlay slots from `leafMeta` through one component registry.** Never branch separately on Surface kind. An unregistered key leaves its slot empty.
- A sash drag streams a `resize` preview and proposes one commit on release; Escape, pointer cancellation, a real window blur, or a concurrent tree or zoom change cancels it.

Source of truth: `LathHost` in `lib/src/components/wall/LathHost.tsx`.

## Animation

**Must derive presentation frames in the headless animator from committed layouts and the supplied `now`.** [layout.md → Animations](layout.md#animations) owns the user-visible behaviors.

- Layers are discrete, never interpolated; adapters map `LATH_LAYER_TILED`, `LATH_LAYER_DYING`, and `LATH_LAYER_ELEVATED` to renderer z-order.
- **A caller needing a rate must read `slope(t)` off the `Easing` `cubicBezier` returns (`LATH_EASING` for house motion)**, never differences of successive samples (rationale; [layout.md → Ring travel](layout.md#ring-travel) is the cautionary case).
- **Must retarget each surviving live leaf from its frame at the same instant**, unless snapping. A dying leaf continues its exit.
- **Must derive add/insert hints from the opposite placement edge, and reattach hints from the opposite token edge.**
- **Must prefer a parked leaf's held rect over an explicit enter hint, and an explicit hint over a derived one** (rationale).
- **Exit is two-phase**: the leaf fades in place with its DOM still mounted, then its removal commits and survivors tween into the space. A second kill of a dying leaf is a no-op, and a dying leaf takes no pointer input.
- Reduced motion is the same code path with zero duration (`motionIsInstant()`). **There is no CSS entrance/exit path.**

Source of truth: `createAnimator` in `lib/src/lib/lath/animator.ts`.

## Pane props contract

**Every pane body and header component takes plain `PaneProps` and never sees the engine**:

- Read: `PaneProps`, straight from `leafMeta`, parked leaves included.
- Write: `PaneWriteContext`, provided by the Wall over the store.
- Visibility: `parked` is the one non-meta prop, and absent means "not parked" — right for anything rendered outside LathHost. `useSurfaceVisibility(parked)` folds it with document visibility and the Wall's Workspace being visible (`docs/specs/layout.md` → "Workspaces"), so a backgrounded window, a hidden Workspace, and a minimized browser or Tool Surface all gate streaming while the session stays alive.
- Terminal sizing: `docs/specs/layout.md` → "Animations".

Source of truth: `lib/src/components/wall/pane-props.ts`; `PaneWriteContext` in `lib/src/components/wall/wall-context.tsx`.

## Persistence

The versioned Lath layout rides inside `PersistedSession`, written only in the native Lath format; the layout carries metadata for the tree's own leaves, and each Door persists as its own row. **A Tool's derived browser fields are stripped and a Tool still awaiting approval persists as a plain terminal** (`docs/specs/dor-tool.md` → Persistence and hosts). A parked document never survives a restart, only a minimize.

**The session read boundary validates the layout once**: `persistedLathLayout` returns it only when node shapes, tree invariants, and metadata for exactly its leaves are valid. **Both recovery paths then require the layout's leaf set to match the visible pane set**; an absent, rejected, or mismatched layout falls back to fresh panes, except that **a cold restore holding a visible Tool pane must synthesize a single-row layout from the pane projection instead**, dropping browser panes, so Tool identity and commands survive corrupt geometry (`lib/src/lib/session-restore.test.ts`).

Source of truth: `lathLayoutFromStore` in `lib/src/lib/lath/persistence.ts`; `persistedLathLayout` in `lib/src/lib/session-restore.ts`.
