/**
 * A SOLANA LAUNCH, CLAIMED BY THE WALLET THAT MADE IT (2 Dec 2026). Pure, no imports: the test page signs with
 * it in the browser and the judge checks with it on the server, so both build the very same message.
 *
 * Anyone can read a pool's creator off the chain, so naming it proves nothing. The person who launched it proves
 * it by signing one plain message with that same Solana wallet, the way "Sign in with Ethereum" works. The
 * message names the pool, the wallet Sage will pay and the test, so a signature cannot be lifted onto another
 * pool, another payee or another test.
 */

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX: Record<string, number> = Object.fromEntries([...ALPHABET].map((c, i) => [c, i]));

/** Base58 (Bitcoin alphabet, as Solana writes keys and signatures). */
export function b58encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  return "1".repeat(zeros) + digits.reverse().map((d) => ALPHABET[d]).join("");
}

/** Base58 back to bytes; null for anything that is not base58, or longer than `maxChars` (addresses and
 *  signatures stay short; an instruction's data is read with a larger bound). */
export function b58decode(s: string, maxChars = 128): Uint8Array | null {
  if (!s || s.length > maxChars) return null;
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  const bytes: number[] = [];
  for (let i = zeros; i < s.length; i++) {
    const v = INDEX[s[i]];
    if (v === undefined) return null;
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  out.set(bytes.reverse(), zeros);
  return out;
}

/** A Solana account address: base58 of exactly 32 bytes. */
export function isSolanaAddress(s: string): boolean {
  const b = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) ? b58decode(s) : null;
  return b !== null && b.length === 32;
}

/**
 * The Solana address in what a person pasted: a bare address, or a link that carries one (a launchpad's page,
 * scrip.work/curve/<pool>, or an explorer's). Whole tokens only, never a slice of a longer run. Null when there is
 * none.
 */
export function addressIn(pasted: string): string | null {
  for (const m of pasted.trim().matchAll(/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g)) {
    if (isSolanaAddress(m[0])) return m[0];
  }
  return null;
}

/** The one message a launcher signs. The payee is written in lowercase so a checksum's casing never matters. */
export function launchClaimMessage(pool: string, payee: string, testId: string): string {
  return ["Sage: this launch is mine.", `Pool: ${pool}`, `Pay: ${payee.toLowerCase()}`, `Test: ${testId}`].join("\n");
}

/**
 * A launcher who pasted their own wallet's address where the launch goes (3 Dec 2026: the DHOOM answer, whose
 * "Pool" and "Solana wallet" lines were the same address). A pool can never sign, so a signature from the very
 * address given as the launch means the launch was never named.
 */
export const WALLET_NOT_LAUNCH = "That's your wallet's address, not your launch's. Paste your launch's page link or its pool address, then sign again.";

/** The lines the test page writes into an answer, read back the same way by the judge. */
export const LAUNCH_LINES = { pool: "Pool:", wallet: "Solana wallet:", signature: "Solana signature:" } as const;

/** What a launch answer carries: the addresses it names (the pool or the token first), and the signed claim. */
export interface LaunchEvidence {
  /** every Solana address in the answer, in the order written, the stated pool first when there is one */
  addresses: string[];
  /** the wallet the person says launched it */
  wallet: string | null;
  /** their signature over `launchClaimMessage`, base58 */
  signature: string | null;
}

const lineValue = (text: string, label: string): string | null => {
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.toLowerCase().startsWith(label.toLowerCase())) return t.slice(label.length).trim() || null;
  }
  return null;
};

/** Read a launch answer: the evidence link (an explorer or launchpad page) and the note the test page wrote. */
export function parseLaunchEvidence(evidenceUrl: string | null, note: string | null): LaunchEvidence {
  const text = `${evidenceUrl ?? ""}\n${note ?? ""}`;
  const stated = lineValue(note ?? "", LAUNCH_LINES.pool);
  const wallet = lineValue(note ?? "", LAUNCH_LINES.wallet);
  const signature = lineValue(note ?? "", LAUNCH_LINES.signature);
  // whole tokens only, and never inside the signature line: a 64-byte signature is a long base58 run, and any
  // 32 to 44 characters cut out of it can decode to 32 bytes and pass for an address
  const scanned = text
    .split(/\r?\n/)
    .filter((l) => !l.trim().toLowerCase().startsWith(LAUNCH_LINES.signature.toLowerCase()))
    .join("\n");
  const found = [...scanned.matchAll(/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g)]
    .map((m) => m[0])
    .filter(isSolanaAddress);
  const addresses = [...new Set([...(stated && isSolanaAddress(stated) ? [stated] : []), ...found])].filter(
    (a) => a !== wallet,
  );
  return {
    addresses,
    wallet: wallet && isSolanaAddress(wallet) ? wallet : null,
    signature: signature && /^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(signature) ? signature : null,
  };
}
