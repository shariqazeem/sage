import { describe, expect, it } from "vitest";
import { LAUNCH_LINES, addressIn, b58decode, b58encode, isSolanaAddress, launchClaimMessage, parseLaunchEvidence } from "./solana-claim";

/** The browser signs with these and the judge checks with them, so both must read and write the same way. */

const POOL = "EqPEej85EGBPgBrRByfqEexYefru2r293ST5UR9Pp2hW";
const MINT = b58encode(new Uint8Array(32).fill(9));
const WALLET = b58encode(new Uint8Array(32).fill(7));

describe("base58", () => {
  it("round-trips, leading zeros included", () => {
    const text = new TextEncoder().encode("hello world");
    expect(b58encode(text)).toBe("StV1DL6CwTryKyV");
    // compared as plain arrays: jsdom's TextEncoder returns a Uint8Array from another realm
    expect(Array.from(b58decode("StV1DL6CwTryKyV") ?? [])).toEqual(Array.from(text));
    expect(b58encode(new Uint8Array([0, 0, 1]))).toBe("112");
    expect(Array.from(b58decode("112") ?? [])).toEqual([0, 0, 1]);
  });

  it("refuses what is not base58", () => {
    expect(b58decode("0OIl")).toBeNull();
    expect(b58decode("")).toBeNull();
  });
});

describe("isSolanaAddress", () => {
  it("is base58 of exactly 32 bytes", () => {
    expect(isSolanaAddress("dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN")).toBe(true);
    expect(isSolanaAddress(POOL)).toBe(true);
    expect(isSolanaAddress("0x0deF3d4124D0cd1708aEFfe6C1bC8182342A44D6")).toBe(false);
    expect(isSolanaAddress("StV1DL6CwTryKyV")).toBe(false);
  });
});

describe("the address in what a launcher pastes", () => {
  it("takes a bare address, a launch page link or an explorer link", () => {
    expect(addressIn(POOL)).toBe(POOL);
    expect(addressIn(`https://scrip.work/curve/${POOL}`)).toBe(POOL);
    expect(addressIn(`  https://solscan.io/account/${POOL}?cluster=mainnet  `)).toBe(POOL);
  });

  it("finds none in a link without one, and never a slice of a signature", () => {
    expect(addressIn("https://scrip.work/curve/launch")).toBeNull();
    expect(addressIn(b58encode(new Uint8Array(64).fill(200)))).toBeNull();
  });
});

describe("the claim message", () => {
  it("names the pool, the payee in lowercase and the job, one per line", () => {
    expect(launchClaimMessage(POOL, "0xAbCd000000000000000000000000000000000001", "t-1")).toBe(
      ["Sage: this launch is mine.", `Pool: ${POOL}`, "Pay: 0xabcd000000000000000000000000000000000001", "Test: t-1"].join("\n"),
    );
  });
});

describe("reading a launch answer", () => {
  it("reads the lines the test page writes, the stated pool first and the wallet left out", () => {
    const note = ["It's a token for my reading club.", "", `${LAUNCH_LINES.pool} ${POOL}`, `${LAUNCH_LINES.wallet} ${WALLET}`, `${LAUNCH_LINES.signature} ${"3".repeat(87)}`].join("\n");
    const ev = parseLaunchEvidence(`https://solscan.io/account/${POOL}`, note);
    expect(ev.addresses).toEqual([POOL]);
    expect(ev.wallet).toBe(WALLET);
    expect(ev.signature).toBe("3".repeat(87));
  });

  it("finds a pool or a token pasted anywhere, with no signature", () => {
    const ev = parseLaunchEvidence(null, `my token is ${MINT} and the pool is ${POOL}`);
    expect(ev.addresses).toEqual([MINT, POOL]);
    expect(ev.wallet).toBeNull();
    expect(ev.signature).toBeNull();
  });

  it("never takes a slice of a signature for an address", () => {
    const sig = b58encode(new Uint8Array(64).fill(200));
    const ev = parseLaunchEvidence(null, `${LAUNCH_LINES.signature} ${sig}\nsee ${sig}`);
    expect(ev.addresses).toEqual([]);
  });

  it("names nothing when there is nothing", () => {
    expect(parseLaunchEvidence(null, "I launched it, trust me").addresses).toEqual([]);
  });
});
