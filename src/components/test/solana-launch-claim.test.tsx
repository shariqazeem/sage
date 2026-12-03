import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { b58encode, launchClaimMessage } from "@/lib/verify/solana-claim";
import { SolanaLaunchClaim, launchLines } from "./solana-launch-claim";

/** The launcher's step: paste the pool, sign the exact claim with the launching wallet, and nothing else. */

const POOL = "EqPEej85EGBPgBrRByfqEexYefru2r293ST5UR9Pp2hW";
const CREATOR = b58encode(new Uint8Array(32).fill(7));
const PAYEE = "0x1111111111111111111111111111111111111111";
const SIG = new Uint8Array(64).fill(3);

const cleanups: (() => void)[] = [];
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).phantom;
  vi.unstubAllGlobals();
  while (cleanups.length) cleanups.pop()!();
});

function phantom(signMessage = vi.fn(async () => ({ signature: SIG }))) {
  (window as unknown as Record<string, unknown>).phantom = {
    solana: { connect: vi.fn(async () => ({ publicKey: { toString: () => CREATOR } })), signMessage },
  };
  return signMessage;
}

/** A wallet that announces itself only through the Wallet Standard's events, as OKX, Trust and others do. */
function standardWallet(name: string, signMessage = vi.fn(async (input: { message: Uint8Array }) => [{ signedMessage: input.message, signature: SIG }])) {
  const wallet = {
    name,
    accounts: [],
    features: {
      "standard:connect": { connect: vi.fn(async () => ({ accounts: [{ address: CREATOR }] })) },
      "solana:signMessage": { signMessage },
    },
  };
  const ready = (e: Event) => (e as CustomEvent<{ register: (w: unknown) => void }>).detail.register(wallet);
  window.addEventListener("wallet-standard:app-ready", ready);
  cleanups.push(() => window.removeEventListener("wallet-standard:app-ready", ready));
  return signMessage;
}

const claim = (over: Partial<{ payee: string | null; onChange: (v: unknown) => void }> = {}) => (
  <SolanaLaunchClaim id="l" payee={over.payee === undefined ? PAYEE : over.payee} testId="job-1" missionIdHash="0xm1" onChange={over.onChange ?? vi.fn()} />
);
const paste = (value: string) => fireEvent.change(screen.getByLabelText("Your launch"), { target: { value } });

describe("proving a launch is yours", () => {
  it("signs the claim naming this pool, the payee and the job, and hands back the lines the judge reads", async () => {
    const signMessage = phantom();
    const onChange = vi.fn();
    render(claim({ onChange }));
    paste(POOL);
    fireEvent.click(await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    const signed = (signMessage.mock.calls[0] as unknown as [Uint8Array])[0];
    expect(new TextDecoder().decode(signed)).toBe(launchClaimMessage(POOL, PAYEE, "job-1"));
    expect(screen.getByText(/This proves the launch is yours/)).toBeTruthy();
    expect(launchLines({ pool: POOL, wallet: CREATOR, signature: "s" })).toBe(`Pool: ${POOL}\nSolana wallet: ${CREATOR}\nSolana signature: s`);
  });

  it("asks for a sign-in first, because the message names the wallet Sage pays", async () => {
    phantom();
    render(claim({ payee: null }));
    paste(POOL);
    fireEvent.click(await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/Sign in first/));
  });

  it("takes the launch's page link and signs for the pool it names", async () => {
    const signMessage = phantom();
    const onChange = vi.fn();
    render(claim({ onChange }));
    paste(`https://scrip.work/curve/${POOL}`);
    fireEvent.click(await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    expect(new TextDecoder().decode((signMessage.mock.calls[0] as unknown as [Uint8Array])[0])).toBe(launchClaimMessage(POOL, PAYEE, "job-1"));
  });

  it("drops the signature when the person signs in with another account, because it names the old payee", async () => {
    phantom();
    const onChange = vi.fn();
    const lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const { rerender } = render(claim({ payee: lower, onChange }));
    paste(POOL);
    fireEvent.click(await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    // the same wallet in another case is the same payee
    rerender(claim({ payee: `0x${lower.slice(2).toUpperCase()}`, onChange }));
    expect(onChange).toHaveBeenLastCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) });
    rerender(claim({ payee: "0x2222222222222222222222222222222222222222", onChange }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null));
    expect(screen.getByRole("alert").textContent).toMatch(/sign again/);
    expect(screen.getByRole("button", { name: /Sign with your Solana wallet/ })).toBeTruthy();
  });

  it("won't take the wallet's own address as the launch: a pool can never sign", async () => {
    phantom();
    const onChange = vi.fn();
    render(claim({ onChange }));
    paste(CREATOR);
    fireEvent.click(await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/your wallet's address, not your launch's/));
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ wallet: CREATOR }));
  });

  it("won't sign something that is not a Solana address", async () => {
    phantom();
    render(claim());
    paste("0xnotsolana");
    expect(screen.getByText(/isn't a launch's link or a Solana address/)).toBeTruthy();
    expect(((await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 })) as HTMLButtonElement).disabled).toBe(true);
  });

  it("signs with a wallet that announces itself only through the Wallet Standard", async () => {
    const signMessage = standardWallet("OKX Wallet");
    const onChange = vi.fn();
    render(claim({ onChange }));
    paste(POOL);
    fireEvent.click(await screen.findByRole("button", { name: /Sign with your Solana wallet/ }, { timeout: 3000 }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    expect(new TextDecoder().decode(signMessage.mock.calls[0]![0].message)).toBe(launchClaimMessage(POOL, PAYEE, "job-1"));
  });

  it("names each wallet when there are several", async () => {
    phantom();
    standardWallet("OKX Wallet");
    render(claim());
    expect(await screen.findByRole("button", { name: "Sign with Phantom" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign with OKX Wallet" })).toBeTruthy();
  });
});

describe("on a phone: signing in the wallet's own app", () => {
  function server(signed: { wallet: string; signature: string } | "expired" | null) {
    const calls: { url: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (url.endsWith("/launch-sign")) return new Response(JSON.stringify({ token: "tok_abcdefghijklmnopqrstuvwx", path: "/sign/tok_abcdefghijklmnopqrstuvwx" }));
        if (signed === "expired") return new Response(JSON.stringify({ error: "gone" }), { status: 404 });
        return new Response(JSON.stringify(signed ? { signed: true, ...signed } : { signed: false }));
      }),
    );
    return calls;
  }

  it("with no wallet in this browser, offers the wallet's app and says why", async () => {
    server(null);
    render(claim());
    paste(POOL);
    expect(await screen.findByText(/No Solana wallet in this browser/, undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sign with your Solana wallet/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in your wallet's app" })).toBeTruthy();
  });

  it("makes a link for this pool and mission, opens it in Phantom or Solflare, and fills in the signature when it is signed there", async () => {
    const calls = server({ wallet: CREATOR, signature: "5uLk4JCh6tbpzuCKNtUMqvtHpf3D6Srtu4LQfJFLT6ZaRdkSLKhoQdS5oUWQToypwFtberaG7hbkD3EeENLd5JK9" });
    const onChange = vi.fn();
    render(claim({ onChange }));
    paste(`https://scrip.work/curve/${POOL}`);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in your wallet's app" }, { timeout: 3000 }));
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith({ pool: POOL, wallet: CREATOR, signature: "5uLk4JCh6tbpzuCKNtUMqvtHpf3D6Srtu4LQfJFLT6ZaRdkSLKhoQdS5oUWQToypwFtberaG7hbkD3EeENLd5JK9" }),
    );
    expect(calls[0]).toEqual({ url: "/api/t/job-1/launch-sign", body: { mission: "0xm1", pool: POOL } });
    expect(calls[1]!.url).toBe("/api/sign/tok_abcdefghijklmnopqrstuvwx");
    expect(screen.getByText(/in your wallet's app\. This proves the launch is yours/)).toBeTruthy();
  });

  it("shows the wallets' own links while it waits", async () => {
    server(null);
    render(claim());
    paste(POOL);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in your wallet's app" }, { timeout: 3000 }));
    const phantomLink = (await screen.findByRole("link", { name: "Open in Phantom" }, { timeout: 3000 })) as HTMLAnchorElement;
    const page = `${window.location.origin}/sign/tok_abcdefghijklmnopqrstuvwx`;
    expect(phantomLink.href).toBe(`https://phantom.com/ul/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(window.location.origin)}`);
    expect((screen.getByRole("link", { name: "Open in Solflare" }) as HTMLAnchorElement).href).toBe(
      `https://solflare.com/ul/v1/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(window.location.origin)}`,
    );
    expect(screen.getByText(/Waiting for your signature/)).toBeTruthy();
    // a changed pool is another claim: the link is dropped
    paste("4VBNz986XTTdPtjHLXZzrCoDreNWoNM8KDJLCgVUT2og");
    await waitFor(() => expect(screen.queryByRole("link", { name: "Open in Phantom" })).toBeNull());
  });

  it("says when the link has expired", async () => {
    server("expired");
    render(claim());
    paste(POOL);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in your wallet's app" }, { timeout: 3000 }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/That link expired/));
  });
});
