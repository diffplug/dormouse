import { useEffect, useRef, useState } from "react";
import { ShareIcon } from "@phosphor-icons/react";

interface ShareUrlButtonProps {
  path: string;
  title: string;
}

export function ShareUrlButton({ path, title }: ShareUrlButtonProps) {
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  async function handleShare() {
    const url = new URL(`${path}${window.location.search}${window.location.hash}`, window.location.origin).href;
    if (navigator.share) {
      try {
        await navigator.share({ url, title });
        return;
      } catch (err) {
        if ((err as DOMException)?.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } catch {
      window.prompt("Copy this URL to your phone:", url);
    }
  }

  return (
    <button
      type="button"
      onClick={handleShare}
      aria-label={`Share ${title}`}
      className="inline-flex items-center gap-1 align-[-0.2em] rounded text-[var(--color-text)]/90 transition-[scale,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:scale-120 hover:text-[var(--color-text)] motion-reduce:hover:scale-100"
    >
      <ShareIcon size={22} weight="bold" />
      {copied && <span className="text-sm">copied!</span>}
    </button>
  );
}
