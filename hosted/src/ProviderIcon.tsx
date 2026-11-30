import { AppleLogoIcon, EnvelopeSimpleIcon, GithubLogoIcon } from "@phosphor-icons/react";
import type { Provider } from "./api";

// Google's and Microsoft's marks keep their own colours, which their brand
// guidelines require; the others take the text colour, so they hold in every theme.
const MARKS: Record<Provider | "email", React.JSX.Element> = {
  google: (
    <svg viewBox="0 0 256 262" width="18" height="18" aria-hidden="true">
      <path fill="#4285F4" d="M255.878 133.451c0-10.734-.871-18.567-2.756-26.69H130.55v48.448h71.947c-1.45 12.04-9.283 30.172-26.69 42.356l-.244 1.622 38.755 30.023 2.685.268c24.659-22.774 38.875-56.282 38.875-96.027" />
      <path fill="#34A853" d="M130.55 261.1c35.248 0 64.839-11.605 86.453-31.622l-41.196-31.913c-11.024 7.688-25.82 13.055-45.257 13.055-34.523 0-63.824-22.773-74.269-54.25l-1.531.13-40.298 31.187-.527 1.465C35.393 231.798 79.49 261.1 130.55 261.1" />
      <path fill="#FBBC05" d="M56.281 156.37c-2.756-8.123-4.351-16.827-4.351-25.82 0-8.994 1.595-17.697 4.206-25.82l-.073-1.73L15.26 71.312l-1.335.635C5.077 89.644 0 109.517 0 130.55s5.077 40.905 13.925 58.602l42.356-32.782" />
      <path fill="#EB4335" d="M130.55 50.479c24.514 0 41.05 10.589 50.479 19.438l36.844-35.974C195.245 12.91 165.798 0 130.55 0 79.49 0 35.393 29.301 13.925 71.947l42.211 32.783c10.59-31.477 39.891-54.251 74.414-54.251" />
    </svg>
  ),
  microsoft: (
    <svg viewBox="0 0 21 21" width="16" height="16" aria-hidden="true">
      <path fill="#f25022" d="M1 1h9v9H1z" />
      <path fill="#7fba00" d="M11 1h9v9h-9z" />
      <path fill="#00a4ef" d="M1 11h9v9H1z" />
      <path fill="#ffb900" d="M11 11h9v9h-9z" />
    </svg>
  ),
  github: <GithubLogoIcon size={20} weight="fill" aria-hidden="true" />,
  apple: <AppleLogoIcon size={20} weight="fill" aria-hidden="true" />,
  email: <EnvelopeSimpleIcon size={20} aria-hidden="true" />,
};

/** A sign-in method's mark, decorative beside its name. */
export function ProviderIcon({ provider, className = "" }: { provider: Provider | "email"; className?: string }) {
  return <span className={`inline-flex size-5 shrink-0 items-center justify-center ${className}`}>{MARKS[provider]}</span>;
}
