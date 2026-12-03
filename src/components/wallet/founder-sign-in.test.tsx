import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * The doors a sign-in offers. A test that gives one place per person (`IDENTITY_DOOR=social`) refuses an email
 * code or a wallet alone at the place, so its sign-in offers only Google (and X once it is on); every other
 * sign-in keeps both doors, email and MetaMask (26 Oct 2026).
 */

vi.mock("@/components/auth/privy-provider", () => ({ LOGIN_WITH_X: false }));
vi.mock("@/components/auth/email-sign-in", () => ({
  EmailSignIn: ({ label = "Continue with email", methods }: { label?: string; methods?: string[] }) => <button data-methods={(methods ?? []).join(",")}>{label}</button>,
}));
vi.mock("@/lib/auth/use-siwe", () => ({
  useSiwe: () => ({ address: "0x1111111111111111111111111111111111111111", signingIn: false, conflict: null, signIn: vi.fn(), connect: vi.fn() }),
}));

async function load() {
  vi.stubEnv("NEXT_PUBLIC_PRIVY_LOGIN_APP_ID", "privy-app");
  vi.resetModules();
  return (await import("./founder-sign-in")).FounderSignIn;
}

const realUA = navigator.userAgent;
const asPhone = (ua: string) => Object.defineProperty(window.navigator, "userAgent", { value: ua, configurable: true });

afterEach(() => {
  vi.unstubAllEnvs();
  asPhone(realUA);
  delete (window as unknown as Record<string, unknown>).phantom;
});

describe("the sign-in doors", () => {
  it("offers only Google on a test that gives one place per person", async () => {
    const FounderSignIn = await load();
    render(<FounderSignIn social />);
    expect(screen.getByRole("button", { name: "Continue with Google" }).getAttribute("data-methods")).toBe("google");
    expect(screen.queryByText(/Continue with email/)).toBeNull();
    expect(screen.queryByText(/MetaMask/)).toBeNull();
  });

  it("keeps the email door and MetaMask everywhere else", async () => {
    const FounderSignIn = await load();
    render(<FounderSignIn />);
    expect(screen.getByRole("button", { name: "Continue with email" })).toBeTruthy();
    expect(screen.getByText(/or use MetaMask/)).toBeTruthy();
  });

  it("inside a wallet's own browser on a phone, says Google won't sign in there and hands over the page's link", async () => {
    asPhone("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148");
    (window as unknown as Record<string, unknown>).phantom = { solana: {} };
    const FounderSignIn = await load();
    render(<FounderSignIn social />);
    expect(await screen.findByText(/You're in your wallet's browser, and Google doesn't sign anyone in here/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy this page's link" })).toBeTruthy();
    // Google stays on offer: the note is advice, never a wall
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
  });

  it("says nothing of the kind in a phone's own browser", async () => {
    asPhone("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1");
    const FounderSignIn = await load();
    render(<FounderSignIn social />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Google doesn't sign anyone in here/)).toBeNull();
  });
});
