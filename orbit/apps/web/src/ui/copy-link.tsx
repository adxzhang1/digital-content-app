"use client";

import { useEffect, useState } from "react";

export function CopyLink({
  path,
  label,
  className,
}: {
  path: string;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const url = new URL(path, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("Copy this link", url);
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      className={className}
      aria-live="polite"
    >
      {copied ? "Copied!" : label}
    </button>
  );
}
