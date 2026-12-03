import type { Evidence } from "../shared/memory";

// These are references to the input a suggestion used, not proof that its wording is correct.
export function evidenceLines(evidence: readonly Evidence[] | undefined): string[] {
  if (!evidence?.length) return ["No input references were recorded."];
  return ["Input references, not proof. Check the original before relying on this memory.", ...evidence.map((item) =>
    item.kind === "session"
      ? `Session ${item.agentId} in ${item.repoKey}, positions ${item.start}-${item.end}, timeline ${item.epoch}${item.partial ? " (partial input)" : ""}. Input fingerprint: ${item.hash}.`
      : `Project file ${item.path} in ${item.repoKey}. Supplied-text fingerprint: ${item.hash}.`,
  )];
}
