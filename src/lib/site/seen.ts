import { pageKind } from "./site-visit";
import { VIA_KEY, cleanVia, readStored } from "./via";

/**
 * TELL SAGE A PAGE WAS OPENED (29 Nov 2026): the kind of page, the first-touch tag this browser keeps, and
 * the page it came from. Fire and forget: a lost beacon costs one count, never a page. The server counts a
 * visitor once per day per kind of page and keeps no address of anything (POST /api/seen).
 */
let last: string | null = null;

export function tellSageSeen(pathname: string): void {
  if (typeof window === "undefined") return;
  const page = pageKind(pathname);
  // moving between two pages of the same kind is the same count; the server would drop it anyway
  if (last === page) return;
  last = page;
  let via: string | undefined;
  try {
    // first touch: the tag this browser already keeps, else the one this very page arrived with
    via = readStored(window.localStorage.getItem(VIA_KEY), Date.now()) ?? cleanVia(new URLSearchParams(window.location.search).get("via")) ?? undefined;
  } catch {
    via = undefined;
  }
  const body = JSON.stringify({ page, via, ref: document.referrer || undefined });
  try {
    if (navigator.sendBeacon?.("/api/seen", new Blob([body], { type: "application/json" }))) return;
  } catch {
    /* fall through to fetch */
  }
  void fetch("/api/seen", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => undefined);
}
