import { createHash } from "node:crypto";
import { BUILTIN_TYPES, evidenceListSchema, type FactListItem } from "../shared/memory";
import { parseCandidates } from "./extractor";
import { SearchIndex } from "./search-index";
import { sliceTranscript } from "./transcript";
import { formatExport, parseImport } from "./transfer";
import { RECALL_CASES } from "./recall-evaluation";

// Fixed synthetic cases: changing the corpus or labels requires a baseline version change.
export function qualityBaseline(root: string) {
  const at = "2026-12-03T06:00:00.000Z";
  const make = (id: string, subject: string, body: string): FactListItem => ({
    id, scope: "repo", repoKey: "github.com/acme/api", type: "howto", subject, body,
    status: "active", pinned: false, paths: [], activation: "listed", enabled: true, until: null,
    supersedes: null, created: at, modified: at, lastUsed: at, source: { by: "user", provider: null, branch: null, commit: null }, citations: [], superseded: false,
  });
  const facts = [
    make("01JB8Z6X3T5Q9V2M4N7P8R1S0W", "Integration tests need Docker", "Set DOCKER_HOST before running integration tests."),
    make("01JB8Z6X3T5Q9V2M4N7P8R1S0X", "Database migration order", "Generate the schema before applying migrations."),
    make("01JB8Z6X3T5Q9V2M4N7P8R1S0Y", "Build embedded hooks", "Run make build-hooks-current before Go tests."),
    make("01JB8Z6X3T5Q9V2M4N7P8R1S0Z", "Windows home directory", "Use the platform-aware home helper."),
  ];
  const queries = [
    { query: "DOCKER_HOST", id: facts[0].id, kind: "literal" },
    { query: "migration schema", id: facts[1].id, kind: "literal" },
    { query: "embedded hooks", id: facts[2].id, kind: "literal" },
    { query: "Windows home", id: facts[3].id, kind: "literal" },
    { query: "container daemon unavailable", id: facts[0].id, kind: "paraphrase" },
    { query: "persistence upgrade sequence", id: facts[1].id, kind: "paraphrase" },
  ];
  const index = new SearchIndex(root);
  let literal = 0;
  let paraphrase = 0;
  let excluded = 0;
  let independentHits = 0;
  let negativeMatches = 0;
  let addedFalsePositives = 0;
  try {
    for (const item of queries) {
      const found = index.search("baseline", facts, new Set(facts.map((fact) => fact.id)), item.query, 5);
      if (found.includes(item.id)) item.kind === "literal" ? literal += 1 : paraphrase += 1;
    }
    excluded = index.search("baseline", facts, new Set(), "Docker", 5).length;
    for (const [caseNumber, item] of RECALL_CASES.entries()) {
      const document = make(facts[0].id, item.subject, item.body);
      const allowed = new Set([document.id]);
      const found = index.search(`independent-${caseNumber}`, [document], allowed, item.query, 5).length > 0;
      const literal = index.search(`independent-${caseNumber}`, [document], allowed, item.query, 5, "literal").length > 0;
      if (item.relevant && found) independentHits += 1;
      if (!item.relevant && found) negativeMatches += 1;
      if (!item.relevant && found && !literal) addedFalsePositives += 1;
    }
  } finally {
    index.close();
  }
  const short = sliceTranscript([{ type: "user_message", text: "Use the platform-aware home helper." }]);
  const long = sliceTranscript([{ type: "user_message", text: "Opening context." }, ...Array.from({ length: 100 }, (): { type: "assistant_message"; text: string } => ({ type: "assistant_message", text: "x".repeat(1_000) })), { type: "assistant_message", text: "Final correction." }]);
  const evidence = evidenceListSchema.parse([{ kind: "session", repoKey: "github.com/acme/api", agentId: "synthetic-agent", epoch: "synthetic-epoch", start: 1, end: 3, hash: createHash("sha256").update(short.text).digest("hex"), partial: false, at }]);
  const exported = formatExport([{ ...facts[0], evidence }], "json", "github.com/acme/api");
  const roundTrip = parseImport(exported, BUILTIN_TYPES).entries[0]?.evidence;
  const invalid = evidenceListSchema.safeParse([{ ...evidence[0], start: 7, end: 2 }]);
  const structured = parseCandidates({ facts: [{ type: "howto", subject: "Home", body: "Use the platform-aware helper.", paths: [] }] }, BUILTIN_TYPES);
  return {
    version: 2,
    literalRecallAt5: { found: literal, total: 4 },
    paraphraseRecallAt5: { found: paraphrase, total: 2 },
    independentPositives: { found: independentHits, total: 6 },
    hardNegativeMatches: { found: negativeMatches, total: 4 },
    addedFalsePositives,
    disallowedResults: excluded,
    projectionAnchors: { retained: Number(long.text.includes("Opening context.")) + Number(long.text.includes("Final correction.")), total: 2 },
    omissionsDisclosed: long.partial,
    evidenceRoundTrips: { retained: Number(JSON.stringify(roundTrip) === JSON.stringify(evidence)), total: 1 },
    invalidEvidenceRejected: !invalid.success,
    structuredCandidates: structured.length,
    limitation: "Synthetic recall, projection and validation only. Live model extraction accuracy and user usefulness are not measured.",
  };
}
