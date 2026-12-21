import type { ReactNode } from "react";
import { tv } from "tailwind-variants";
import cargoDeps from "../data/dependencies-cargo.json";
import npmDeps from "../data/dependencies-npm.json";
import runtimeDeps from "../data/dependencies-runtime.json";
import DocsLayout from "../components/DocsLayout";
import {
  LINK_CLASS,
  MUTED_TEXT_CLASS,
  TABLE_CLASS,
  TABLE_HEAD_ROW_CLASS,
  TABLE_ROW_CLASS,
  WIDE_TABLE_WRAP_CLASS,
  TH_CLASS,
} from "dormouse-lib/site/docs-tokens";
import MarkdownDocument, { AnchoredHeading, type BlockNode } from "../components/MarkdownDocument";
import { securityColumnWeights } from "../components/security-columns";
import security from "../data/docs.security.json";
import { type MetaArgs } from "react-router";
import { type TocEntry } from "../lib/docs-pages";
import { siteMeta } from "../lib/site-meta";
import { sitePath } from "dormouse-lib/site/site-paths";

export function meta({ location }: MetaArgs) {
  return siteMeta(location.pathname, {
    title: "Supply chain — Dormouse",
    description:
      "Every dependency Dormouse ships, with its version, license, and author, generated from the lockfiles.",
  });
}

// Wrapped in `tv()` so the tables can compose it. The docs recipe, not the
// site's caramel: this page follows the reader's theme, where caramel drops
// below WCAG AA (lib/src/site/docs-tokens.ts).
const link = tv({ base: LINK_CLASS });

type PackageDependency = {
  name: string;
  /** Every release of this package under one license, oldest first. */
  versions: string[];
  license: string | null;
  author: string | null;
  homepage: string | null;
};

function DependencyName({ dep }: { dep: PackageDependency }) {
  if (!dep.homepage) return dep.name;

  return (
    <a
      href={dep.homepage}
      className={link()}
      target="_blank"
      rel="noopener noreferrer"
    >
      {dep.name}
    </a>
  );
}

/** `declaredName` differs from `name` only when a Cargo manifest renames the
 *  crate; every other source leaves it undefined. */
type DependencyRow = PackageDependency & { declaredName?: string };

function DependencyTable({
  nameLabel,
  deps,
}: {
  nameLabel: string;
  deps: readonly DependencyRow[];
}) {
  return (
    <div className={WIDE_TABLE_WRAP_CLASS}>
      {/* Fixed columns: under auto layout one long version or SPDX expression
          widened its column for every row and pushed Author out of view. */}
      <table className={`${TABLE_CLASS} min-w-[760px] table-fixed text-sm`}>
        <colgroup>
          <col className="w-[30%]" />
          <col className="w-[17%]" />
          <col className="w-[20%]" />
          <col className="w-[33%]" />
        </colgroup>
        <thead>
          <tr className={TABLE_HEAD_ROW_CLASS}>
            <th className={TH_CLASS}>{nameLabel}</th>
            <th className={TH_CLASS}>Version</th>
            <th className={TH_CLASS}>License</th>
            <th className={TH_CLASS}>Author</th>
          </tr>
        </thead>
        <tbody>
          {deps.map((dep) => (
            <tr key={`${dep.name}@${dep.versions[0]}`} className={TABLE_ROW_CLASS}>
              <td className="py-1.5 pr-4 break-words">
                <DependencyName dep={dep} />
                {dep.declaredName && dep.declaredName !== dep.name ? (
                  <div className={`font-mono text-xs ${MUTED_TEXT_CLASS}`}>{dep.declaredName}</div>
                ) : null}
              </td>
              <td className={`py-1.5 pr-4 font-mono ${MUTED_TEXT_CLASS}`}>
                {dep.versions.map((version) => {
                  // Build metadata (`+spec-1.1.0`) gets its own small line.
                  const [core, ...build] = version.split("+");
                  return (
                    <div key={version}>
                      {core}
                      {build.length > 0 ? <div className="text-xs break-all">+{build.join("+")}</div> : null}
                    </div>
                  );
                })}
              </td>
              {/* The cell already carries the muted colour, so an empty value
                  needs the fallback text and no wrapper of its own. */}
              <td className={`py-1.5 pr-4 ${MUTED_TEXT_CLASS}`}>{dep.license || "Unknown"}</td>
              <td className={`py-1.5 break-words ${MUTED_TEXT_CLASS}`}>{dep.author || "Unknown"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type SupplyChainSection = {
  /** Anchor the rail links, and the heading's id. */
  id: string;
  title: string;
  description: string;
  nameLabel: string;
  deps: readonly DependencyRow[];
};

type SupplyChainProduct = {
  /** Anchor the rail links, and the `<h2>`'s id. */
  id: string;
  title: string;
  description: ReactNode;
  /** The product's headline count in the summary row, and what it counts. */
  summary: { count: number; detail: string };
  sections: readonly SupplyChainSection[];
};

/**
 * The page's products and their inventory sections, in order, matching the
 * generator's sections (website/scripts/generate-deps.js).
 *
 * One owner for the heading a reader sees, the anchor it carries, and the
 * table under it, so the rail cannot name a section the page has renamed or
 * dropped. Anchors are spelled out rather than slugged from the title, so
 * rewording a heading does not silently break a link someone saved; the
 * Terminal's keep the ids they had before the page was split by product.
 */
const PRODUCTS: readonly SupplyChainProduct[] = [
  {
    id: "terminal",
    title: "Dormouse Terminal",
    description:
      "Every install: the VS Code extension or the Standalone app, and the dor CLI they put on each terminal's PATH.",
    summary: {
      count: npmDeps.terminal.length,
      detail: `npm packages, plus ${cargoDeps.direct.length + cargoDeps.transitive.length} Cargo crates and Node.js ${runtimeDeps[0].versions[0]}`,
    },
    sections: [
      {
        id: "bundled-runtime",
        title: "Bundled Runtime",
        description:
          "The Standalone app ships a bundled NodeJS, which bundles other components under their own licenses.\nThe VS Code extension bundles no runtime — it runs on the editor's own Electron Node.",
        nameLabel: "Package",
        deps: runtimeDeps,
      },
      {
        id: "npm-dependencies",
        title: "npm Dependencies",
        description:
          "Runtime npm packages used by the Standalone app, the VS Code extension, and the dor CLI, plus the bundled themes.",
        nameLabel: "Package",
        deps: npmDeps.terminal,
      },
      {
        id: "direct-cargo-dependencies",
        title: "Direct Cargo Dependencies",
        description:
          "Crates declared directly in standalone/src-tauri/Cargo.toml, including build and target-specific dependencies.",
        nameLabel: "Crate",
        deps: cargoDeps.direct,
      },
      {
        id: "transitive-cargo-dependencies",
        title: "Transitive Cargo Dependencies",
        description:
          "Every crate the direct dependencies pull into the locked Tauri build graph, including build-time and platform-specific crates that aren't all linked into the final binary.",
        nameLabel: "Package",
        deps: cargoDeps.transitive,
      },
    ],
  },
  {
    id: "builtin-tools",
    title: "Built-in Tools",
    description:
      "The built-in viewers and editors behind dor open — Monaco, the Markdown editor, and Mermaid diagrams. They ship with every install, inside the dor CLI, but their code runs only when you open a file or folder with a built-in Tool, in that Tool's frame, whose server hands out only what you opened: the file, the files an HTML or CSS document references in and below its folder, images in and below a Markdown document's folder, and a folder's entry names, never their contents.",
    summary: { count: npmDeps.builtinTools.length, detail: "npm packages" },
    sections: [
      {
        id: "builtin-tools-npm-dependencies",
        title: "npm Dependencies",
        description: "Runtime npm packages of the built-in Tools that the Terminal does not already use.",
        nameLabel: "Package",
        deps: npmDeps.builtinTools,
      },
    ],
  },
  {
    id: "relay",
    title: "Self-hosted Relay",
    description: (
      <>
        Installed only if you run your own Relay to pair a phone with your laptop, by the{" "}
        <a href={`${sitePath("/self-host")}#what-the-installer-does`} className={link()}>
          self-host runbook
        </a>
        .
      </>
    ),
    summary: { count: npmDeps.relay.length, detail: "npm packages" },
    sections: [
      {
        id: "relay-npm-dependencies",
        title: "npm Dependencies",
        description: "Runtime npm packages of the Relay that the sections above do not already list.",
        nameLabel: "Package",
        deps: npmDeps.relay,
      },
    ],
  },
  {
    id: "hosted",
    title: "Dormouse Hosted",
    description:
      "Only if you use Dormouse Hosted, and none of it is installed on your computer. relay.dormouse.sh serves Pocket to your phone — Pocket, which you may install to the Home Screen, keeps the phone's pairing keys — and its Worker routes your Hosted sessions. try.dormouse.sh serves the one-time connection page, and with the relay carries the one-time handshake. hosted.dormouse.sh serves your account page, voice.dormouse.sh runs Natural Voice, and a fifth Worker serves each Tool's frame origin under dormouseusercontent.com. All five Workers run on Cloudflare. Pocket and the one-time page are built from the Terminal's code, so their packages are listed under the Terminal. The Workers and the account page share one package, so this lists every package its runtime dependencies reach, which is more than any one Worker bundles, except optional add-ons such as test frameworks that a dependency supports but no Hosted code loads.",
    summary: { count: npmDeps.hosted.length, detail: "npm packages" },
    sections: [
      {
        id: "hosted-npm-dependencies",
        title: "npm Dependencies",
        description: "Runtime npm packages of Hosted's Workers, account page, Pocket, and the one-time page that the sections above do not already list.",
        nameLabel: "Package",
        deps: npmDeps.hosted,
      },
    ],
  },
];

/**
 * The security spec's rows and bullets for what reaches a user's machine,
 * rendered from `docs.security.json` rather than restated here, without the
 * feature tags this page has no feature table for
 * (docs/specs/website-docs.md -> `/security` spec).
 */
const CONTRACT = security.supplyChain;

/** The spec's subsections this page shows, each only while it has something to say. */
const CONTRACT_SECTIONS = [
  { id: "not-defended", text: "What is not defended", block: CONTRACT.notDefended },
  { id: "known-gaps", text: "Known gaps", block: CONTRACT.knownGaps },
].filter((section) => section.block.items.length > 0);

/** This page's table of contents, off the list that titles its inventory sections. */
export const SUPPLY_CHAIN_TOC: TocEntry[] = [
  {
    id: "guarantees",
    text: "Supply-chain guarantees",
    children: CONTRACT_SECTIONS.map(({ id, text }) => ({ id, text, children: [] })),
  },
  ...PRODUCTS.map((product) => ({
    id: product.id,
    text: product.title,
    // A product with one table needs no entry below its own.
    children: product.sections.length > 1
      ? product.sections.map((section) => ({ id: section.id, text: section.title, children: [] }))
      : [],
  })),
];

function DependencySection({ section }: { section: SupplyChainSection }) {
  return (
    <section className="mt-8">
      <div className="mb-4 flex flex-col gap-1 border-b border-[var(--color-text)]/10 pb-3 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="flex items-baseline gap-2">
            <AnchoredHeading id={section.id} depth={3} spacing="">{section.title}</AnchoredHeading>
            <div className={`font-mono text-md ${MUTED_TEXT_CLASS}`}>({section.deps.length})</div>
          </div>
          <p className={`text-sm whitespace-pre-line ${MUTED_TEXT_CLASS}`}>{section.description}</p>
        </div>
      </div>
      <DependencyTable nameLabel={section.nameLabel} deps={section.deps} />
    </section>
  );
}

function ProductSection({ product }: { product: SupplyChainProduct }) {
  return (
    <section>
      <AnchoredHeading id={product.id}>{product.title}</AnchoredHeading>
      <p className={`mb-2 ${MUTED_TEXT_CLASS}`}>{product.description}</p>
      {product.sections.map((section) => (
        <DependencySection key={section.id} section={section} />
      ))}
    </section>
  );
}

export default function SupplyChain() {
  return (
    <DocsLayout activePath="/supply-chain" toc={SUPPLY_CHAIN_TOC}>
      <AnchoredHeading id="guarantees">Supply-chain guarantees</AnchoredHeading>
      <p className={`mb-2 ${MUTED_TEXT_CLASS}`}>
        What reaches a machine, and how it gets there, is governed by these rows of the{" "}
        <a href={sitePath("/security")} className={link()}>
          security spec
        </a>
        , rendered from the same source the nightly audit reads. Each row names the spec
        that states the rule and what pins it on every build; the audit that checks all of
        them is described under{" "}
        <a href={`${sitePath("/security")}#how-the-guarantees-are-checked`} className={link()}>
          how the guarantees are checked
        </a>
        .
      </p>
      <MarkdownDocument blocks={[CONTRACT.guarantees as BlockNode]} columnWeights={securityColumnWeights} />
      {CONTRACT_SECTIONS.map(({ id, text, block }) => (
        <div key={id}>
          <AnchoredHeading id={id} depth={3}>
            {text}
          </AnchoredHeading>
          <MarkdownDocument blocks={[block as BlockNode]} />
        </div>
      ))}
      <p className={`mb-2 ${MUTED_TEXT_CLASS}`}>
        The inventory is split by product. Every install gets the Terminal and the built-in
        Tools; the Relay only if you host one yourself; Dormouse Hosted only if you use it. A
        package an earlier section already lists is not repeated.
      </p>

      <p className={`mb-2 ${MUTED_TEXT_CLASS}`}>
        Thank you to every author and contributor.
        Thanks also to{" "}
        <a
          href="https://github.com/reowens/ascii-splash"
          className={link()}
          target="_blank"
          rel="noopener noreferrer"
        >
          ascii-splash
        </a>{" "}
        and{" "}
        <a
          href="https://github.com/remix-run/react-router"
          className={link()}
          target="_blank"
          rel="noopener noreferrer"
        >
          react-router
        </a>{" "}
        and their transitive dependencies, which power this marketing site but don't ship in the app, so they're not listed below.
      </p>
      <div className="grid gap-3 border-y border-[var(--color-text)]/10 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {PRODUCTS.map(({ id, title, summary }) => (
          <div key={id}>
            <div className="font-mono text-2xl">{summary.count}</div>
            <div>{title}</div>
            <div className={MUTED_TEXT_CLASS}>{summary.detail}</div>
          </div>
        ))}
      </div>

      {PRODUCTS.map((product) => (
        <ProductSection key={product.id} product={product} />
      ))}
    </DocsLayout>
  );
}
