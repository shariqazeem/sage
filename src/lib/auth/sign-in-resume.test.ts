import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SIGN_IN_FRESH_MS, __resetSignInForTest, backFromSignIn, finishSignIn, markSignInStarted, signInPending, type PrivyHands } from "./sign-in-resume";

/**
 * A sign-in that leaves the page for Google comes back on a fresh page load. What the click wrote down is what
 * lets Sage finish its half there, once, and only for a sign-in the person asked for in the last 15 minutes.
 */

const WALLET = { address: "0x1111111111111111111111111111111111111111" };

function hands(over: Partial<PrivyHands> = {}): PrivyHands & { logout: ReturnType<typeof vi.fn>; createWallet: ReturnType<typeof vi.fn> } {
  return {
    user: { wallet: WALLET, linkedAccounts: [] },
    createWallet: vi.fn(async () => undefined),
    getAccessToken: vi.fn(async () => "privy-token"),
    logout: vi.fn(async () => undefined),
    ...over,
  } as PrivyHands & { logout: ReturnType<typeof vi.fn>; createWallet: ReturnType<typeof vi.fn> };
}

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noWait = async () => undefined;

beforeEach(() => __resetSignInForTest());
afterEach(() => {
  vi.unstubAllGlobals();
  __resetSignInForTest();
});

describe("what the click writes down", () => {
  it("is a sign-in under way for 15 minutes, and nothing after", () => {
    const t = 1_800_000_000_000;
    expect(signInPending(t)).toBe(false);
    markSignInStarted({}, t);
    expect(signInPending(t + 1000)).toBe(true);
    expect(signInPending(t + SIGN_IN_FRESH_MS - 1)).toBe(true);
    expect(signInPending(t + SIGN_IN_FRESH_MS)).toBe(false);
    // a mark from the future is not trusted either
    expect(signInPending(t - 1)).toBe(false);
  });

  it("knows a page that came back from Google by Privy's marks in its address", () => {
    expect(backFromSignIn("?via=x&privy_oauth_state=s&privy_oauth_provider=google&privy_oauth_code=c")).toBe(true);
    expect(backFromSignIn("?via=x")).toBe(false);
    expect(backFromSignIn("?privy_oauth_code=c")).toBe(false);
  });
});

describe("finishing the sign-in", () => {
  it("trades Privy's token for Sage's session, waits while the wallet is still being made, and forgets the mark", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(answer(409, { error: "Your wallet is still being created — one moment.", retryable: true })).mockResolvedValueOnce(answer(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    markSignInStarted();
    const h = hands();
    await expect(finishSignIn(h, noWait)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/auth/privy");
    expect(JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body))).toEqual({ token: "privy-token" });
    expect(h.createWallet).not.toHaveBeenCalled();
    expect(h.logout).not.toHaveBeenCalled();
    expect(signInPending()).toBe(false);
  });

  it("makes the embedded wallet first when login did not", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(200, { ok: true })));
    const h = hands({ user: { wallet: null, linkedAccounts: [{ type: "google_oauth" }] } });
    await finishSignIn(h, noWait);
    expect(h.createWallet).toHaveBeenCalledTimes(1);
  });

  it("on a refusal, says why, ends Privy's session so the next click starts clean, and forgets the mark", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(401, { error: "That sign-in couldn't be verified. Try again." })));
    markSignInStarted();
    const h = hands();
    await expect(finishSignIn(h, noWait)).resolves.toBe(false);
    expect(h.logout).toHaveBeenCalledTimes(1);
    expect(signInPending()).toBe(false);
  });

  it("runs once on a page however many ask", async () => {
    let release: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (release = r)));
    vi.stubGlobal("fetch", fetchMock);
    const h = hands();
    const a = finishSignIn(h, noWait);
    const b = finishSignIn(h, noWait);
    expect(b).toBe(a);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    release(answer(200, { ok: true }));
    await expect(a).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up after the wallet has kept the server waiting, and says nothing was lost", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => answer(409, { error: "wait", retryable: true })));
    const h = hands();
    await expect(finishSignIn(h, noWait)).resolves.toBe(false);
    expect(h.logout).toHaveBeenCalledTimes(1);
  });
});
