// The "Emails" Storybook section: a representative of every email Dormouse
// sends, one stories file per audience, each rendered from the function its
// sender calls. A new billing notice fails to compile until
// `BillingNotices.stories.tsx` names its story; any other new email gets a story
// here in the same change. Stripe's own receipts are Stripe's, not ours.
import { useState } from "react";
import { expect, waitFor } from "storybook/test";

/** One email as its recipient's client gets it: the headers, the HTML in its
 * own document with no site style, and the plain-text part. */
export function EmailFrame({ from, to, replyTo, subject, html, text }: {
  from: string;
  to: readonly string[];
  replyTo?: string;
  subject: string;
  html?: string;
  text?: string;
}) {
  const [height, setHeight] = useState(0);
  const rows = [
    ["From", from],
    ["To", to.join(", ")],
    ...(replyTo ? [["Reply-To", replyTo]] : []),
    ["Subject", subject],
  ];
  return (
    <div style={{ background: "#fff", color: "#111", font: "14px/1.45 system-ui, sans-serif", maxWidth: 680 }}>
      <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "2px 12px", margin: 0, padding: 12, borderBottom: "1px solid #ccc" }}>
        {rows.map(([term, value]) => [
          <dt key={term} style={{ color: "#555" }}>{term}</dt>,
          <dd key={`${term}-value`} style={{ margin: 0, fontWeight: term === "Subject" ? 600 : 400 }}>{value}</dd>,
        ])}
      </dl>
      <iframe
        title={subject}
        sandbox="allow-same-origin"
        srcDoc={html}
        style={{ border: 0, display: "block", width: "100%", height }}
        onLoad={(event) => setHeight(event.currentTarget.contentDocument!.documentElement.scrollHeight)}
      />
      <pre style={{ margin: 0, padding: 12, borderTop: "1px solid #ccc", font: "12px/1.45 ui-monospace, monospace", whiteSpace: "pre-wrap" }}>{text}</pre>
    </div>
  );
}

/** Each email stories file spreads this and adds its title. */
export const emailMeta = {
  component: EmailFrame,
  parameters: { layout: "fullscreen" },
  // Argos captures once the HTML part has loaded and sized its frame.
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const iframe = canvasElement.querySelector("iframe")!;
    await waitFor(() => expect(iframe.clientHeight).toBeGreaterThan(0));
  },
} as const;
