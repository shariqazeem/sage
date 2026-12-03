import { describe, expect, it, vi } from "vitest";
import { MIN_TRANSFER_LAMPORTS, launchLinks, transferBetween, type ChainTx, type LinkReader } from "./solana-links";

const A = "LaunchWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const B = "LaunchWalletBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const C = "LaunchWalletCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const SPAMMER = "SpamSenderSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS";
const SYSTEM = "11111111111111111111111111111111";

/** a plain transfer: `from` signs and pays `lamports` plus a fee to `to` */
const transfer = (signature: string, from: string, to: string, lamports: number): ChainTx => ({
  signature,
  blockTime: 1_759_000_000,
  keys: [from, to, SYSTEM],
  signers: 1,
  pre: [1_000_000_000, 5_000_000, 1],
  post: [1_000_000_000 - lamports - 5_000, 5_000_000 + lamports, 1],
});

describe("transferBetween: only a direct SOL move from one launch wallet to the other is a link", () => {
  it("reads either direction, with who paid whom", () => {
    expect(transferBetween(transfer("t1", A, B, 13_000_000), A, B)).toMatchObject({ from: A, to: B, lamports: 13_000_000 });
    expect(transferBetween(transfer("t2", B, A, 349_570_000), A, B)).toMatchObject({ from: B, to: A, lamports: 349_570_000 });
  });

  it("is not a spam airdrop that lands in both wallets and takes from neither", () => {
    const airdrop: ChainTx = { signature: "s", blockTime: null, keys: [SPAMMER, A, B, SYSTEM], signers: 1, pre: [9e9, 10, 10, 1], post: [9e9 - 5_002, 11, 11, 1] };
    expect(transferBetween(airdrop, A, B)).toBeNull();
  });

  it("is not dust, and not a move the paying side did not sign", () => {
    expect(transferBetween(transfer("d", A, B, MIN_TRANSFER_LAMPORTS - 1), A, B)).toBeNull();
    const unsigned: ChainTx = { ...transfer("u", A, B, 13_000_000), keys: [C, A, B, SYSTEM], signers: 1, pre: [5e9, 1e9, 5e6, 1], post: [5e9 - 5_000, 1e9 - 13_000_000, 5e6 + 13_000_000, 1] };
    expect(transferBetween(unsigned, A, B)).toBeNull();
  });

  it("is nothing when either wallet is absent or the two are one", () => {
    expect(transferBetween(transfer("x", A, C, 13_000_000), A, B)).toBeNull();
    expect(transferBetween(transfer("y", A, B, 13_000_000), A, A)).toBeNull();
  });
});

function chain(history: Record<string, string[]>, txs: ChainTx[]): LinkReader & { opened: string[] } {
  const bySig = new Map(txs.map((t) => [t.signature, t]));
  const opened: string[] = [];
  return {
    opened,
    signatures: vi.fn(async (a: string) => history[a] ?? []),
    transaction: vi.fn(async (s: string) => {
      opened.push(s);
      return bySig.get(s) ?? null;
    }),
  };
}

describe("launchLinks: the job's other launchers whose wallets paid this one's, read from shared transactions only", () => {
  it("finds the launcher this wallet paid, and opens only what the two share", async () => {
    const reader = chain(
      { [A]: ["own-1", "pay-B", "own-2"], [B]: ["b-1", "pay-B"], [C]: ["c-1", "c-2"] },
      [transfer("pay-B", A, B, 13_000_000), transfer("own-1", A, SYSTEM, 0)],
    );
    const links = await launchLinks(A, [{ creator: B, submissionId: "sub-b" }, { creator: C, submissionId: "sub-c" }], reader);
    expect(links).toEqual([{ other: { creator: B, submissionId: "sub-b" }, transfer: expect.objectContaining({ from: A, to: B, signature: "pay-B" }) }]);
    expect(reader.opened).toEqual(["pay-B"]);
  });

  it("says nothing for strangers, and asks nothing when there is nobody to compare", async () => {
    const reader = chain({ [A]: ["a-1"], [C]: ["c-1"] }, []);
    expect(await launchLinks(A, [{ creator: C, submissionId: "sub-c" }], reader)).toEqual([]);
    const none = chain({}, []);
    expect(await launchLinks(A, [{ creator: A, submissionId: "own" }], none)).toEqual([]);
    expect(none.signatures).not.toHaveBeenCalled();
  });

  it("throws when Solana cannot be read: an unread chain is not a clean one", async () => {
    const down: LinkReader = { signatures: async () => Promise.reject(new Error("solana rpc 503")), transaction: async () => null };
    await expect(launchLinks(A, [{ creator: B, submissionId: "sub-b" }], down)).rejects.toThrow("503");
  });
});
