import { describe, expect, it } from "vitest";

import { inAppBrowser, solanaWalletsFrom, walletAppLinks, type StdWallet } from "./solana-wallets";

/** Where a launcher's wallet is, and when the page is inside an app's own browser (where Google refuses). */

const IPHONE_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const IPHONE_SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1";
const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const ANDROID_WEBVIEW = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36";
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

describe("an app's own browser", () => {
  it("is a wallet's when a phone page has a wallet injected, which a phone's own browser never has", () => {
    expect(inAppBrowser(IPHONE_APP, { phantom: { solana: {} } })).toBe("wallet");
    expect(inAppBrowser(ANDROID_WEBVIEW, { solflare: {} })).toBe("wallet");
    expect(inAppBrowser(IPHONE_SAFARI, { ethereum: {} })).toBe("wallet");
  });

  it("is another app's in X's or Instagram's browser, an Android web view, or an iPhone view without Safari's mark", () => {
    expect(inAppBrowser(`${IPHONE_APP} Twitter for iPhone/10.48`, {})).toBe("app");
    expect(inAppBrowser(`${IPHONE_SAFARI} Instagram 300.0`, {})).toBe("app");
    expect(inAppBrowser(ANDROID_WEBVIEW, {})).toBe("app");
    expect(inAppBrowser(IPHONE_APP, {})).toBe("app");
  });

  it("is none in a phone's real browsers, in Brave with its built-in wallet, and on a computer with a wallet extension", () => {
    expect(inAppBrowser(IPHONE_SAFARI, {})).toBeNull();
    expect(inAppBrowser(IPHONE_CHROME, {})).toBeNull();
    expect(inAppBrowser(ANDROID_CHROME, {})).toBeNull();
    expect(inAppBrowser(ANDROID_CHROME, { solana: {}, navigator: { brave: {} } })).toBeNull();
    expect(inAppBrowser(MAC_CHROME, { phantom: { solana: {} } })).toBeNull();
  });
});

describe("a wallet's own app", () => {
  it("opens a page through Phantom's and Solflare's documented browse links", () => {
    const page = "https://sagepays.xyz/sign/tok_abc";
    expect(walletAppLinks(page, "https://sagepays.xyz")).toEqual([
      { name: "Phantom", href: "https://phantom.com/ul/browse/https%3A%2F%2Fsagepays.xyz%2Fsign%2Ftok_abc?ref=https%3A%2F%2Fsagepays.xyz" },
      { name: "Solflare", href: "https://solflare.com/ul/v1/browse/https%3A%2F%2Fsagepays.xyz%2Fsign%2Ftok_abc?ref=https%3A%2F%2Fsagepays.xyz" },
    ]);
  });
});

describe("the wallets in this browser", () => {
  const std = (name: string): StdWallet => ({
    name,
    accounts: [],
    features: { "standard:connect": { connect: async () => ({ accounts: [] }) }, "solana:signMessage": { signMessage: async () => [] } },
  });
  const injected = (name: string) => ({ name, provider: { connect: async () => null, signMessage: async () => null } });

  it("lists each wallet once, the injected provider first, and drops the bare window.solana beside a named one", () => {
    expect(solanaWalletsFrom([std("Phantom"), std("OKX Wallet")], [injected("Phantom")]).map((w) => w.name)).toEqual(["Phantom", "OKX Wallet"]);
    expect(solanaWalletsFrom([std("Trust")], [injected("your wallet")]).map((w) => w.name)).toEqual(["Trust"]);
    expect(solanaWalletsFrom([], [injected("your wallet")]).map((w) => w.name)).toEqual(["your wallet"]);
    expect(solanaWalletsFrom([], [])).toEqual([]);
  });
});
