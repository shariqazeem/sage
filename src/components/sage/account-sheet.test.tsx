import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth/use-founder-session", () => ({ useFounderSession: () => ({ signOut: vi.fn() }) }));
vi.mock("@/components/wallet/your-wallet", () => ({ YourWallet: () => null }));

import { AccountSheet } from "./account-sheet";

/**
 * THE ACCOUNT SHEET, as a paid launcher saw it on 3 Dec 2026: "m.USDC $10.00" in their wallet over "Sage
 * account, holding $0.00". They opened the Sage account and took its $0.00 for their pay going missing.
 * An empty Sage account no longer sits beside the wallet; one that holds money still does.
 */

const ADDRESS = "0x89058ddaa95a0f09abc796550ceebe0a41238415";

function serve(treasury: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("/api/wallet")) return new Response(JSON.stringify({ ok: true, usd: 10, nativeWei: "0", nativeSymbol: "METIS", network: "Metis", explorerUrl: "https://example.com/address" }));
      if (url === "/api/treasury") return new Response(JSON.stringify(treasury));
      return new Response(JSON.stringify({ ok: true, completions: 1, totalUsd: 10, amountsWithheld: false }));
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

const open = () => render(<AccountSheet open address={ADDRESS} chain="evm" onClose={vi.fn()} />);

describe("the account sheet", () => {
  it("shows a paid person their pay in their wallet, and no empty Sage account beside it", async () => {
    serve({ linked: true, balanceUsd: 0, network: "Metis" });
    open();
    // the wallet's $10.00 and the record's $10.00 earned (the record is read last, so the rest has landed)
    expect(await screen.findByText(/earned/)).toBeTruthy();
    expect(screen.getAllByText("$10.00")).toHaveLength(2);
    expect(screen.queryByText(/holding/)).toBeNull();
    // the Sage account is still one tap away, under More
    expect(screen.getByRole("link", { name: "Sage account" }).getAttribute("href")).toBe("/workspace/account");
  });

  it("shows the Sage account beside the wallet when it holds money", async () => {
    serve({ linked: true, balanceUsd: 12.5, network: "Metis" });
    open();
    expect(await screen.findByText("$12.50")).toBeTruthy();
    // jsdom spaces inline children in a name ("Sage account , holding"); a browser reads it without the space
    expect(screen.getByRole("link", { name: /^Sage account\s?, holding \$12\.50$/ }).getAttribute("href")).toBe("/workspace/account");
  });

  it("leaves out a Sage account whose balance couldn't be read, rather than show it with no amount", async () => {
    serve({ linked: true, network: "Metis" });
    open();
    expect(await screen.findByText(/earned/)).toBeTruthy();
    expect(screen.queryByText(/holding/)).toBeNull();
  });
});
