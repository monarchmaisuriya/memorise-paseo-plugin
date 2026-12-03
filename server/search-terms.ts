import type { FactListItem } from "../shared/memory";

// Deliberately bounded engineering vocabulary, not semantic inference. Keep separate concepts
// separate: a container is not a daemon, and a database is not a migration.
const GROUPS = [
  ["container", "containers", "docker", "podman"],
  ["daemon", "service", "services", "host", "server"],
  ["database", "databases", "db", "persistence", "storage"],
  ["migration", "migrations", "migrate", "upgrade", "upgrades"],
  ["order", "ordering", "sequence", "sequencing", "before", "after"],
  ["test", "tests", "testing", "spec", "specs", "suite"],
  ["build", "builds", "compile", "compilation", "compiled"],
  ["dependency", "dependencies", "package", "packages", "library", "libraries"],
  ["config", "configuration", "settings", "configure"],
  ["authentication", "authenticate", "login", "signin"],
  ["authorization", "authorize", "permissions", "permission", "access"],
  ["credential", "credentials", "secret", "secrets", "token", "tokens"],
  ["certificate", "certificates", "tls", "ssl", "cert"],
  ["timeout", "timeouts", "deadline", "deadlines"],
  ["concurrency", "concurrent", "parallel", "simultaneous"],
  ["duplicate", "duplicates", "deduplication", "deduplicate", "idempotent", "idempotency"],
  ["directory", "directories", "folder", "folders"],
  ["delete", "deleted", "deletion", "remove", "removed", "removal"],
  ["rollback", "revert", "restore", "recovery", "recover"],
  ["deploy", "deployment", "publish", "publication", "release"],
] as const;
const CONCEPT = new Map<string, string>(GROUPS.flatMap((group) => group.map((term) => [term, group[0]])));
const STOP = new Set(["a", "an", "the", "to", "of", "for", "in", "on", "and", "or", "is", "are", "with", "how", "do", "does", "when", "why", "it", "this", "that", "my"]);

function concepts(text: string): Set<string> {
  const words = text.replace(/([a-z])([A-Z])/g, "$1 $2").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => word.length > 1 && !STOP.has(word)).map((word) => CONCEPT.get(word) ?? word));
}

export function relatedMemories(facts: readonly FactListItem[], query: string): string[] {
  const wanted = concepts(query);
  if (wanted.size === 0) return [];
  // At least two independent concepts must agree. Longer queries require a majority, so a
  // single generic synonym cannot turn a specific question into every memory about a server.
  const minimum = Math.min(wanted.size, Math.max(2, Math.ceil(wanted.size * 0.6)));
  return facts.flatMap((fact) => {
    const subject = concepts(fact.subject);
    const all = concepts([fact.subject, fact.body, ...fact.paths, ...fact.citations.map((citation) => citation.path)].join(" "));
    const matches = [...wanted].filter((term) => all.has(term));
    if (matches.length < minimum) return [];
    return [{ id: fact.id, score: matches.length / wanted.size, title: matches.filter((term) => subject.has(term)).length }];
  }).sort((a, b) => b.score - a.score || b.title - a.title || a.id.localeCompare(b.id)).map((item) => item.id);
}
