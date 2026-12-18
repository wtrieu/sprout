"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

/**
 * True on the staging server (docs/muse-tester.md): its hostname, or its
 * local port. Decided in the browser because staging serves prod's build and
 * most pages are prerendered, so a server env read would be baked at build.
 */
export const isStagingLocation = (loc: { hostname: string; port: string }): boolean =>
  loc.hostname.startsWith("sprout-staging.") || loc.port === "3110";

/** A fixed corner tag, so every screenshot (scrolled or not) says which environment it came from. */
export function StagingBanner() {
  const [staging, setStaging] = useState(false);
  useEffect(() => setStaging(isStagingLocation(window.location)), []);
  if (!staging) return null;
  return (
    <div className="pointer-events-auto fixed bottom-2 left-2 z-50 rounded-md bg-fuchsia-700 px-3 py-1 text-xs font-semibold tracking-wide text-white shadow-lg">
      STAGING · test data ·{" "}
      <Link href="/staging" className="underline">
        reset
      </Link>
    </div>
  );
}
