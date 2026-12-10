---
name: rebake-vscode-page
description: Rebake the VS Code Marketplace and Open VSX listing (vscode-ext/README.md, its images, and the listing fields in vscode-ext/package.json) from the homepage. The listing is the homepage plus a written delta. Run it when the homepage's sections, copy, or demos change, and before a release, since a listing only changes when one is published.
user-invocable: true
---

You are rebaking the VS Code listing from the homepage. The homepage, `website/src/pages/Home.tsx`, is upstream: the listing says what the homepage says, in the homepage's order, plus the delta below. `docs/specs/website-docs.md` -> "Canonical product guide" owns the rule and the Marketplace's Markdown constraints; read it first.

A claim that is neither on the homepage nor in the delta does not belong in the listing. If the homepage is the one that is wrong, stop and say so: fix the homepage first, then rebake.

## 1. Bake the images

Start the site, then bake:

```bash
dor tool website        # inside Dormouse; otherwise `pnpm dev:website`
pnpm bake:guide         # every image, from http://localhost:5173/
pnpm bake:guide --only pocket
```

`website/scripts/bake-guide-images.mjs` screenshots the homepage's own demos into `vscode-ext/images/`, and records the phone's as a GIF, which takes `ffmpeg` and `gifsicle` on the PATH (`brew install ffmpeg gifsicle`). Its `SHOTS` table is the whole image delta: which demo, held in which pose or played through which loop, at what size. It draws nothing of its own, so a demo that changed on the homepage changes in the listing on the next bake.

Then look at every image it wrote, on a white background and on a dark one, and play the GIF. Check that:

- the terminals show their text, and no pane is still the blurred placeholder a demo shows while it loads;
- the video pane in `window.png` shows YouTube's poster, whose title is whatever the video is called today;
- `ports.png` has the dev server's context open on its port's destinations, `system browser` among them;
- `pocket.gif` plays the script once through, from the agent's empty prompt to leaving the README, and starts over without a jump;
- `pocket.gif` is near 1 MB: several times that means its frames stopped sharing what does not change.

When the homepage gains a demo, add a row to `SHOTS` for it. When a pose or a loop's end stops matching, fix it in `SHOTS`, never the demo for the bake's sake. `images/hero.jpg`, the logo card, is not baked: it is a drawn image.

## 2. Diff the homepage against the guide

Read `Home.tsx` section by section beside `vscode-ext/README.md`.

| Homepage section | Guide section | Image |
|---|---|---|
| The hero's tagline | The bold line and the paragraph under the title | `window.png`, linked to the intro video |
| Tmux with browsers, for VS Code and Standalone | Tmux with browsers | |
| Your laptop on your phone | Push notifications you can self-host | `pocket.gif`, linked to the Pocket playground |
| Terminals that know their ports | Terminals that know their ports | `ports.png`, linked to the playground |
| Pretty tools for you and your agents | Tools your agents build and improve | none yet: the homepage's Tool demo has no row in `SHOTS` |
| Select and copy-paste like you meant | Select and copy-paste like you meant | none yet: the homepage's copy-paste demo has no row in `SHOTS` |
| Get Dormouse | Getting started, and Standalone app | `hero.jpg`, linked to the download |

For each row, the guide makes the homepage's claims in the guide's own words. Where the homepage changed a claim, a name, or a number, change the guide to match. Where the homepage added a section, add the guide section and its row here, add it to the fence `checkGuideSections` reads in the spec, and bake its demo.

## 3. Apply the delta

What the guide says that the homepage does not, and why each is allowed:

- **Guide-only sections.** Alerts, Browsers for you (and your agents), Read the plan, see the running app, Keyboard shortcuts, Coding agents, Dormouse Hosted, and Links. A Marketplace visitor decides from this one page, so it carries the reference depth the homepage leaves to the docs. When the homepage gains a section for one of them, move it into the table above.
- **A VS Code reader.** The guide says "inside VS Code", names the Panel, the tab, and the commands in `vscode-ext/package.json`. The standalone app gets one section pointing at its download.
- **What the installed extension can reach.** Where the homepage offers Hosted or self-hosting as a choice, the guide says which one the released extension connects through, and that a self-hosted Relay takes a build from source.
- **Protocol and CLI detail.** Escape sequence numbers, `dor` commands, and `dormouse.yml` snippets belong here and not on the homepage.
- **Plain Markdown.** Every image is a Markdown image, baked wide enough to need no `width`, and wrapped in a link. Site links are absolute `https://dormouse.sh/...` URLs.

Keep each guide section's opening sentence about the reader's problem, as the homepage's are. Never copy the homepage's layout, its pre-launch notices, or anything staged that a release would not ship.

## 4. Review the listing fields

In `vscode-ext/package.json`:

- `description` opens with the homepage's features heading and tagline, in one sentence a search result can show whole.
- `displayName`, `categories`, and `galleryBanner` change only when the product's name, kind, or colors do.
- `keywords` holds at most 30, and gains the agents and nouns the homepage now names.

## 5. Check

```bash
pnpm lint:public-docs
pnpm --dir website test
pnpm test:checks
```

`pnpm lint:public-docs` fails on an image the guide does not use, a missing section, and a link the site does not serve.

## 6. Report

Say which images changed and why, which guide sections you changed to follow the homepage, and anything where the homepage and the guide still disagree. Do not commit unless asked.
