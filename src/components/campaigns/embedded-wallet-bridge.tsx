"use client";

import { useEffect } from "react";
import { usePrivy, useWallets } from "@privy-io/react-auth";
import { createWalletClient, custom, type WalletClient } from "viem";
import { signInWalletOf } from "@/lib/auth/privy-wallet";

/**
 * THE WALLET AN EMAIL SIGN-IN HOLDS, made usable where the board needs a signer.
 *
 * A worker who signed in with an email has a Privy embedded wallet and a Sage session bound to it —
 * but the board only knew the injected provider (MetaMask et al.), so an email session read as
 * signed OUT and the one control that pays ("submit") never appeared. The evidence claim is signed
 * by the wallet that gets paid (EIP-712), so the embedded wallet must be able to sign, not merely
 * be known. This component mounts only when the login app is configured (Privy's hooks throw
 * outside their provider), reads the embedded wallet, and hands the card an address plus a viem
 * client over Privy's own EIP-1193 provider. Nothing else about the injected path changes.
 */
export interface EmbeddedWallet {
  address: `0x${string}`;
  /**
   * A viem wallet client over the embedded wallet's provider — for typed-data signatures.
   *
   * Pass the chain the claim is stamped with. A wallet refuses `eth_signTypedData_v4` when the
   * message's chainId is not the one it is sitting on, and a campaign's claim carries the
   * CAMPAIGN's chain, which is often not wherever the wallet last was. The switch is attempted
   * and never fatal: a provider that does not care about the mismatch still signs.
   */
  getWalletClient: (chainId?: number) => Promise<WalletClient | null>;
  /** how this browser signed in to hold it, as a person reads it ("Google sign-in"), when Privy says */
  via?: string;
}

export function EmbeddedWalletBridge({ onChange }: { onChange: (w: EmbeddedWallet | null) => void }) {
  const { ready, authenticated, user } = usePrivy();
  const via = user?.google ? "Google sign-in" : user?.twitter ? "X sign-in" : user?.email ? "email sign-in" : undefined;
  const { wallets } = useWallets();
  useEffect(() => {
    if (!ready || !authenticated) {
      onChange(null);
      return;
    }
    // THE WALLET THE SERVER SIGNS THIS PERSON IN WITH (`signInWalletOf`, one rule on both sides), never whichever
    // connected wallet is listed first: an extension's account is not what the sign-in holds, and naming it sent
    // a person round "Switch to 0x…" forever (3 Dec 2026). With no wallet on the user yet, the embedded one.
    const named = signInWalletOf(user);
    const embeddedOne = wallets.find((x) => x.walletClientType === "privy");
    const address = (named ?? embeddedOne?.address ?? null) as `0x${string}` | null;
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
      onChange(null);
      return;
    }
    // the connected wallet that can sign for it; until it has loaded, the card waits rather than signing with another
    const w = wallets.find((x) => x.address.toLowerCase() === address.toLowerCase());
    onChange({
      address,
      via,
      getWalletClient: async (chainId?: number) => {
        if (!w) return null;
        try {
          if (chainId != null) await w.switchChain(chainId).catch(() => {});
          const provider = await w.getEthereumProvider();
          return createWalletClient({ account: address, transport: custom(provider) });
        } catch {
          return null;
        }
      },
    });
  }, [ready, authenticated, wallets, onChange, via]);
  return null;
}
