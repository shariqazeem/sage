import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

/**
 * Google signs a person in by leaving the page. The watcher in the Privy provider is what finishes Sage's half
 * when they come back, and it must never finish a session the person did not just ask to use.
 */

const privy = {
  ready: true,
  authenticated: false,
  user: { wallet: { address: "0x1111111111111111111111111111111111111111" }, linkedAccounts: [] as { type: string }[] },
  createWallet: vi.fn(async () => undefined),
  getAccessToken: vi.fn(async () => "privy-token"),
  logout: vi.fn(async () => undefined),
};
vi.mock("@privy-io/react-auth", () => ({ usePrivy: () => privy, PrivyProvider: ({ children }: { children: unknown }) => children }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const refreshFounderSession = vi.fn(async () => undefined);
vi.mock("@/lib/auth/use-founder-session", () => ({ SIGNED_OUT_EVENT: "sage:signed-out", refreshFounderSession: () => refreshFounderSession() }));

import { FinishSignIn, SagePrivyProvider } from "./privy-provider";
import { __resetSignInForTest, markSignInStarted, signInPending } from "@/lib/auth/sign-in-resume";

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const exchanges = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => c[0] === "/api/auth/privy").length;

beforeEach(() => {
  __resetSignInForTest();
  privy.ready = true;
  privy.authenticated = false;
  refresh.mockClear();
  refreshFounderSession.mockClear();
  privy.logout.mockClear();
  window.history.replaceState({}, "", "/t/gig-1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  __resetSignInForTest();
});

describe("back from Google", () => {
  it("finishes the sign-in the person started, says so while it works, and tells the page", async () => {
    let release: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (release = r)));
    vi.stubGlobal("fetch", fetchMock);
    markSignInStarted();
    window.history.replaceState({}, "", "/t/gig-1?via=x&privy_oauth_state=s&privy_oauth_provider=google&privy_oauth_code=c");
    const view = render(<FinishSignIn />);
    // Privy is still trading Google's code: nothing yet
    expect(exchanges(fetchMock)).toBe(0);
    privy.authenticated = true;
    view.rerender(<FinishSignIn />);
    await waitFor(() => expect(exchanges(fetchMock)).toBe(1));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", expect.stringMatching(/Signing you in/));
    await act(async () => release(answer(200, { ok: true })));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(refreshFounderSession).toHaveBeenCalled();
    expect(signInPending()).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says why when Sage's half fails, and ends Privy's session for a clean retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(401, { error: "That sign-in couldn't be verified. Try again." })));
    markSignInStarted();
    window.history.replaceState({}, "", "/t/gig-1?privy_oauth_state=s&privy_oauth_provider=google&privy_oauth_code=c");
    privy.authenticated = true;
    render(<FinishSignIn />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/couldn't be verified/));
    expect(privy.logout).toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("only a sign-in the person asked for", () => {
  it("leaves a Privy session alone when nobody started a sign-in here", async () => {
    const fetchMock = vi.fn(async () => answer(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    privy.authenticated = true;
    render(<FinishSignIn />);
    await new Promise((r) => setTimeout(r, 30));
    expect(exchanges(fetchMock)).toBe(0);
  });

  it("finishes a session that arrives in place (an emailed code), with no notice of its own", async () => {
    const fetchMock = vi.fn(async () => answer(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<FinishSignIn />);
    markSignInStarted();
    privy.authenticated = true;
    view.rerender(<FinishSignIn />);
    await waitFor(() => expect(exchanges(fetchMock)).toBe(1));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not finish a session that is merely there when a mark appears without an ask (a button ending it)", async () => {
    const fetchMock = vi.fn(async () => answer(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    privy.authenticated = true;
    const view = render(<FinishSignIn />);
    // the button logged the old session out and wrote its mark; Privy's state has not caught up yet
    markSignInStarted();
    view.rerender(<FinishSignIn />);
    await new Promise((r) => setTimeout(r, 30));
    expect(exchanges(fetchMock)).toBe(0);
  });

  it("finishes an open session at once when a button asks (a switch on the test page)", async () => {
    const fetchMock = vi.fn(async () => answer(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    privy.authenticated = true;
    render(<FinishSignIn />);
    await act(async () => markSignInStarted({ kick: true }));
    await waitFor(() => expect(exchanges(fetchMock)).toBe(1));
  });

  it("forgets a sign-in under way when the person signs out", () => {
    render(
      <SagePrivyProvider appId="privy-app">
        <span />
      </SagePrivyProvider>,
    );
    markSignInStarted();
    expect(signInPending()).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("sage:signed-out"));
    });
    expect(signInPending()).toBe(false);
  });
});
