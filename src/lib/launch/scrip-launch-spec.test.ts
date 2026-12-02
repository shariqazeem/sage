import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { compileDirectCampaign, directCampaignSchema } from "./direct-campaign";
import { parseWorkProofContract } from "@/lib/deputy/work-proof";
// the very data the operator script sends (scripts/scrip-launch-job.mjs)
import { DBC_PROGRAM, SCRIP_PUBLIC_CONFIGS, scripLaunchSpec } from "../../../scripts/scrip-launch-spec.mjs";

/** The first real-money run's job: it must parse, compile, and carry a proof the judge will actually read. */

describe("the Scrip Curve launch job", () => {
  it("passes the direct-campaign schema as the script writes it", () => {
    const parsed = directCampaignSchema.safeParse(scripLaunchSpec(8, 20));
    expect(parsed.success).toBe(true);
  });

  it("compiles to one mission of 8 places at $20, with the launch proof the judge reads", () => {
    const parsed = directCampaignSchema.parse(scripLaunchSpec(8, 20));
    const compiled = compileDirectCampaign(parsed, "gig-scriptest01");
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.totalBudgetBase).toBe(BigInt(160_000_000));
    const mission = compiled.plan.missions[0] as { verificationContract?: unknown; evidenceRequirements?: string[] };
    const contract = parseWorkProofContract(mission.verificationContract);
    expect(contract?.kind).toBe("solana_launch");
    expect(mission.evidenceRequirements).toEqual(["What is your token for, in a sentence or two?"]);
  });

  it("never pays for a launch on the demonstration config", () => {
    expect(SCRIP_PUBLIC_CONFIGS).not.toContain("DpxeQVJF5RhG9N6WDREECJPknCc3r4XFgNaQi6AWD4fZ");
    expect(SCRIP_PUBLIC_CONFIGS).toHaveLength(4);
    expect(DBC_PROGRAM).toBe("dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN");
  });

  it("refuses a launch proof whose configs are not Solana addresses", () => {
    const spec = scripLaunchSpec(8, 20);
    const bad = { ...spec, milestones: [{ ...spec.milestones[0], evidence: { kind: "solana_launch", program: DBC_PROGRAM, configs: ["0x0deF3d4124D0cd1708aEFfe6C1bC8182342A44D6"] } }] };
    expect(directCampaignSchema.safeParse(bad).success).toBe(false);
  });
});
