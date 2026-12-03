import { randomBytes } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { bodyLengthProblem, DEFAULT_BODY_CHARS, evidenceListSchema, type Fact, type FactListItem, factIdSchema, factSchema, type Proposal, repoKeySchema, type Scope } from "../shared/memory";
import { assertNoSecret } from "./secrets";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newFactId(now = Date.now()): string {
  let time = "";
  for (let value = now, i = 0; i < 10; i += 1, value = Math.floor(value / 32)) time = CROCKFORD[value % 32] + time;
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD[byte % 32]).join("");
  return time + random;
}

type Control = "pinned" | "activation" | "enabled" | "until";
export type Controls = Partial<Pick<Fact, Control>>;
export type NewFact = Omit<Fact, "id" | "status" | "created" | "modified" | "lastUsed" | "paths" | Control> & Partial<Pick<Fact, "paths" | Control>>;

export class FactNotFoundError extends Error {
  constructor(id: string) {
    super(`No memory with id ${id} in this repo or in global memory`);
  }
}

// One fact per Markdown file: YAML frontmatter holds the metadata, the body is the fact itself.
export function serializeFact(fact: Fact): string {
  const { body, ...meta } = factSchema.parse(fact);
  return `---\n${stringify(meta)}---\n${body}\n`;
}

export function parseFact(text: string): Fact {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error("Expected YAML frontmatter between --- lines, followed by the fact text");
  return factSchema.parse({ ...Object(parse(match[1])), body: match[2].trim() });
}

function predecessors(fact: Fact): string[] {
  return [...(fact.supersedes ? [fact.supersedes] : []), ...(fact.mergedFrom ?? [])];
}

// The daemon-side plugin process is the only writer, so serializing inside it is enough to keep
// read-modify-write operations (use, retire, supersede) from interleaving.
export class MemoryStore {
  private queue: Promise<unknown> = Promise.resolve();

  // The user's limit on a memory's text, read at each save so a settings change applies at once.
  constructor(
    readonly root: string,
    private readonly maxBodyChars: () => number | Promise<number> = () => DEFAULT_BODY_CHARS,
  ) {}

  private async checkBody(body: string): Promise<void> {
    const problem = bodyLengthProblem(body, await this.maxBodyChars());
    if (problem) throw new Error(problem);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private dirFor(scope: Scope, repoKey: string | null): string {
    if (scope === "global") return join(this.root, "global");
    return join(this.root, "repos", ...repoKeySchema.parse(repoKey).split("/"));
  }

  private async readFlatDir(dir: string): Promise<Fact[]> {
    const names = await readdir(dir).catch((error: unknown) => {
      if (Reflect.get(Object(error), "code") === "ENOENT") return [];
      throw error;
    });
    const facts: Fact[] = [];
    for (const name of names) {
      if (!name.endsWith(".md")) continue;
      const path = join(dir, name);
      try {
        facts.push(parseFact(await readFile(path, "utf8")));
      } catch (error) {
        // One hand-edited file with a mistake must not hide every other memory; it is reported instead.
        console.error(`[memorise] skipped unreadable memory file ${path}: ${String(error)}`);
      }
    }
    return facts;
  }

  private async reviewDirs(dir: string): Promise<string[]> {
    const reviews = join(dir, ".reviews");
    const entries = await readdir(reviews, { withFileTypes: true }).catch((error: unknown) => {
      if (Reflect.get(Object(error), "code") === "ENOENT") return [];
      throw error;
    });
    return entries.filter((entry) => entry.isDirectory() && (factIdSchema.safeParse(entry.name).success || /^migration-[0-9A-HJKMNP-TV-Z]{26}$/.test(entry.name))).map((entry) => join(reviews, entry.name));
  }

  private async readDir(dir: string): Promise<Fact[]> {
    const facts = new Map<string, Fact>();
    for (const review of await this.reviewDirs(dir)) for (const fact of await this.readFlatDir(review)) facts.set(fact.id, fact);
    // A later control change or retirement of the same version overrides its committed copy.
    for (const fact of await this.readFlatDir(dir)) facts.set(fact.id, fact);
    return [...facts.values()];
  }

  async reviewed(id: string, repoKey: string): Promise<boolean> {
    const dir = this.dirFor("repo", repoKey);
    const path = join(dir, ".reviews", factIdSchema.parse(id), "receipt.json");
    const text = await readFile(path, "utf8").catch((error: unknown) => {
      if (Reflect.get(Object(error), "code") === "ENOENT") return null;
      throw error;
    });
    if (text === null) {
      for (const review of await this.reviewDirs(dir)) {
        if (!(review.split(/[/\\]/).at(-1) ?? "").startsWith("migration-")) continue;
        const receipts = JSON.parse(await readFile(join(review, "receipts.json"), "utf8"));
        if (!Array.isArray(receipts) || receipts.some((item) => typeof item !== "string" || !factIdSchema.safeParse(item).success)) throw new Error(`Invalid migrated review receipts in ${review}`);
        if (receipts.includes(id)) return true;
      }
      return false;
    }
    const receipt = JSON.parse(text);
    if (receipt.id !== id || receipt.repoKey !== repoKey) throw new Error(`Review receipt ${id} does not belong to ${repoKey}`);
    return true;
  }

  // Publish one successor with every predecessor link. Readers cannot see a partial merge, and
  // the receipt survives cleanup or deletion so repeating approval never recreates a memory.
  approve(proposal: Proposal, edits: { subject?: string; body?: string; paths?: string[] }, by: "captured" | "auto", expectedRepoKey: string): Promise<void> {
    return this.serialize(async () => {
      const { id, repoKey, targets, kind } = proposal;
      if (repoKey !== expectedRepoKey) throw new Error(`Suggestion ${id} belongs to ${repoKey}, not ${expectedRepoKey}`);
      if (await this.reviewed(id, repoKey)) return;
      const expected = kind === "new" ? targets.length === 0 : kind === "merge" ? targets.length >= 2 : targets.length === 1;
      if (!expected || new Set(targets).size !== targets.length) throw new Error(`Suggestion ${id} has invalid targets for ${kind}`);
      const all = await this.list(repoKey);
      const originals = targets.map((target) => {
        const fact = all.find((entry) => entry.id === target && entry.scope === "repo" && entry.repoKey === repoKey);
        if (!fact || fact.status !== "active" || fact.superseded) throw new Error(`Suggestion target ${target} is not a current active memory in ${repoKey}`);
        return fact;
      });
      const now = new Date().toISOString();
      const first = originals[0];
      const body = edits.body ?? proposal.body;
      await this.checkBody(body);
      const citations = [...new Map(originals.flatMap((fact) => fact.citations).map((citation) => [JSON.stringify(citation), citation])).values()];
      const evidence = evidenceListSchema.parse([...new Map([...originals.flatMap((fact) => fact.evidence ?? []), ...(proposal.evidence ?? [])].map((item) => [JSON.stringify(item), item])).values()]);
      const fact = factSchema.parse({
        ...first, id, scope: "repo", repoKey, type: first?.type ?? proposal.type,
        subject: edits.subject ?? proposal.subject, body, paths: edits.paths ?? proposal.paths,
        status: kind === "retire" ? "retired" : "active", supersedes: targets[0] ?? null,
        mergedFrom: targets.slice(1), created: now, modified: now, lastUsed: now,
        source: { by, provider: proposal.source.provider, branch: null, commit: null }, citations,
        ...(evidence.length ? { evidence } : {}),
      });
      assertNoSecret(fact.subject, fact.body, JSON.stringify(fact.evidence ?? []));
      if (fact.activation === "files" && fact.paths.length === 0) throw new Error("A memory shown for matching files needs at least one file pattern");
      const reviews = join(this.dirFor("repo", repoKey), ".reviews");
      await mkdir(reviews, { recursive: true, mode: 0o700 });
      const staging = join(reviews, `.${id}.${randomBytes(4).toString("hex")}.tmp`);
      await mkdir(staging, { mode: 0o700 });
      await writeFile(join(staging, `${id}.md`), serializeFact(fact), { mode: 0o600 });
      await writeFile(join(staging, "receipt.json"), JSON.stringify({ id, repoKey }), { mode: 0o600 });
      await rename(staging, join(reviews, id));
    });
  }

  // Global facts plus the repo's facts. A fact is superseded when another fact names it.
  async list(repoKey: string | null): Promise<FactListItem[]> {
    const facts = [...(await this.readDir(this.dirFor("global", null))), ...(repoKey ? await this.readDir(this.dirFor("repo", repoKey)) : [])];
    const replaced = new Set(facts.flatMap(predecessors));
    return facts.map((fact) => ({ ...fact, superseded: replaced.has(fact.id) }));
  }

  async get(id: string, repoKey: string | null): Promise<FactListItem> {
    factIdSchema.parse(id);
    const fact = (await this.list(repoKey)).find((candidate) => candidate.id === id);
    if (!fact) throw new FactNotFoundError(id);
    return fact;
  }

  private pathFor(fact: Fact): string {
    return join(this.dirFor(fact.scope, fact.repoKey), `${fact.id}.md`);
  }

  private async save(fact: Fact): Promise<Fact> {
    assertNoSecret(JSON.stringify(fact.evidence ?? []));
    // Every write passes here, so a fact can never be left listed for files without any paths.
    if (fact.activation === "files" && fact.paths.length === 0) throw new Error(`Memory "${fact.subject}" is set to show only when matching files change, but it is about no files; add a file pattern or choose another option`);
    await mkdir(this.dirFor(fact.scope, fact.repoKey), { recursive: true });
    const path = this.pathFor(fact);
    const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, serializeFact(fact), { encoding: "utf8", mode: 0o600 });
    await rename(temp, path);
    return fact;
  }

  create(input: NewFact): Promise<Fact> {
    return this.serialize(async () => {
      await this.checkBody(input.body);
      const now = new Date().toISOString();
      return this.save(factSchema.parse({ ...input, id: newFactId(), status: "active", created: now, modified: now, lastUsed: now }));
    });
  }

  // An update is one new file naming the old one, so a crash cannot leave two current versions.
  supersede(id: string, repoKey: string | null, change: Partial<Pick<Fact, "subject" | "body" | "type" | "citations" | "evidence" | "paths" | "source" | Control>>): Promise<Fact> {
    return this.serialize(async () => {
      const old = await this.get(id, repoKey);
      if (old.superseded) throw new Error(`Memory ${id} was already replaced by a newer version; update that one instead`);
      if (old.status === "retired") throw new Error(`Memory ${id} is retired`);
      // Only new text is checked, so an older memory longer than a lowered limit can still be edited otherwise.
      if (change.body !== undefined && change.body.trim() !== old.body) await this.checkBody(change.body);
      const now = new Date().toISOString();
      const { superseded: _superseded, ...base } = old;
      return this.save(factSchema.parse({ ...base, ...change, id: newFactId(), supersedes: old.id, mergedFrom: undefined, status: "active", created: now, modified: now, lastUsed: now }));
    });
  }

  retire(id: string, repoKey: string | null): Promise<Fact> {
    return this.serialize(async () => {
      const { superseded: _superseded, ...fact } = await this.get(id, repoKey);
      return this.save({ ...fact, status: "retired", modified: new Date().toISOString() });
    });
  }

  // The version chain a fact belongs to, newest first; any version's id finds the whole chain.
  async history(id: string, repoKey: string | null): Promise<FactListItem[]> {
    const facts = await this.list(repoKey);
    const byId = new Map(facts.map((fact) => [fact.id, fact]));
    const newer = new Map(facts.flatMap((fact) => predecessors(fact).map((previous) => [previous, fact] as const)));
    let head = byId.get(factIdSchema.parse(id));
    if (!head) throw new FactNotFoundError(id);
    // A hand-edited file could link versions in a loop; each id is visited once.
    const seen = new Set<string>();
    while (newer.has(head.id) && !seen.has(head.id)) {
      seen.add(head.id);
      head = newer.get(head.id) as FactListItem;
    }
    const chain: FactListItem[] = [];
    const visit = (fact: FactListItem) => {
      if (chain.some((item) => item.id === fact.id)) return;
      chain.push(fact);
      for (const previous of predecessors(fact)) {
        const old = byId.get(previous);
        if (old) visit(old);
      }
    };
    visit(head);
    return chain;
  }

  // A new version whose content copies an older one; nothing is overwritten.
  async revert(id: string, versionId: string, repoKey: string | null, source: Fact["source"]): Promise<Fact> {
    const chain = await this.history(id, repoKey);
    if (chain[0].id !== id) throw new Error(`Memory ${id} was already replaced by a newer version; revert from that one instead`);
    const version = chain.find((fact) => fact.id === versionId);
    if (!version) throw new Error(`Version ${versionId} is not in the history of memory ${id}`);
    if (version.id === id) throw new Error(`Version ${versionId} is already the current one`);
    const { subject, body, type, paths, citations, evidence } = version;
    return this.supersede(id, repoKey, { subject, body, type, paths, citations, evidence, source });
  }

  // Moves a fact between a repo and global. A global fact is listed in every repo, so the moved fact
  // is a new fact rather than a new version: a version link would hide the original only in this
  // repo. The original is retired; if that fails, the copy is removed so only one stays current.
  // Citations point at one repo's files, so a fact made global drops them.
  move(id: string, repoKey: string | null, to: Scope): Promise<Fact> {
    return this.serialize(async () => {
      const { superseded, ...fact } = await this.get(id, repoKey);
      if (superseded) throw new Error(`Memory ${id} was already replaced by a newer version; move that one instead`);
      if (fact.status === "retired") throw new Error(`Memory ${id} is retired`);
      if (fact.scope === to) throw new Error(`Memory ${id} is already ${to === "global" ? "global" : "a project memory"}`);
      if (to === "repo" && !repoKey) throw new Error("Choose a project to move this memory into");
      const now = new Date().toISOString();
      const copy = await this.save(
        factSchema.parse({ ...fact, id: newFactId(), scope: to, repoKey: to === "repo" ? repoKey : null, citations: to === "global" ? [] : fact.citations, evidence: to === "global" ? undefined : fact.evidence, supersedes: null, mergedFrom: undefined, created: now, modified: now, lastUsed: now }),
      );
      try {
        await this.save({ ...fact, status: "retired", modified: now });
      } catch (error) {
        await rm(this.pathFor(copy), { force: true });
        throw error;
      }
      return copy;
    });
  }

  // Current facts (not replaced) for global and each repo, by status, for the manager's repo list.
  async summaries(): Promise<{ repoKey: string | null; active: number; retired: number; lastModified: string | null }[]> {
    const summarize = (repoKey: string | null, facts: Fact[]) => {
      const replaced = new Set(facts.flatMap(predecessors));
      const current = facts.filter((fact) => !replaced.has(fact.id));
      const lastModified = current.map((fact) => fact.modified).sort().at(-1) ?? null;
      return { repoKey, active: current.filter((fact) => fact.status === "active").length, retired: current.filter((fact) => fact.status === "retired").length, lastModified };
    };
    const repos = await this.repoKeys();
    return [summarize(null, await this.readDir(this.dirFor("global", null))), ...(await Promise.all(repos.map(async (key) => summarize(key, await this.readDir(this.dirFor("repo", key))))))];
  }

  // Undoes a retire, from the Memory panel.
  restore(id: string, repoKey: string | null): Promise<Fact> {
    return this.serialize(async () => {
      const { superseded: _superseded, ...fact } = await this.get(id, repoKey);
      const now = new Date().toISOString();
      return this.save({ ...fact, status: "active", modified: now, lastUsed: now });
    });
  }

  // Moves a project's memories from a key it no longer goes by into the key it now means. Each is
  // written under the new key first, then its old file is renamed aside with ".merged", never deleted.
  // One already under the new key (copied before its rename failed) is not copied again, as it may
  // have been retired or pinned there since. A file that cannot be moved is reported and left; the
  // others still move. Returns how many moved.
  mergeRepo(from: string, into: string): Promise<number> {
    return this.serialize(async () => {
      const dir = this.dirFor("repo", from);
      const originals = await this.readDir(dir);
      const existing = new Set((await this.readDir(this.dirFor("repo", into))).map((fact) => fact.id));
      const transferred = new Set<string>();
      for (const review of await this.reviewDirs(this.dirFor("repo", into))) {
        if (!(review.split(/[/\\]/).at(-1) ?? "").startsWith("migration-")) continue;
        const transfer = JSON.parse(await readFile(join(review, "transfer.json"), "utf8"));
        if (typeof transfer.from !== "string" || !Array.isArray(transfer.ids) || transfer.ids.some((id: unknown) => !factIdSchema.safeParse(id).success)) throw new Error(`Invalid transfer record in ${review}`);
        if (transfer.from === from) for (const id of transfer.ids) transferred.add(id);
      }
      const incoming = originals.filter((fact) => !existing.has(fact.id) && !transferred.has(fact.id));
      const receipts = new Set<string>();
      for (const review of await this.reviewDirs(dir)) {
        const name = review.split(/[/\\]/).at(-1)!;
        if (name.startsWith("migration-")) {
          const ids: unknown = JSON.parse(await readFile(join(review, "receipts.json"), "utf8"));
          if (!Array.isArray(ids) || ids.some((id) => !factIdSchema.safeParse(id).success)) throw new Error(`Invalid migrated review receipts in ${review}`);
          for (const id of ids) receipts.add(id);
        } else if (await this.reviewed(name, from)) receipts.add(name);
      }
      for (const id of [...receipts]) if (await this.reviewed(id, into)) receipts.delete(id);
      if (incoming.length || receipts.size) {
        const reviews = join(this.dirFor("repo", into), ".reviews");
        await mkdir(reviews, { recursive: true, mode: 0o700 });
        const name = `migration-${newFactId()}`;
        const staging = join(reviews, `.${name}.tmp`);
        await mkdir(staging, { mode: 0o700 });
        for (const fact of incoming) await writeFile(join(staging, `${fact.id}.md`), serializeFact({ ...fact, repoKey: into }), { mode: 0o600 });
        await writeFile(join(staging, "receipts.json"), JSON.stringify([...receipts]), { mode: 0o600 });
        await writeFile(join(staging, "transfer.json"), JSON.stringify({ from, ids: originals.map((fact) => fact.id) }), { mode: 0o600 });
        await rename(staging, join(reviews, name));
      }
      for (const fact of originals) {
        try {
          for (const path of await this.pathsFor(fact)) await rename(path, `${path}.merged`);
        } catch (error) {
          console.error(`[memorise] could not move memory ${fact.id} from ${from} to ${into}: ${String(error)}`);
        }
      }
      return incoming.length;
    });
  }

  // Every repo key that has at least one fact file.
  async repoKeys(): Promise<string[]> {
    const keys: string[] = [];
    const walk = async (dir: string, segments: string[]): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      if ((entries.some((entry) => entry.isFile() && entry.name.endsWith(".md")) || (await this.reviewDirs(dir)).length > 0) && repoKeySchema.safeParse(segments.join("/")).success) keys.push(segments.join("/"));
      for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".")) await walk(join(dir, entry.name), [...segments, entry.name]);
    };
    await walk(join(this.root, "repos"), []);
    return keys;
  }

  // Controls change the fact in place, without a new version. Only the user sets them, from the
  // app; no agent tool reaches this.
  setControls(id: string, repoKey: string | null, controls: Controls): Promise<Fact> {
    return this.serialize(async () => {
      const { superseded: _superseded, ...fact } = await this.get(id, repoKey);
      return this.save(factSchema.parse({ ...fact, ...controls, modified: new Date().toISOString() }));
    });
  }

  setPinned(id: string, repoKey: string | null, pinned: boolean): Promise<Fact> {
    return this.setControls(id, repoKey, { pinned });
  }

  markUsed(id: string, repoKey: string | null): Promise<Fact> {
    return this.serialize(async () => {
      const { superseded: _superseded, ...fact } = await this.get(id, repoKey);
      return this.save({ ...fact, lastUsed: new Date().toISOString() });
    });
  }

  private async pathsFor(fact: Fact): Promise<string[]> {
    const dir = this.dirFor(fact.scope, fact.repoKey);
    // Remove fallback copies before the override, so interruption cannot reveal stale controls.
    const paths = [...(await this.reviewDirs(dir)).map((review) => join(review, `${fact.id}.md`)), join(dir, `${fact.id}.md`)];
    const found: string[] = [];
    for (const path of paths) {
      await access(path).then(() => found.push(path), (error: unknown) => {
        if (Reflect.get(Object(error), "code") !== "ENOENT") throw error;
      });
    }
    return found;
  }

  // Delete predecessors first and each fallback before its override. The current version therefore
  // continues hiding its history if removal stops midway. Review receipts contain no memory text.
  delete(id: string, repoKey: string | null): Promise<void> {
    return this.serialize(async () => {
      const byId = new Map((await this.list(repoKey)).map((fact) => [fact.id, fact]));
      const chain: FactListItem[] = [];
      const seen = new Set<string>();
      const visit = (next: string) => {
        const fact = byId.get(next);
        if (!fact || seen.has(next)) return;
        seen.add(next);
        for (const previous of predecessors(fact)) visit(previous);
        chain.push(fact);
      };
      visit(factIdSchema.parse(id));
      if (chain.length === 0) throw new FactNotFoundError(id);
      for (const fact of chain) for (const path of await this.pathsFor(fact)) await rm(path);
    });
  }
}
