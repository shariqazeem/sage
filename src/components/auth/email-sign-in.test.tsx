import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The sign-in button only starts a sign-in (3 Dec 2026): it writes down that one is under way and opens Privy.
 * Whoever finishes it (the watcher, on this page or after Google's redirect), the button hands over to the page
 * when a sign-in IT started finishes, and says why when one fails.
 */

const privy = {
  ready: true,
  authenticated: false,
  login: vi.fn(),
  logout: vi.fn(async () => undefined),
};
vi.mock("@privy-io/react-auth", () => ({ usePrivy: () => privy }));

import { EmailSignIn } from "./email-sign-in";
import { __resetSignInForTest, finishSignIn, signInPending } from "@/lib/auth/sign-in-resume";

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hands = () => ({
  user: { wallet: { address: "0x1111111111111111111111111111111111111111" }, linkedAccounts: [] },
  createWallet: vi.fn(async () => undefined),
  getAccessToken: vi.fn(async () => "privy-token"),
  logout: vi.fn(async () => undefined),
});

beforeEach(() => {
  __resetSignInForTest();
  privy.ready = true;
  privy.authenticated = false;
  privy.login.mockClear();
  privy.logout.mockReset();
  privy.logout.mockImplementation(async () => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  __resetSignInForTest();
});

describe("starting a sign-in", () => {
  it("writes down that it is under way, then opens Privy with only the ways asked for", () => {
    render(<EmailSignIn onSignedIn={vi.fn()} label="Continue with Google" methods={["google"]} icon={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(signInPending()).toBe(true);
    expect(privy.login).toHaveBeenCalledWith({ loginMethods: ["google"] });
  });

  it("ends a Privy session left from before, and writes its mark only once that session has ended", async () => {
    privy.authenticated = true;
    let ended: () => void = () => undefined;
    privy.logout.mockImplementation(() => new Promise<undefined>((r) => (ended = () => r(undefined))));
    render(<EmailSignIn onSignedIn={vi.fn()} label="Continue with Google" methods={["google"]} />);
    fireEvent.click(screen.getByRole("button", { name: /Continue with Google/ }));
    expect(privy.logout).toHaveBeenCalledTimes(1);
    // the old session is still ending: no mark yet, so nothing can finish it by mistake
    expect(signInPending()).toBe(false);
    expect(privy.login).not.toHaveBeenCalled();
    await act(async () => ended());
    expect(signInPending()).toBe(true);
    expect(privy.login).toHaveBeenCalledTimes(1);
  });
});

describe("when the sign-in it started finishes", () => {
  it("hands over to the page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, { ok: true })));
    const onSignedIn = vi.fn();
    render(<EmailSignIn onSignedIn={onSignedIn} />);
    fireEvent.click(screen.getByRole("button", { name: /Continue with email/ }));
    await act(async () => {
      await finishSignIn(hands(), async () => undefined);
    });
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
  });

  it("says why it failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(401, { error: "That sign-in couldn't be verified. Try again." })));
    const onSignedIn = vi.fn();
    render(<EmailSignIn onSignedIn={onSignedIn} />);
    fireEvent.click(screen.getByRole("button", { name: /Continue with email/ }));
    await act(async () => {
      await finishSignIn(hands(), async () => undefined);
    });
    expect(await screen.findByText(/couldn't be verified/)).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("does not hand over for a sign-in some other button started", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, { ok: true })));
    const onSignedIn = vi.fn();
    render(<EmailSignIn onSignedIn={onSignedIn} />);
    await act(async () => {
      await finishSignIn(hands(), async () => undefined);
    });
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});
