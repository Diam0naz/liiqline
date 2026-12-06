"use client";
/** If anything on the app page throws while drawing, show this instead of a blank page. */
import { useEffect } from "react";
import { friendlyError } from "@/lib/errors";

export default function AppError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <section className="card space-y-3">
      <h2 className="text-2xl">This page hit a problem</h2>
      <p className="text-sm text-muted">This is a display error: it sent nothing, and your wallet and shares are unchanged. {friendlyError(error)}</p>
      <div className="flex gap-2">
        <button className="btn" onClick={reset}>Try again</button>
        <button className="btn-ghost" onClick={() => window.location.reload()}>Reload the page</button>
      </div>
    </section>
  );
}
