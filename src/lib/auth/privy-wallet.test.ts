import { describe, expect, it } from "vitest";
import { signInWalletOf } from "./privy-wallet";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);

describe("signInWalletOf: the one wallet a Privy sign-in holds, for the server's session and the page's switch", () => {
  it("is the user's first verified wallet when it is an Ethereum one", () => {
    expect(signInWalletOf({ wallet: { address: A, chainType: "ethereum" }, linkedAccounts: [{ type: "wallet", chainType: "ethereum", address: B }] })).toBe(A);
    expect(signInWalletOf({ wallet: { address: A } })).toBe(A);
  });

  it("falls back to a linked Ethereum wallet, never a Solana one or another kind of account", () => {
    expect(
      signInWalletOf({
        wallet: { address: "So1ana1111111111111111111111111111111111111", chainType: "solana" },
        linkedAccounts: [
          { type: "email", address: "someone@example.com" },
          { type: "wallet", chainType: "solana", address: "So1ana1111111111111111111111111111111111111" },
          { type: "wallet", chainType: "ethereum", address: B },
        ],
      }),
    ).toBe(B);
  });

  it("says nothing when there is no Ethereum wallet yet", () => {
    expect(signInWalletOf(null)).toBeNull();
    expect(signInWalletOf({ linkedAccounts: [{ type: "google_oauth" }] })).toBeNull();
    expect(signInWalletOf({ wallet: { address: "0x123" } })).toBeNull();
  });
});
