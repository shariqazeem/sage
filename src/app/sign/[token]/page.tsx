import "@/styles/test.css";
import type { Metadata } from "next";

import { SignLaunch } from "@/components/test/sign-launch";
import { getCampaign } from "@/lib/db/campaigns";
import { readHandoff } from "@/lib/db/solana-sign-handoffs";
import { launchClaimMessage } from "@/lib/verify/solana-claim";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign for your launch", robots: { index: false, follow: false } };

/**
 * /sign/<token>: the launch claim, signed in a phone wallet's own app (3 Dec 2026). The test page makes the link
 * (`/api/t/<id>/launch-sign`); this page wears no bar, because it is opened inside a wallet for one signature.
 */
export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const h = readHandoff(token);
  return (
    <main className="sg-sign">
      {h ? (
        <SignLaunch
          token={token}
          pool={h.pool}
          payee={h.payee}
          test={getCampaign(h.campaignId)?.title ?? null}
          message={launchClaimMessage(h.pool, h.payee, h.campaignId)}
          signedBy={h.signature ? h.wallet : null}
        />
      ) : (
        <section className="sg-sign-card">
          <h1 className="sg-sign-title">This link has expired</h1>
          <p className="sg-sign-lead">A link lasts 30 minutes. Go back to the test page and make a new one.</p>
        </section>
      )}
    </main>
  );
}
