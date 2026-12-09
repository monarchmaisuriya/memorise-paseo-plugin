import type { FeedbackVote } from "../shared/memory";

export function feedbackSummary(facts: readonly { status: string; superseded: boolean; feedback?: { vote: FeedbackVote } | null; feedbackError?: string }[], feedbackError?: string): string {
  const error = feedbackError ?? facts.find((fact) => fact.feedbackError)?.feedbackError;
  if (error) return `User feedback unavailable. Votes are unknown. ${error}`;
  const current = facts.filter((fact) => fact.status === "active" && !fact.superseded);
  const useful = current.filter((fact) => fact.feedback?.vote === "useful").length;
  const notUseful = current.filter((fact) => fact.feedback?.vote === "not-useful").length;
  const rated = useful + notUseful;
  const counts = rated === 0 ? "no rated memories" : `${useful} useful, ${notUseful} not useful; ${Math.round(useful / rated * 100)}% useful of ${rated} rated memories`;
  return `User feedback for this list: ${counts}. Not factual accuracy; ranking is unchanged.`;
}
