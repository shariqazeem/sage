import { useSyncExternalStore } from "react";

/**
 * FINISHING A SIGN-IN THAT LEFT THE PAGE (3 Dec 2026).
 *
 * Privy 3 sends Google (and X) sign-in through a full-page redirect, never a popup
 * (`window.location.assign`, read in its build). The page that asked is gone when Google sends the person
 * back, so whatever waited to finish Sage's half (trading Privy's token for Sage's session) waited in a page
 * that no longer existed. The person came back signed in to Privy and out of Sage, saw "Continue with
 * Google" again, and clicking it logged Privy out and went round. On the night of 2-3 Dec the server saw
 * people come back from Google two or three times in a row; some got out only by luck, some never did.
 * One was left signed in to Sage with an older wallet while Privy held his Google one, so the test page
 * refused to send his answer.
 *
 * So a click writes down that a sign-in is under way (`markSignInStarted`), and one watcher that never
 * unmounts (`FinishSignIn`, inside the Privy provider) finishes it wherever the person lands: back from
 * Google, or after closing the sheet half-way. It acts only on a sign-in the person started in this
 * browser in the last 15 minutes, never on a Privy session that merely exists.
 */

const KEY = "sage:signin";
export const SIGN_IN_FRESH_MS = 15 * 60_000;

export interface SignInStatus {
  phase: "idle" | "finishing" | "failed";
  error: string | null;
  /** how many sign-ins finished on this page: a button that started one hands over when this grows */
  signIns: number;
  /** how many have failed: a button that started one shows the reason when this grows */
  failures: number;
  /** asks the watcher to finish now, for a Privy session that is already there (no redirect to wait for) */
  kicks: number;
}

const IDLE: SignInStatus = { phase: "idle", error: null, signIns: 0, failures: 0, kicks: 0 };
let status: SignInStatus = IDLE;
const listeners = new Set<() => void>();

function publish(next: Partial<SignInStatus>): void {
  status = { ...status, ...next };
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Where the sign-in stands on this page, for the buttons and the watcher. */
export function useSignInStatus(): SignInStatus {
  return useSyncExternalStore(subscribe, () => status, () => IDLE);
}

/**
 * The person asked to sign in. Written to localStorage, which survives the trip to Google and back (and a
 * return that lands in another tab). `kick` asks the watcher to finish at once, for a Privy session that is
 * already open; it is never used after a logout, so a session on its way out is never the one finished.
 */
export function markSignInStarted(opts: { kick?: boolean } = {}, now: number = Date.now()): void {
  try {
    window.localStorage.setItem(KEY, String(now));
  } catch {
    /* storage refused (a private window): the in-page path still finishes */
  }
  if (opts.kick) publish({ kicks: status.kicks + 1 });
}

/** A sign-in the person started in the last 15 minutes and that has not finished or failed. */
export function signInPending(now: number = Date.now()): boolean {
  try {
    const at = Number(window.localStorage.getItem(KEY));
    return Number.isFinite(at) && at > 0 && now >= at && now - at < SIGN_IN_FRESH_MS;
  } catch {
    return false;
  }
}

export function clearSignIn(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* nothing kept, nothing to clear */
  }
}

/** What the exchange needs from Privy's hook. */
export interface PrivyHands {
  user: { wallet?: { address?: string } | null; linkedAccounts?: readonly { type: string; chainType?: string }[] } | null;
  createWallet: () => Promise<unknown>;
  getAccessToken: () => Promise<string | null>;
  logout: () => Promise<void>;
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Privy's token for Sage's session. The embedded wallet is made first if login did not make it, and the server
 * is asked again while it still waits for that wallet. (The first live attempt, 5 Sep 2026, sat on "Signing you
 * in" forever because the server never saw a wallet; this is that fix, moved here unchanged.)
 */
async function exchange(hands: PrivyHands, wait: (ms: number) => Promise<void>): Promise<void> {
  const u = hands.user;
  const hasEvm = !!u?.wallet?.address || (u?.linkedAccounts ?? []).some((a) => a.type === "wallet" && a.chainType === "ethereum");
  if (!hasEvm) {
    try {
      await hands.createWallet();
    } catch (e) {
      // "already has a wallet" is fine; anything else surfaces below when the server looks
      console.warn("[sign-in] createWallet:", e instanceof Error ? e.message : e);
    }
  }
  for (let i = 0; i < 8; i++) {
    const token = await hands.getAccessToken();
    if (!token) throw new Error("Your sign-in didn't come through. Try again.");
    const res = await fetch("/api/auth/privy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    const json = (await res.json().catch(() => ({}))) as { error?: string; retryable?: boolean };
    if (res.ok) return;
    if (!json.retryable) throw new Error(json.error ?? "Sign-in failed. Try again.");
    await wait(1500);
  }
  throw new Error("Your wallet is taking longer than usual to be made. Try again: nothing was lost.");
}

let running: Promise<boolean> | null = null;

/**
 * Finish the sign-in: one at a time on a page, however many callers ask. True once Sage's session is set. A
 * failure ends Privy's session too, so the next click starts clean and never reuses a half-made one.
 */
export function finishSignIn(hands: PrivyHands, wait: (ms: number) => Promise<void> = pause): Promise<boolean> {
  if (running) return running;
  running = (async () => {
    publish({ phase: "finishing", error: null });
    try {
      await exchange(hands, wait);
      clearSignIn();
      publish({ phase: "idle", error: null, signIns: status.signIns + 1 });
      return true;
    } catch (e) {
      clearSignIn();
      publish({ phase: "failed", error: e instanceof Error ? e.message : "Sign-in failed. Try again.", failures: status.failures + 1 });
      await hands.logout().catch(() => undefined);
      return false;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Did this page load on the way back from Privy's sign-in (Google, X)? Its own marks are in the address. */
export function backFromSignIn(search: string = typeof window === "undefined" ? "" : window.location.search): boolean {
  const q = new URLSearchParams(search);
  return !!q.get("privy_oauth_code") && !!q.get("privy_oauth_state");
}

/** Test seam: forget everything this module holds. */
export function __resetSignInForTest(): void {
  status = IDLE;
  running = null;
  listeners.clear();
  clearSignIn();
}
