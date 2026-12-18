"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

type CaseSummary = {
  id: number;
  title: string;
  question: string;
  artifact: { thumbUrl: string | null; caption: string | null };
  clues: unknown[];
  cluesFound: number;
  filed: boolean;
};

/** A map's cases (M4b): the open ones first, then the closed. */
export default function CasesPage() {
  const { mapId } = useParams<{ mapId: string }>();
  const [mapTitle, setMapTitle] = useState<string | null>(null);
  const [cases, setCases] = useState<CaseSummary[] | null>(null);

  useEffect(() => {
    fetch(`/api/atlas/maps/${mapId}/cases`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        setMapTitle(d?.map?.title ?? null);
        setCases(d?.cases ?? []);
      })
      .catch(() => setCases([]));
  }, [mapId]);

  const open = (cases ?? []).filter((c) => !c.filed);
  const closed = (cases ?? []).filter((c) => c.filed);

  const card = (c: CaseSummary) => (
    <li key={c.id}>
      <Link
        href={`/atlas/${mapId}/cases/${c.id}`}
        className={`flex gap-4 rounded-xl border p-3 transition hover:border-amber-500/50 ${
          c.filed ? "border-neutral-800 bg-neutral-950 opacity-70" : "border-amber-500/30 bg-neutral-950"
        }`}
      >
        {c.artifact.thumbUrl && (
          // Hotlinked Commons thumb, as on the node page.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.artifact.thumbUrl} alt={c.artifact.caption ?? c.title} className="h-20 w-20 shrink-0 rounded-md object-cover" />
        )}
        <div className="min-w-0">
          <p className="font-medium text-neutral-100">{c.title}</p>
          <p className="mt-0.5 text-sm text-neutral-400">{c.question}</p>
          <p className="mt-1 text-xs text-neutral-500">
            {c.filed ? "Closed" : `${c.cluesFound} of ${c.clues.length} clues found`}
          </p>
        </div>
      </Link>
    </li>
  );

  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <p className="text-xs text-neutral-500">
        <Link href="/atlas" className="hover:text-neutral-300">Atlas</Link>
        <span className="mx-1.5">›</span>
        <Link href={`/atlas/${mapId}`} className="hover:text-neutral-300">{mapTitle ?? "Map"}</Link>
      </p>
      <h1 className="mt-1 text-2xl font-semibold">Cases</h1>
      <p className="mt-1 text-sm text-neutral-400">
        A real artifact, a question about it, and clues on your map. A new case arrives with the weekly note.
      </p>
      {cases === null ? null : cases.length === 0 ? (
        <p className="mt-6 text-sm text-neutral-500">No cases yet.</p>
      ) : (
        <>
          {open.length > 0 && <ul className="mt-6 space-y-3">{open.map(card)}</ul>}
          {closed.length > 0 && (
            <>
              <h2 className="mt-8 text-sm uppercase tracking-wide text-neutral-500">Closed</h2>
              <ul className="mt-3 space-y-3">{closed.map(card)}</ul>
            </>
          )}
        </>
      )}
    </main>
  );
}
