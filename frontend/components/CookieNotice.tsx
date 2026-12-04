"use client";
import Link from "next/link";
import { useEffect, useState } from "react";

const KEY = "liqline-notice-ok";

/**
 * We only keep what the app needs to work (no tracking), so this is a notice, not a consent form.
 * If we ever add analytics or other optional cookies, this must become a real accept/decline choice.
 */
export function CookieNotice() {
  const [show, setShow] = useState(false);
  useEffect(() => setShow(localStorage.getItem(KEY) !== "1"), []);
  if (!show) return null;
  return (
    <div role="region" aria-label="Cookie notice" className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-2xl rounded-xl border-2 border-ink bg-white p-4 shadow-[6px_6px_0_0_#000] sm:flex sm:items-center sm:gap-4">
      <p className="text-sm">
        <b>No tracking cookies here.</b> We only keep your settings and your test wallet in this browser so the app works.{" "}
        <Link href="/privacy">Privacy details</Link>
      </p>
      <button className="btn mt-3 shrink-0 sm:mt-0" onClick={() => { localStorage.setItem(KEY, "1"); setShow(false); }}>OK</button>
    </div>
  );
}
