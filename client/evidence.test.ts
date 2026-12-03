import { describe, expect, it } from "vitest";
import { evidenceLines } from "./evidence";

describe("input reference wording", () => {
  it("does not invent evidence for an older memory", () => {
    expect(evidenceLines(undefined)).toEqual(["No input references were recorded."]);
  });

  it("labels incomplete session input and does not present it as proof", () => {
    const lines = evidenceLines([{ kind: "session", repoKey: "github.com/acme/api", agentId: "agent-a", epoch: "timeline-a", start: 2, end: 9, hash: "a".repeat(64), partial: true, at: "2026-12-03T06:00:00.000Z" }]);
    expect(lines[0]).toContain("not proof");
    expect(lines[1]).toContain("positions 2-9, timeline timeline-a (partial input)");
  });
});
