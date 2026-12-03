import { describe, expect, it } from "vitest";

import { paidIntoYourWallet } from "./paid-into-wallet";

/** A paid person reads, on the Sage account page, that their pay is in their own wallet and how to open it. */

const ADDRESS = "0x89058ddaa95a0f09abc796550ceebe0a41238415";

describe("where a paid person's pay is", () => {
  it("names their own wallet, what it holds, and the button that opens it", () => {
    expect(paidIntoYourWallet({ address: ADDRESS, usd: 10 })).toBe(
      "Sage pays you into your own wallet, 0x8905…8415, not into this account. It holds $10.00. Open it from 8415 at the top of the page.",
    );
  });

  it("still says where the pay went when the balance can't be read", () => {
    const line = paidIntoYourWallet({ address: ADDRESS, usd: null });
    expect(line).toBe("Sage pays you into your own wallet, 0x8905…8415, not into this account. Open it from 8415 at the top of the page.");
    expect(line).not.toMatch(/\$/);
  });

  it("says plainly when the wallet holds nothing now (the person sent it on)", () => {
    expect(paidIntoYourWallet({ address: ADDRESS, usd: 0 })).toMatch(/It holds \$0\.00\./);
  });
});
