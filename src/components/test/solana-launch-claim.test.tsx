import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { b58encode, launchClaimMessage } from "@/lib/verify/solana-claim";
import { SolanaLaunchClaim, launchLines } from "./solana-launch-claim";

/** The launcher's step: paste the pool, sign the exact claim with the launching wallet, and nothing else. */

const POOL = "EqPEej85EGBPgBrRByfqEexYefru2r293ST5UR9Pp2hW";
const CREATOR = b58encode(new Uint8Array(32).fill(7));
const PAYEE = "0x1111111111111111111111111111111111111111";
const SIG = new Uint8Array(64).fill(3);

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).phantom;
});

function phantom(signMessage = vi.fn(async () => ({ signature: SIG }))) {
  (window as unknown as Record<string, unknown>).phantom = {
    solana: { connect: vi.fn(async () => ({ publicKey: { toString: () => CREATOR } })), signMessage },
  };
  return signMessage;
}

describe("proving a launch is yours", () => {
  it("signs the claim naming this pool, the payee and the job, and hands back the lines the judge reads", async () => {
    const signMessage = phantom();
    const onChange = vi.fn();
    render(<SolanaLaunchClaim id="l" payee={PAYEE} testId="job-1" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Your launch"), { target: { value: POOL } });
    fireEvent.click(screen.getByRole("button", { name: /Sign with your Solana wallet/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    const signed = (signMessage.mock.calls[0] as unknown as [Uint8Array])[0];
    expect(new TextDecoder().decode(signed)).toBe(launchClaimMessage(POOL, PAYEE, "job-1"));
    expect(screen.getByText(/This proves the launch is yours/)).toBeTruthy();
    expect(launchLines({ pool: POOL, wallet: CREATOR, signature: "s" })).toBe(`Pool: ${POOL}\nSolana wallet: ${CREATOR}\nSolana signature: s`);
  });

  it("says plainly when this browser has no Solana wallet", async () => {
    render(<SolanaLaunchClaim id="l" payee={PAYEE} testId="job-1" onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Your launch"), { target: { value: POOL } });
    fireEvent.click(screen.getByRole("button", { name: /Sign with your Solana wallet/ }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/Open this page in your wallet's browser/));
  });

  it("asks for a sign-in first, because the message names the wallet Sage pays", async () => {
    phantom();
    render(<SolanaLaunchClaim id="l" payee={null} testId="job-1" onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Your launch"), { target: { value: POOL } });
    fireEvent.click(screen.getByRole("button", { name: /Sign with your Solana wallet/ }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/Sign in first/));
  });

  it("takes the launch's page link and signs for the pool it names", async () => {
    const signMessage = phantom();
    const onChange = vi.fn();
    render(<SolanaLaunchClaim id="l" payee={PAYEE} testId="job-1" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Your launch"), { target: { value: `https://scrip.work/curve/${POOL}` } });
    fireEvent.click(screen.getByRole("button", { name: /Sign with your Solana wallet/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    expect(new TextDecoder().decode((signMessage.mock.calls[0] as unknown as [Uint8Array])[0])).toBe(launchClaimMessage(POOL, PAYEE, "job-1"));
  });

  it("drops the signature when the person signs in with another account, because it names the old payee", async () => {
    phantom();
    const onChange = vi.fn();
    const lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const { rerender } = render(<SolanaLaunchClaim id="l" payee={lower} testId="job-1" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Your launch"), { target: { value: POOL } });
    fireEvent.click(screen.getByRole("button", { name: /Sign with your Solana wallet/ }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) }));
    // the same wallet in another case is the same payee
    rerender(<SolanaLaunchClaim id="l" payee={`0x${lower.slice(2).toUpperCase()}`} testId="job-1" onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith({ pool: POOL, wallet: CREATOR, signature: b58encode(SIG) });
    rerender(<SolanaLaunchClaim id="l" payee="0x2222222222222222222222222222222222222222" testId="job-1" onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null));
    expect(screen.getByRole("alert").textContent).toMatch(/sign again/);
    expect(screen.getByRole("button", { name: /Sign with your Solana wallet/ })).toBeTruthy();
  });

  it("won't sign something that is not a Solana address", () => {
    phantom();
    render(<SolanaLaunchClaim id="l" payee={PAYEE} testId="job-1" onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Your launch"), { target: { value: "0xnotsolana" } });
    expect(screen.getByText(/isn't a launch's link or a Solana address/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Sign with your Solana wallet/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
