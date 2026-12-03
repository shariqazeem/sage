"use client";

import { useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";

import { Button } from "@/components/sage/button";
import { short } from "@/lib/format";
import { b58encode } from "@/lib/verify/solana-claim";
import { WalletProblem, useSolanaWallets, walletAppLinks, type SolanaWallet } from "@/lib/wallet/solana-wallets";

/**
 * SIGN FOR YOUR LAUNCH, IN THE WALLET'S OWN APP (3 Dec 2026). Opened from the test page's link inside a phone
 * wallet's browser: it says what the signature claims, asks the wallet to sign that exact message, and hands the
 * signature to Sage, where the test page collects it. Nobody signs in here: the link already names the wallet
 * Sage pays, and the answer is checked exactly as one signed on the test page.
 */
export function SignLaunch({
  token,
  pool,
  payee,
  test,
  message,
  signedBy,
}: {
  token: string;
  pool: string;
  payee: string;
  test: string | null;
  message: string;
  /** the wallet that already signed on this link, if one has */
  signedBy: string | null;
}) {
  const { wallets, looked } = useSolanaWallets();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(signedBy);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const sign = async (wallet: SolanaWallet) => {
    setProblem(null);
    setBusy(wallet.name);
    try {
      const out = await wallet.sign(new TextEncoder().encode(message));
      const res = await fetch(`/api/sign/${token}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: out.wallet, signature: b58encode(out.signature) }),
      });
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setProblem(d.error ?? "Sage couldn't take the signature. Try again.");
        return;
      }
      setDone(out.wallet);
    } catch (e) {
      setProblem(e instanceof WalletProblem ? e.message : "The signature was cancelled. Nothing was sent.");
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setProblem(`Copy this page's address into your wallet's browser: ${window.location.href}`);
    }
  };

  if (done) {
    return (
      <section className="sg-sign-card">
        <h1 className="sg-sign-title">Signed</h1>
        <p className="sg-sign-lead">
          Signed by <span className="sg-mono sg-ink">{short(done)}</span>. Go back to the test page in your browser: your signature is there now, and you
          can send your answer.
        </p>
      </section>
    );
  }

  return (
    <section className="sg-sign-card">
      <h1 className="sg-sign-title">Sign for your launch</h1>
      <p className="sg-sign-lead">This proves you launched it. Signing is free and moves nothing.</p>
      <dl className="sg-sign-facts">
        {test ? (
          <>
            <dt>Test</dt>
            <dd>{test}</dd>
          </>
        ) : null}
        <dt>Your launch</dt>
        <dd className="sg-mono">{short(pool)}</dd>
        <dt>Sage pays</dt>
        <dd>
          <span className="sg-mono">{short(payee)}</span> on Metis
        </dd>
      </dl>
      {wallets.length > 0 ? (
        <div className="sg-sign-actions">
          {wallets.slice(0, 3).map((w) => (
            <Button key={w.name} wide disabled={!!busy} onClick={() => void sign(w)}>
              {busy === w.name ? <Loader2 size={16} className="sg-spin" aria-hidden /> : null}
              {wallets.length === 1 ? "Sign with your wallet" : `Sign with ${w.name}`}
            </Button>
          ))}
          <p className="sg-small">Use the account you launched the token from.</p>
        </div>
      ) : looked ? (
        <div className="sg-sign-actions">
          <p className="sg-sign-lead">There&apos;s no Solana wallet in this browser. Open this page in your wallet&apos;s app.</p>
          {walletAppLinks(window.location.href, window.location.origin).map((l) => (
            <a key={l.name} className="sg-btn" data-variant="quiet" data-wide="true" href={l.href}>
              Open in {l.name}
            </a>
          ))}
          <Button variant="quiet" wide onClick={() => void copy()}>
            {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? "Copied" : "Copy this page's link"}
          </Button>
        </div>
      ) : (
        <p className="sg-small sg-t-wait">
          <Loader2 size={14} className="sg-spin" aria-hidden /> Looking for your wallet
        </p>
      )}
      <details className="sg-sign-message">
        <summary>The message you sign</summary>
        <pre className="sg-mono">{message}</pre>
      </details>
      {problem ? (
        <p className="sg-small sg-note-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
