import { notFound } from "next/navigation";
import { isStaging } from "@/lib/staging/env";
import { ResetButton } from "@/components/staging/ResetButton";

// Rendered per request: whether this page exists is the server's env, and
// staging serves prod's build.
export const dynamic = "force-dynamic";

export default function StagingPage() {
  if (!isStaging()) notFound();
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Staging</h1>
      <p className="text-sm text-neutral-400">
        Test data only: a made-up household (Pip, 3) and the tester character. Background
        generation is off here. Reset at the start of each test run; see docs/muse-tester.md.
      </p>
      <ResetButton />
    </div>
  );
}
