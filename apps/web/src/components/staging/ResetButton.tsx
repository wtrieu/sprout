"use client";

import { useEffect, useState } from "react";

/** Restores the staging DB to the fixture (POST /api/staging/reset). */
export function ResetButton() {
  const [builtAt, setBuiltAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetch("/api/staging/reset")
      .then((r) => r.json())
      .then((d: { fixtureBuiltAt?: string | null }) => setBuiltAt(d.fixtureBuiltAt ?? null))
      .catch(() => setBuiltAt(null));
  }, []);

  const reset = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/staging/reset", { method: "POST" });
      const d = (await res.json()) as { error?: string; tables?: number; rows?: number };
      setResult(
        res.ok
          ? { ok: true, text: `Reset done: ${d.tables} tables, ${d.rows} rows restored.` }
          : { ok: false, text: d.error ?? `Reset failed (${res.status}).` },
      );
    } catch {
      setResult({ ok: false, text: "Reset failed: no response." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-neutral-800 p-4">
      <p className="text-sm text-neutral-300">
        Fixture built: {builtAt ? new Date(builtAt).toLocaleString() : "no fixture yet"}
      </p>
      <button
        type="button"
        onClick={reset}
        disabled={busy}
        className="rounded-md bg-fuchsia-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {busy ? "Resetting…" : "Reset test data"}
      </button>
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}>
          {result.text}
        </p>
      )}
    </div>
  );
}
