"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/sage/button";
import { short } from "@/lib/format";
import { LAUNCH_LINES, addressIn, b58encode, isSolanaAddress, launchClaimMessage } from "@/lib/verify/solana-claim";

/**
 * PROVE THE LAUNCH IS YOURS (2 Dec 2026). On a job that pays for a token launched on a Solana launchpad, the
 * person pastes their pool's address and signs one message with the Solana wallet they launched from. The
 * message names the pool, the wallet Sage pays and the job (`launchClaimMessage`), so the judge can check it
 * against the pool's creator on chain. Signing is free and moves nothing.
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

type PublicKeyLike = { toString(): string };
type SolanaProvider = {
  connect: () => Promise<unknown>;
  signMessage: (message: Uint8Array, display?: string) => Promise<unknown>;
  publicKey?: PublicKeyLike | null;
};

/** Phantom, Solflare, Backpack, or any wallet that injects the common Solana provider. */
function solanaProvider(): SolanaProvider | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const pick = (v: unknown): SolanaProvider | null => {
    const p = v as Partial<SolanaProvider> | null | undefined;
    return p && typeof p.connect === "function" && typeof p.signMessage === "function" ? (p as SolanaProvider) : null;
  };
  const nested = (k: string) => (w[k] as Record<string, unknown> | undefined)?.solana;
  return pick(nested("phantom")) ?? pick(w.solflare) ?? pick(nested("backpack")) ?? pick(w.solana);
}

const keyOf = (v: unknown): string | null => {
  const k = (v as { publicKey?: PublicKeyLike | null } | null)?.publicKey;
  return k ? k.toString() : null;
};

const signatureOf = (v: unknown): Uint8Array | null => {
  if (v instanceof Uint8Array) return v;
  const s = (v as { signature?: unknown } | null)?.signature;
  return s instanceof Uint8Array ? s : null;
};

export function SolanaLaunchClaim({
  payee,
  testId,
  disabled,
  onChange,
  id,
}: {
  /** the wallet Sage pays; null until the person is signed in */
  payee: string | null;
  testId: string;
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
      onChange(null);
      if (otherPayee) setProblem("You're signed in with another account now, so sign again: the message names the wallet Sage pays.");
    }
  }, [address, payee, signed, signedFor, onChange]);

  const sign = async () => {
    setProblem(null);
    if (!payee) {
      setProblem("Sign in first: the message names the wallet Sage pays.");
      return;
    }
    const provider = solanaProvider();
    if (!provider) {
      setProblem("No Solana wallet in this browser. Open this page in your wallet's browser (Phantom, Solflare or Backpack) to sign.");
      return;
    }
    setBusy(true);
    try {
      const connected = await provider.connect();
      const wallet = keyOf(connected) ?? keyOf(provider);
      if (!wallet || !isSolanaAddress(wallet)) {
        setProblem("Your wallet didn't share its address. Unlock it and try again.");
        return;
      }
      const out = await provider.signMessage(new TextEncoder().encode(launchClaimMessage(address, payee, testId)), "utf8");
      const sig = signatureOf(out);
      if (!sig || sig.length !== 64) {
        setProblem("Your wallet didn't return a signature. Try again.");
        return;
      }
      const next = { pool: address, wallet, signature: b58encode(sig) };
      setSigned(next);
      setSignedFor(payee);
      onChange(next);
    } catch {
      setProblem("The signature was cancelled. Nothing was sent.");
    } finally {
      setBusy(false);
    }
  };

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
          Signed by <span className="sg-mono sg-ink">{short(signed.wallet)}</span>. This proves the launch is yours.
        </p>
      ) : (
        <>
          <Button variant="quiet" size="sm" disabled={disabled || busy || !valid} onClick={() => void sign()}>
            {busy ? <Loader2 size={14} className="sg-spin" aria-hidden /> : null}
            Sign with your Solana wallet
          </Button>
          <p className="sg-small">Your wallet shows one message naming this pool and the wallet Sage pays. Signing is free and moves nothing.</p>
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
