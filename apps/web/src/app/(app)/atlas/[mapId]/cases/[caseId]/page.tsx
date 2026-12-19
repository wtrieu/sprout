"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Markdown } from "@/components/Markdown";

type Clue = { nodeId: number; found: boolean; title: string | null; question: string };
type CaseData = {
  id: number;
  mapId: number;
  title: string;
  question: string;
  artifact: {
    url: string | null;
    thumbUrl: string | null;
    descUrl: string | null;
    caption: string | null;
    author: string | null;
    license: string | null;
  };
  clues: Clue[];
  cluesFound: number;
  filed: boolean;
  attempts: number;
  solution: { revealMd: string; why: string } | null;
};
type Filing = { question: string; choices: string[] };

/**
 * One case (M4b): the artifact at full size, the question, the clues (an
 * unread one is a rumor: its question, never its title), the filing form,
 * and the reveal after a correct filing. A miss says only "not quite".
 */
export default function CasePage() {
  const { mapId, caseId } = useParams<{ mapId: string; caseId: string }>();
  const [data, setData] = useState<CaseData | null>(null);
  const [filing, setFiling] = useState<Filing | null>(null);
  const [canFile, setCanFile] = useState(false);
  const [missing, setMissing] = useState(false);
  const [choice, setChoice] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [missed, setMissed] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/atlas/cases/${caseId}`);
    if (!res.ok) {
      setMissing(true);
      return;
    }
    const d = await res.json();
    setData(d.case);
    setFiling(d.filing);
    setCanFile(!!d.canFile);
  }, [caseId]);

  useEffect(() => {
    load();
  }, [load]);

  const file = async () => {
    if (choice === null) return;
    setBusy(true);
    setMissed(false);
    const res = await fetch(`/api/atlas/cases/${caseId}/file`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice }),
    });
    const d = await res.json().catch(() => null);
    setBusy(false);
    if (d?.correct) setData(d.case);
    else if (d) setMissed(true);
  };

  if (missing) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-8 text-sm text-neutral-400">
        No such case. <Link href={`/atlas/${mapId}/cases`} className="text-amber-400 hover:underline">All cases</Link>.
      </main>
    );
  }
  if (!data || !filing) return null;
  const { artifact } = data;
  const src = artifact.url ?? artifact.thumbUrl;
  const credit = [artifact.author, artifact.license, "Wikimedia Commons"].filter(Boolean).join(" · ");

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <p className="text-xs text-neutral-500">
        <Link href={`/atlas/${mapId}`} className="hover:text-neutral-300">Map</Link>
        <span className="mx-1.5">›</span>
        <Link href={`/atlas/${mapId}/cases`} className="hover:text-neutral-300">Cases</Link>
      </p>
      <h1 className="mt-1 text-2xl font-semibold">🔎 {data.title}</h1>

      {src && (
        <figure className="mt-4 overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950">
          {/* The artifact at full size: a hotlinked Commons file. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={artifact.caption ?? data.title} className="w-full" />
          <figcaption className="space-y-1 px-4 py-3">
            {artifact.caption && <p className="text-xs text-neutral-400">{artifact.caption}</p>}
            <p className="text-[11px] text-neutral-600">
              {artifact.descUrl ? (
                <a href={artifact.descUrl} target="_blank" rel="noreferrer" className="hover:text-neutral-400">
                  {credit}
                </a>
              ) : (
                credit
              )}
            </p>
          </figcaption>
        </figure>
      )}

      <p className="mt-6 text-lg text-neutral-100">{data.question}</p>

      <h2 className="mt-8 text-sm uppercase tracking-wide text-neutral-500">
        Clues · {data.cluesFound} of {data.clues.length} found
      </h2>
      <ul className="mt-3 space-y-2">
        {data.clues.map((c) => (
          <li key={c.nodeId}>
            <Link
              href={`/atlas/${mapId}/${c.nodeId}`}
              className="block rounded-lg border border-neutral-800 bg-neutral-950 p-3 hover:border-amber-500/50"
            >
              {c.found ? (
                <span className="text-sm text-neutral-200">✓ {c.title}</span>
              ) : (
                <span className="text-sm text-neutral-500" title="Unexplored. Open it to find out">
                  ? {c.question}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>

      {data.solution ? (
        <section className="mt-8 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
          <h2 className="text-sm font-medium text-amber-400">Case closed</h2>
          <div className="mt-2 text-sm text-neutral-200">
            <Markdown md={data.solution.revealMd} />
          </div>
          <p className="mt-3 text-sm text-neutral-400">{data.solution.why}</p>
        </section>
      ) : canFile ? (
        <section className="mt-8 rounded-xl border border-neutral-800 bg-neutral-950 p-4">
          <h2 className="text-sm font-medium text-neutral-200">File the case</h2>
          <p className="mt-1 text-sm text-neutral-300">{filing.question}</p>
          <div className="mt-3 space-y-2">
            {filing.choices.map((text, i) => (
              <label key={i} className="flex cursor-pointer items-start gap-2 text-sm text-neutral-300">
                <input type="radio" name="filing" checked={choice === i} onChange={() => setChoice(i)} className="mt-1" />
                {text}
              </label>
            ))}
          </div>
          <button
            disabled={busy || choice === null}
            onClick={file}
            className="mt-4 rounded-md bg-amber-500 px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-amber-400 disabled:opacity-50"
          >
            File it
          </button>
          {missed && <p className="mt-2 text-sm text-neutral-400">Not quite. File again whenever you like.</p>}
        </section>
      ) : (
        <p className="mt-8 text-sm text-neutral-500">Create a character on the atlas to file cases.</p>
      )}
    </main>
  );
}
