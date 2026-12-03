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

afterEach(() => {
  vi.unstubAllEnvs();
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
});
