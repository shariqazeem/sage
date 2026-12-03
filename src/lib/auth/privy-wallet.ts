/**
 * THE WALLET A PRIVY SIGN-IN HOLDS, decided by one rule on the server and on the page (3 Dec 2026).
 *
 * The server trades a Privy token for a Sage session in this wallet (`resolvePrivyLogin`). The test page told a
 * person "your Google sign-in holds 0x…" from a different rule: the first wallet Privy's `useWallets()` listed,
 * which can be a browser extension's account. On the Scrip launch job a person clicked "Switch to 0x…" twice;
 * both trades succeeded and signed them in to the wallet they already had, so the page offered the same switch
 * again and nothing ever changed. The page now names the wallet the server would sign in, and nothing else.
 *
 * Privy's `user.wallet` is the user's first verified wallet (its own docs), on both sides, so reading it here and
 * there gives the same address. No imports: the server and a client component both read this.
 */
export interface PrivyUserWallets {
  wallet?: { address?: string | null; chainType?: string | null } | null;
  linkedAccounts?: ReadonlyArray<{ type?: string; chainType?: string; address?: string }> | null;
}

const EVM = /^0x[0-9a-fA-F]{40}$/;
const ethereum = (chainType: string | null | undefined) => chainType === "ethereum" || !chainType;

/** The Ethereum address a Sage session for this Privy user is made for: `user.wallet` first, then a linked one. */
export function signInWalletOf(user: PrivyUserWallets | null | undefined): string | null {
  const w = user?.wallet;
  if (w?.address && ethereum(w.chainType) && EVM.test(w.address)) return w.address;
  for (const a of user?.linkedAccounts ?? []) {
    if (a.type === "wallet" && ethereum(a.chainType) && a.address && EVM.test(a.address)) return a.address;
  }
  return null;
}
