"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";

import { Button } from "@/components/sage/button";
import { short } from "@/lib/format";
import { LAUNCH_LINES, WALLET_NOT_LAUNCH, addressIn, b58encode, isSolanaAddress, launchClaimMessage } from "@/lib/verify/solana-claim";
import { WalletProblem, useSolanaWallets, walletAppLinks, type SolanaWallet } from "@/lib/wallet/solana-wallets";

/**
 * PROVE THE LAUNCH IS YOURS (2 Dec 2026). On a job that pays for a token launched on a Solana launchpad, the
 * person pastes their pool's address and signs one message with the Solana wallet they launched from. The
 * message names the pool, the wallet Sage pays and the job (`launchClaimMessage`), so the judge can check it
 * against the pool's creator on chain. Signing is free and moves nothing.
 *
 * ON A PHONE (3 Dec 2026) the wallet lives in its own app, and Google signs a person in only in their normal
 * browser, so the page cannot hold both. The person makes a link here, signs in the wallet's app
 * (`/sign/<token>`), and this page collects the signature by itself when they come back.
 */
export interface SignedLaunch {
  pool: string;
  wallet: string;
  signature: string;
}

/** The lines the answer carries for the judge (`parseLaunchEvidence` reads them back). */
export function launchLines(s: SignedLaunch): string {
  return [`${LAUNCH_LINES.pool} ${s.pool}`, `${LAUNCH_LINES.wallet} ${s.wallet}`, `${LAUNCH_LINES.signature} ${s.signature}`].join("\n");
}

/** A link made for the wallet's app: what it names, so a changed pool or a new sign-in drops it. */
interface Handoff {
  token: string;
  path: string;
  pool: string;
  payee: string;
}

export function SolanaLaunchClaim({
  payee,
  testId,
  missionIdHash,
  disabled,
  onChange,
  id,
}: {
  /** the wallet Sage pays; null until the person is signed in */
  payee: string | null;
  testId: string;
  /** the launch mission, which the wallet-app link is made for */
  missionIdHash: string;
  disabled?: boolean;
  onChange: (signed: SignedLaunch | null) => void;
  id: string;
}) {
  const [pool, setPool] = useState("");
  const [signed, setSigned] = useState<SignedLaunch | null>(null);
  // the payee the signature names: a person refused at the door signs in again with Google, and that is a new wallet
  const [signedFor, setSignedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [making, setMaking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fromApp, setFromApp] = useState(false);
  const { wallets, looked } = useSolanaWallets();
  // a pasted launch page or explorer link works as well as the bare address it carries
  const address = addressIn(pool) ?? pool.trim();
  const valid = isSolanaAddress(address);

  // a signature names one pool and one payee: change either and it no longer stands
  useEffect(() => {
    if (!signed) return;
    const otherPayee = !!payee && !!signedFor && payee.toLowerCase() !== signedFor.toLowerCase();
    if (signed.pool !== address || !payee || otherPayee) {
      setSigned(null);
      setSignedFor(null);
      setFromApp(false);
      onChange(null);
      if (otherPayee) setProblem("You're signed in with another account now, so sign again: the message names the wallet Sage pays.");
    }
  }, [address, payee, signed, signedFor, onChange]);

  // ...and so does a link made for the wallet's app
  useEffect(() => {
    if (handoff && (handoff.pool !== address || !payee || handoff.payee.toLowerCase() !== payee.toLowerCase())) setHandoff(null);
  }, [address, payee, handoff]);

  const accept = useCallback(
    (next: SignedLaunch, who: string) => {
      setSigned(next);
      setSignedFor(who);
      onChange(next);
    },
    [onChange],
  );

  const signHere = async (wallet: SolanaWallet) => {
    setProblem(null);
    if (!payee) {
      setProblem("Sign in first: the message names the wallet Sage pays.");
      return;
    }
    setBusy(true);
    try {
      const out = await wallet.sign(new TextEncoder().encode(launchClaimMessage(address, payee, testId)));
      if (!isSolanaAddress(out.wallet)) {
        setProblem("Your wallet didn't share its address. Unlock it and try again.");
        return;
      }
      if (out.wallet === address) {
        setProblem(WALLET_NOT_LAUNCH);
        return;
      }
      setFromApp(false);
      accept({ pool: address, wallet: out.wallet, signature: b58encode(out.signature) }, payee);
    } catch (e) {
      setProblem(e instanceof WalletProblem ? e.message : "The signature was cancelled. Nothing was sent.");
    } finally {
      setBusy(false);
    }
  };

  const makeLink = async () => {
    setProblem(null);
    if (!payee) {
      setProblem("Sign in first: the message names the wallet Sage pays.");
      return;
    }
    setMaking(true);
    try {
      const res = await fetch(`/api/t/${encodeURIComponent(testId)}/launch-sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mission: missionIdHash, pool: address }),
      });
      const json = (await res.json().catch(() => ({}))) as { token?: string; path?: string; error?: string };
      if (!res.ok || !json.token || !json.path) {
        setProblem(json.error ?? "Sage couldn't make the link. Try again.");
        return;
      }
      setCopied(false);
      setHandoff({ token: json.token, path: json.path, pool: address, payee });
    } catch {
      setProblem("Sage couldn't make the link. Check your connection and try again.");
    } finally {
      setMaking(false);
    }
  };

  // collect the signature: while a link is out, look now and then, and at once when the person comes back
  useEffect(() => {
    if (!handoff || signed) return;
    let live = true;
    const look = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/sign/${handoff.token}`, { cache: "no-store" });
        if (!live) return;
        if (res.status === 404) {
          setHandoff(null);
          setProblem("That link expired. Make a new one.");
          return;
        }
        const d = (await res.json()) as { wallet?: string; signature?: string };
        if (live && d.wallet && d.signature && isSolanaAddress(d.wallet)) {
          setFromApp(true);
          accept({ pool: handoff.pool, wallet: d.wallet, signature: d.signature }, handoff.payee);
          setHandoff(null);
        }
      } catch {
        /* look again in a moment */
      }
    };
    void look();
    const timer = setInterval(() => void look(), 2500);
    const back = () => void look();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [handoff, signed, accept]);

  const link = handoff && typeof window !== "undefined" ? new URL(handoff.path, window.location.origin).toString() : null;
  const copyLink = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setProblem(`Copy this link into your wallet's browser: ${link}`);
    }
  };
  const none = looked && wallets.length === 0;

  return (
    <div className="sg-t-q">
      <label htmlFor={id}>Your launch</label>
      <input
        id={id}
        className="sg-field"
        placeholder="Your launch's page link, or its pool address"
        value={pool}
        disabled={disabled || busy}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setPool(e.target.value)}
      />
      {pool.trim() && !valid ? <p className="sg-small sg-note-problem">That isn&apos;t a launch&apos;s link or a Solana address.</p> : null}
      {signed ? (
        <p className="sg-small">
          Signed by <span className="sg-mono sg-ink">{short(signed.wallet)}</span>
          {fromApp ? " in your wallet's app" : ""}. This proves the launch is yours.
        </p>
      ) : handoff && link ? (
        <div className="sg-t-handoff" role="group" aria-label="Sign in your wallet's app">
          <p className="sg-small">Open this link in your wallet&apos;s app and sign there. Then come back to this page: your signature appears here by itself.</p>
          <div className="sg-t-sign-row">
            {walletAppLinks(link, window.location.origin).map((l) => (
              <a key={l.name} className="sg-btn" data-variant="quiet" data-size="sm" href={l.href}>
                Open in {l.name}
              </a>
            ))}
            <Button variant="quiet" size="sm" onClick={() => void copyLink()}>
              {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />} {copied ? "Copied" : "Copy the link"}
            </Button>
          </div>
          <p className="sg-small sg-t-wait" aria-live="polite">
            <Loader2 size={14} className="sg-spin" aria-hidden /> Waiting for your signature. Another wallet: paste the link into its browser.
          </p>
        </div>
      ) : (
        <>
          <div className="sg-t-sign-row">
            {wallets.slice(0, 3).map((w) => (
              <Button key={w.name} variant="quiet" size="sm" disabled={disabled || busy || !valid} onClick={() => void signHere(w)}>
                {busy ? <Loader2 size={14} className="sg-spin" aria-hidden /> : null}
                {wallets.length === 1 ? "Sign with your Solana wallet" : `Sign with ${w.name}`}
              </Button>
            ))}
            <Button variant="quiet" size="sm" disabled={disabled || making || busy || !valid} onClick={() => void makeLink()}>
              {making ? <Loader2 size={14} className="sg-spin" aria-hidden /> : null}
              {wallets.length === 0 ? "Sign in your wallet's app" : "Wallet in another app?"}
            </Button>
          </div>
          <p className="sg-small">
            {none
              ? "No Solana wallet in this browser. Sage gives you a link to open in your wallet's app (Phantom, Solflare or any other), and you sign there. Signing is free and moves nothing."
              : "Your wallet shows one message naming this pool and the wallet Sage pays. Signing is free and moves nothing."}
          </p>
        </>
      )}
      {problem ? (
        <p className="sg-small sg-note-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
