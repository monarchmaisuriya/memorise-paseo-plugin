import { describe, expect, it } from "vitest";
import { qualityBaseline } from "./quality-baseline";
import { tempDir } from "./test-temp-dir";

describe("offline memory quality baseline", () => {
  it("reports fixed denominators, known lexical limits, and no claim of model accuracy", () => {
    const report = qualityBaseline(tempDir("quality-baseline-"));
    console.log(JSON.stringify(report, null, 2));
    expect(report).toMatchObject({ version: 1, literalRecallAt5: { found: 4, total: 4 }, paraphraseRecallAt5: { found: 0, total: 2 }, disallowedResults: 0, projectionAnchors: { retained: 1, total: 2 }, omissionsDisclosed: true, evidenceRoundTrips: { retained: 1, total: 1 }, invalidEvidenceRejected: true, structuredCandidates: 1 });
    expect(report.limitation).toContain("not measured");
  });
});
