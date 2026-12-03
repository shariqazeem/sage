"use client";

import { useEffect, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { Loader2, Mail } from "lucide-react";

import { markSignInStarted, useSignInStatus } from "@/lib/auth/sign-in-resume";

/**
 * "Continue with email" (or Google, or X). Privy verifies the person; the server verifies Privy's token and
 * mints the same Sage session a wallet signature would.
 *
 * This button only STARTS the sign-in (3 Dec 2026). Google and X leave the page and come back by a full
 * reload, so the finishing (the embedded wallet, the exchange, its retries) lives in one watcher that never
 * unmounts (`FinishSignIn` in the Privy provider, `lib/auth/sign-in-resume.ts`). The button shows what it is
 * doing, and hands over to `onSignedIn` when a sign-in it started finishes on this page.
 */
/**
 * `methods` narrows Privy's window to those ways in (the X button passes ["twitter"]); left out, the
 * window offers everything the provider allows. `label` is the button's words, and `icon={false}`
 * drops the envelope for a door that is not an email.
 */
export function EmailSignIn({
  onSignedIn,
  label = "Continue with email",
  methods,
  icon = true,
}: {
  onSignedIn: () => void;
  label?: string;
  methods?: ("email" | "google" | "twitter")[];
  icon?: boolean;
}) {
  const { ready, authenticated, login, logout } = usePrivy();
  const status = useSignInStatus();
  const [err, setErr] = useState<string | null>(null);
  /*
    Did THIS visit establish the Privy session? Reusing one is right when an exchange failed a
    moment ago and the person clicks again: asking for a second emailed code there is rude. It is
    wrong when the session merely outlived a sign-out, because then a click signs the previous
    person back in without ever asking who they are. Only a session we started here is reused.
  */
  const startedHere = useRef(false);
  // the sign-ins and failures already counted when this button last started one: a later count is its answer
  const startedAt = useRef<{ signIns: number; failures: number } | null>(null);

  useEffect(() => {
    const mine = startedAt.current;
    if (!mine) return;
    if (status.signIns > mine.signIns) {
      startedAt.current = null;
      onSignedIn();
    } else if (status.failures > mine.failures) {
      startedAt.current = null;
      setErr(status.error);
    }
  }, [status.signIns, status.failures, status.error, onSignedIn]);

  const busy = status.phase === "finishing";

  const start = async () => {
    if (busy) return;
    setErr(null);
    if (authenticated && startedHere.current) {
      // a failed exchange moments ago: finish this session rather than asking for another code
      startedAt.current = { signIns: status.signIns, failures: status.failures };
      markSignInStarted({ kick: true });
      return;
    }
    if (authenticated) {
      // a session that outlived a sign-out: end it and ask properly, so the door can change hands. The mark is
      // written only after it has ended, so the session on its way out is never the one finished.
      await logout().catch(() => undefined);
    }
    startedHere.current = true;
    startedAt.current = { signIns: status.signIns, failures: status.failures };
    markSignInStarted();
    login(methods ? { loginMethods: methods } : undefined);
  };

  return (
    <div className="es-wrap">
      <button className="sage-btn sage-btn-primary es-btn" onClick={() => void start()} disabled={!ready || busy}>
        {busy ? <><Loader2 size={15} className="sg-spin" /> Signing you in…</> : <>{icon ? <Mail size={15} /> : null} {label}</>}
      </button>
      {err && <p className="ws-err es-err">{err}</p>}
    </div>
  );
}
