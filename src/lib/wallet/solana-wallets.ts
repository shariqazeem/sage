import { useEffect, useMemo, useState } from "react";

/**
 * THE SOLANA WALLETS IN THIS BROWSER, AND THE WAY TO ONE IN ANOTHER APP (3 Dec 2026), for the launch claim.
 *
 * A wallet makes itself known two ways. The injected provider (window.phantom.solana, window.solflare,
 * window.backpack, window.solana) is the path every launcher so far signed through, so it is asked first. The Wallet
 * Standard (the events protocol of `@wallet-standard/app`, written out here so nothing new is installed) adds every
 * other current wallet: OKX, Trust, Coinbase, Bitget and the rest. One entry per wallet.
 *
 * On a phone the wallet is usually in its own app, and Google signs a person in only in their normal browser, so the
 * claim travels by link (`walletAppLinks`, `db/solana-sign-handoffs.ts`). `inAppBrowser` says when a page is inside
 * an app's own browser, where Google will refuse.
 */
export interface SolanaWallet {
  name: string;
  /** asks the wallet to sign these exact bytes: the address that signed, and its 64-byte signature */
  sign(message: Uint8Array): Promise<{ wallet: string; signature: Uint8Array }>;
}

/** A refusal worth saying in the wallet's own words; anything else thrown reads as a cancelled signature. */
export class WalletProblem extends Error {}

// ── the injected providers ──────────────────────────────────────────────────────────────────────────
type PublicKeyLike = { toString(): string };
type InjectedProvider = {
  connect: () => Promise<unknown>;
  signMessage: (message: Uint8Array, display?: string) => Promise<unknown>;
  publicKey?: PublicKeyLike | null;
};
type Injected = { name: string; provider: InjectedProvider };

function injectedWallets(): Injected[] {
  if (typeof window === "undefined") return [];
  const w = window as unknown as Record<string, unknown>;
  const pick = (v: unknown): InjectedProvider | null => {
    const p = v as Partial<InjectedProvider> | null | undefined;
    return p && typeof p.connect === "function" && typeof p.signMessage === "function" ? (p as InjectedProvider) : null;
  };
  const nested = (k: string) => (w[k] as Record<string, unknown> | undefined)?.solana;
  const out: Injected[] = [];
  const add = (name: string, p: InjectedProvider | null) => {
    if (p && !out.some((o) => o.provider === p)) out.push({ name, provider: p });
  };
  add("Phantom", pick(nested("phantom")));
  add("Solflare", pick(w.solflare));
  add("Backpack", pick(nested("backpack")) ?? pick(w.backpack));
  if (out.length === 0) add("your wallet", pick(w.solana));
  return out;
}

const keyOf = (v: unknown): string | null => {
  const k = (v as { publicKey?: PublicKeyLike | null } | null)?.publicKey;
  return k ? k.toString() : null;
};

const signatureOf = (v: unknown): Uint8Array | null => {
  if (v instanceof Uint8Array) return v;
  const s = (v as { signature?: unknown } | null)?.signature;
  return s instanceof Uint8Array ? s : null;
};

async function injectedSign(p: InjectedProvider, message: Uint8Array) {
  const connected = await p.connect();
  const wallet = keyOf(connected) ?? keyOf(p);
  if (!wallet) throw new WalletProblem("Your wallet didn't share its address. Unlock it and try again.");
  const sig = signatureOf(await p.signMessage(message, "utf8"));
  if (!sig || sig.length !== 64) throw new WalletProblem("Your wallet didn't return a signature. Try again.");
  return { wallet, signature: sig };
}

// ── the Wallet Standard ─────────────────────────────────────────────────────────────────────────────
type StdAccount = { address: string };
export type StdWallet = { name: string; accounts: readonly StdAccount[]; features: Readonly<Record<string, unknown>> };
type ConnectFeature = { connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly StdAccount[] }> };
type SignMessageFeature = { signMessage: (...inputs: { account: StdAccount; message: Uint8Array }[]) => Promise<readonly { signature: Uint8Array }[]> };

const connectOf = (w: StdWallet) => w.features?.["standard:connect"] as ConnectFeature | undefined;
const signerOf = (w: StdWallet) => w.features?.["solana:signMessage"] as SignMessageFeature | undefined;
const signsSolana = (w: StdWallet) => typeof connectOf(w)?.connect === "function" && typeof signerOf(w)?.signMessage === "function";

/**
 * Listen for Wallet Standard wallets: announce the app (a wallet already loaded registers in answer) and hear any that
 * load later. Calls `onChange` with the wallets that can sign a Solana message. Returns the way to stop listening.
 */
export function watchStandardWallets(onChange: (wallets: StdWallet[]) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const found: StdWallet[] = [];
  const tell = () => onChange(found.filter(signsSolana));
  const register = (...wallets: StdWallet[]) => {
    for (const w of wallets) if (w && !found.includes(w)) found.push(w);
    tell();
    return () => {
      for (const w of wallets) {
        const i = found.indexOf(w);
        if (i >= 0) found.splice(i, 1);
      }
      tell();
    };
  };
  const api = Object.freeze({ register });
  const heard = (e: Event) => {
    const callback = (e as CustomEvent<unknown>).detail;
    if (typeof callback !== "function") return;
    try {
      (callback as (a: typeof api) => void)(api);
    } catch {
      /* one wallet's error is not the page's */
    }
  };
  window.addEventListener("wallet-standard:register-wallet", heard);
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  } catch {
    /* no events here: the injected providers still count */
  }
  return () => window.removeEventListener("wallet-standard:register-wallet", heard);
}

async function standardSign(w: StdWallet, message: Uint8Array) {
  const connect = connectOf(w);
  const signer = signerOf(w);
  if (!connect || !signer) throw new WalletProblem("This wallet can't sign a message.");
  const { accounts } = await connect.connect();
  const account = accounts[0] ?? w.accounts[0];
  if (!account?.address) throw new WalletProblem("Your wallet didn't share its address. Unlock it and try again.");
  const [out] = await signer.signMessage({ account, message });
  const sig = out?.signature;
  if (!(sig instanceof Uint8Array) || sig.length !== 64) throw new WalletProblem("Your wallet didn't return a signature. Try again.");
  return { wallet: account.address, signature: sig };
}

/** One entry per wallet: the injected providers first (the proven path), then any standard wallet not among them. */
export function solanaWalletsFrom(standard: readonly StdWallet[], injected: readonly Injected[]): SolanaWallet[] {
  const out: SolanaWallet[] = injected.map((i) => ({ name: i.name, sign: (m: Uint8Array) => injectedSign(i.provider, m) }));
  const named = (n: string) => out.some((o) => o.name.toLowerCase() === n.toLowerCase());
  for (const w of standard) {
    if (named(w.name)) continue;
    out.push({ name: w.name, sign: (m: Uint8Array) => standardSign(w, m) });
  }
  // the bare window.solana is only a fallback: with a named wallet beside it, it is that same wallet again
  return out.length > 1 ? out.filter((o) => o.name !== "your wallet") : out;
}

/** The wallets in this browser, and whether the page has looked long enough to say there are none. */
export function useSolanaWallets(): { wallets: SolanaWallet[]; looked: boolean } {
  const [standard, setStandard] = useState<StdWallet[]>([]);
  const [injected, setInjected] = useState<Injected[]>([]);
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    const stop = watchStandardWallets(setStandard);
    const first = setTimeout(() => setInjected(injectedWallets()), 0);
    // a wallet's app injects early, an extension can be a beat late: look again before saying there is none
    const again = setTimeout(() => {
      setInjected(injectedWallets());
      setLooked(true);
    }, 700);
    return () => {
      stop();
      clearTimeout(first);
      clearTimeout(again);
    };
  }, []);
  const wallets = useMemo(() => solanaWalletsFrom(standard, injected), [standard, injected]);
  return { wallets, looked };
}

/**
 * Links that open `url` inside a wallet's own app (their documented "browse" deeplinks, read 3 Dec 2026). Any other
 * wallet takes the copied link, pasted into its browser.
 */
export function walletAppLinks(url: string, ref: string): { name: string; href: string }[] {
  const u = encodeURIComponent(url);
  const r = encodeURIComponent(ref);
  return [
    { name: "Phantom", href: `https://phantom.com/ul/browse/${u}?ref=${r}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${u}?ref=${r}` },
  ];
}

/**
 * Is this page inside an app's own browser on a phone, where Google refuses to sign anyone in? "wallet" when a
 * wallet's app (it injects a provider, which a phone's own browser never has), "app" for another app's browser (X,
 * Instagram, an Android web view, an iPhone view without Safari's mark). Null in a phone's real browser and on a
 * computer. Read only in the browser.
 */
export function inAppBrowser(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent, win: unknown = typeof window === "undefined" ? null : window): "wallet" | "app" | null {
  if (!/Android|iPhone|iPad|iPod/i.test(ua)) return null;
  const w = (win ?? {}) as Record<string, unknown>;
  // Brave is a real browser with its own wallet built in: Google signs people in there
  if ((w.navigator as { brave?: unknown } | undefined)?.brave) return null;
  if (["phantom", "solflare", "backpack", "solana", "ethereum", "okxwallet", "trustwallet", "bitkeep"].some((k) => !!w[k])) return "wallet";
  if (/FBAN|FBAV|Instagram|Twitter|LinkedInApp|Line\/|MicroMessenger|TikTok|musical_ly|Snapchat|; wv\)/i.test(ua)) return "app";
  const ios = /iPhone|iPad|iPod/i.test(ua);
  if (ios && !/Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) return "app";
  return null;
}
