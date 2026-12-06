// The "Emails" Storybook section: a representative of every email Dormouse
// sends, one stories file per audience, each rendered from the function its
// sender calls. A new billing notice fails to compile until
// `BillingNotices.stories.tsx` names its story; any other new email gets a story
// here in the same change. Stripe's own receipts are Stripe's, not ours.
import { useState } from "react";
import { expect, waitFor } from "storybook/test";

/** One email as its recipient's client gets it: the headers, the HTML in its
 * own document with no site style, and the plain-text part. `remoteContent`
 * and `width` stand in for the client: one that blocks pictures and faces
 * until asked, and a phone's narrow column. */
export function EmailFrame({ from, to, replyTo, subject, html, text, remoteContent = "loaded", width = 680 }: {
  from: string;
  to: readonly string[];
  replyTo?: string;
  subject: string;
  html?: string;
  text?: string;
  remoteContent?: "loaded" | "blocked";
  width?: number;
}) {
  const [height, setHeight] = useState(0);
  const rows = [
    ["From", from],
    ["To", to.join(", ")],
    ...(replyTo ? [["Reply-To", replyTo]] : []),
    ["Subject", subject],
  ];
  return (
    <div data-email-frame style={{ background: "#fff", color: "#111", font: "14px/1.45 system-ui, sans-serif", maxWidth: width }}>
      <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "2px 12px", margin: 0, padding: 12, borderBottom: "1px solid #ccc" }}>
        {rows.map(([term, value]) => [
          <dt key={term} style={{ color: "#555" }}>{term}</dt>,
          <dd key={`${term}-value`} style={{ margin: 0, fontWeight: term === "Subject" ? 600 : 400 }}>{value}</dd>,
        ])}
      </dl>
      <iframe
        title={subject}
        sandbox="allow-same-origin"
        srcDoc={html && (remoteContent === "blocked" ? blocked(html) : local(html))}
        style={{ border: 0, display: "block", width: "100%", height }}
        onLoad={(event) => setHeight(event.currentTarget.contentDocument!.documentElement.scrollHeight)}
      />
      <pre style={{ margin: 0, padding: 12, borderTop: "1px solid #ccc", font: "12px/1.45 ui-monospace, monospace", whiteSpace: "pre-wrap" }}>{text}</pre>
    </div>
  );
}

/** The email's dormouse.sh assets, served by Storybook from `website/public/email/`
 * (`staticDirs` in `lib/.storybook/main.ts`), so a story never waits on the live site. */
const local = (html: string) => html.replaceAll("https://dormouse.sh/email/", "/email/");

/** The email as a client that loads nothing remote shows it: alt text for
 * pictures, system faces for type, no remote stylesheet. */
const blocked = (html: string) =>
  html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="img-src 'none'; font-src 'none'; style-src 'unsafe-inline'">`);

/** Each email stories file spreads this and adds its title. */
export const emailMeta = {
  component: EmailFrame,
  parameters: { layout: "fullscreen" },
  argTypes: {
    remoteContent: { control: "inline-radio", options: ["loaded", "blocked"] },
    width: { control: { type: "range", min: 320, max: 800, step: 10 } },
  },
  // Selfie captures once the HTML part has loaded (pictures included), sized its
  // frame, and set its faces.
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const iframe = canvasElement.querySelector("iframe")!;
    await waitFor(() => expect(iframe.clientHeight).toBeGreaterThan(0));
    await iframe.contentDocument!.fonts.ready;
  },
} as const;
