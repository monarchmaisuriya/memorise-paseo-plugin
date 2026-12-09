import { describe, expect, it } from "vitest";
import { feedbackSummary } from "./feedback-view";

describe("user usefulness feedback summary", () => {
  it("reports unavailable feedback rather than unrated or a made-up rate", () => {
    expect(feedbackSummary([], "Restore feedback backup.")).toBe("User feedback unavailable. Votes are unknown. Restore feedback backup.");
    expect(feedbackSummary([{ status: "active", superseded: false, feedbackError: "Restore feedback backup." }])).toBe("User feedback unavailable. Votes are unknown. Restore feedback backup.");
  });
  it("counts current votes, not usage, older versions or archived votes", () => {
    expect(feedbackSummary([
      { status: "active", superseded: false, feedback: { vote: "useful" } },
      { status: "active", superseded: false, feedback: { vote: "not-useful" } },
      { status: "active", superseded: false },
      { status: "retired", superseded: false, feedback: { vote: "useful" } },
      { status: "active", superseded: true, feedback: { vote: "useful" } },
    ])).toBe("User feedback for this list: 1 useful, 1 not useful; 50% useful of 2 rated memories. Not factual accuracy; ranking is unchanged.");
  });

  it("does not claim a rate when old data has no feedback", () => {
    expect(feedbackSummary([{ status: "active", superseded: false }])).toBe("User feedback for this list: no rated memories. Not factual accuracy; ranking is unchanged.");
  });
});
