import { short } from "@/lib/format";

/**
 * WHERE A PERSON'S PAY IS (3 Dec 2026). Sage pays a person into the wallet they signed in with, never into
 * their Sage account, which is a second wallet for paying people when they run a test. The first launcher
 * paid on Metis opened the Sage account, read its $0.00 under the heading "Your account", and took it for
 * their pay going missing. So the account page tells anyone Sage has paid where their pay went, with what
 * that wallet holds when it could be read, and the button at the top that opens it (the top bar shows a
 * wallet's last four characters).
 */
export function paidIntoYourWallet(input: { address: string; usd: number | null }): string {
  const where = `Sage pays you into your own wallet, ${short(input.address)}, not into this account.`;
  const holds = input.usd !== null && Number.isFinite(input.usd) ? ` It holds $${input.usd.toFixed(2)}.` : "";
  return `${where}${holds} Open it from ${input.address.slice(-4)} at the top of the page.`;
}
