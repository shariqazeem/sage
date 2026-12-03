"use client";

import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { backFromSignIn, clearSignIn, finishSignIn, signInPending, useSignInStatus } from "@/lib/auth/sign-in-resume";
import { SIGNED_OUT_EVENT, refreshFounderSession } from "@/lib/auth/use-founder-session";
import { ARC_MAINNET_CHAIN_ID, DEFAULT_EVM_LAUNCH_CHAIN, GOAT_MAINNET_CHAIN_ID, viemChainFor } from "@/lib/deputy/networks";

/**
 * Wraps the app in Privy ONLY when a login app is configured; otherwise it renders children and the
 * email door simply does not appear. The accent, logo and light theme are Sage's own.
 */
/**
 * ENDS PRIVY'S SESSION WHEN SAGE'S ENDS. Sage's sign-out cleared its own cookies and nothing else,
 * so Privy stayed authenticated in the browser: the next "Continue with email" reused that session
 * and signed the SAME person straight back in, with no email and no code. Nobody could leave, and
 * nobody could switch accounts. This listens for the sign-out Sage broadcasts and logs Privy out
 * too. It lives here because Privy's hooks throw outside the provider.
 */
function EndPrivySessionOnSignOut() {
  const { ready, authenticated, logout } = usePrivy();
  useEffect(() => {
    const onSignedOut = () => {
      // a sign-in still marked as under way must not finish after the person left
      clearSignIn();
      if (ready && authenticated) void logout().catch(() => undefined);
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, [ready, authenticated, logout]);
  return null;
}

/**
 * FINISHES THE SIGN-IN WHEREVER THE PERSON LANDS (3 Dec 2026). Google and X come back by a full page load, so
 * the button that started the sign-in is gone; this never unmounts. It finishes only a sign-in the person
 * started here in the last 15 minutes (`signInPending`), and only when Privy's session ARRIVES (the page loads
 * with it, or it turns on) or a button asks (`kicks`): never on a re-render with a session that is merely
 * there, and never on one a button is ending. Back from Google, it says so while it works, and says why if it
 * fails.
 */
export function FinishSignIn() {
  const { ready, authenticated, user, createWallet, getAccessToken, logout } = usePrivy();
  const router = useRouter();
  const status = useSignInStatus();
  const seen = useRef<{ authenticated: boolean; kicks: number } | null>(null);
  // read after mount, never while rendering, so the server's markup and the first client render agree
  const [returning, setReturning] = useState(false);

  useEffect(() => {
    if (signInPending() && backFromSignIn()) setReturning(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const before = seen.current;
    seen.current = { authenticated, kicks: status.kicks };
    if (!authenticated) return;
    const arrived = !before || !before.authenticated;
    const kicked = !!before && before.kicks !== status.kicks;
    if ((!arrived && !kicked) || !signInPending()) return;
    void finishSignIn({ user, createWallet, getAccessToken, logout }).then(async (ok) => {
      if (!ok) return;
      setReturning(false);
      await refreshFounderSession();
      router.refresh();
    });
  }, [ready, authenticated, status.kicks, user, createWallet, getAccessToken, logout, router]);

  if (!returning) return null;
  if (status.phase === "finishing") {
    return (
      <div className="es-resume" role="status">
        <Loader2 size={15} className="sg-spin" aria-hidden /> Signing you in…
      </div>
    );
  }
  if (status.phase === "failed" && status.error) {
    return (
      <div className="es-resume" role="alert">
        <span>{status.error}</span>
        <button type="button" className="es-resume-close" onClick={() => setReturning(false)}>
          Close
        </button>
      </div>
    );
  }
  return null;
}

/**
 * SIGNING IN WITH X, behind a build-time flag. X has to be switched on in the Privy dashboard first
 * (the founder's step); until `NEXT_PUBLIC_LOGIN_X=1` is set, X is neither a login method nor a
 * button anywhere, so no door is offered that would fail.
 */
export const LOGIN_WITH_X = process.env.NEXT_PUBLIC_LOGIN_X === "1";

export function SagePrivyProvider({ appId, children }: { appId: string | null; children: React.ReactNode }) {
  if (!appId) return <>{children}</>;
  return (
    <PrivyProvider
      appId={appId}
      config={{
        // The email door is email (or Google), nothing else. A wallet signs in through the MetaMask door
        // (one signature, SIWE), so a wallet never has two ways in that could disagree (26 Oct 2026).
        loginMethods: LOGIN_WITH_X ? ["email", "google", "twitter"] : ["email", "google"],
        appearance: { theme: "light", accentColor: "#161b29", logo: "https://sagepays.xyz/icon.png", walletChainType: "ethereum-only" },
        embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
        // Metis is the network everything runs on, and where the embedded wallet starts. It signs what a
        // MetaMask signs (a plan payment, an advance's approval, a withdrawal), so it also knows the two
        // networks a person may still hold money on from before (GOAT paused, Arc closed): withdrawing
        // what is already there must work from an email sign-in exactly as it does from MetaMask.
        defaultChain: viemChainFor(DEFAULT_EVM_LAUNCH_CHAIN),
        supportedChains: [viemChainFor(DEFAULT_EVM_LAUNCH_CHAIN), viemChainFor(GOAT_MAINNET_CHAIN_ID), viemChainFor(ARC_MAINNET_CHAIN_ID)],
      }}
    >
      <EndPrivySessionOnSignOut />
      <FinishSignIn />
      {children}
    </PrivyProvider>
  );
}
