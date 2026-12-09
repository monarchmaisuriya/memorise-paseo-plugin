import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { factFeedbackSchema, factIdSchema, feedbackVoteSchema, repoKeySchema, scopeSchema, type FactFeedback, type FactListItem, type FeedbackVote, type Scope } from "../shared/memory";
import type { MemoryStore } from "./store";

export const MAX_FEEDBACK_ENTRIES = 5_000;
const targetSchema = z.discriminatedUnion("scope", [
  z.object({ id: factIdSchema, scope: z.literal("global"), repoKey: z.null() }),
  z.object({ id: factIdSchema, scope: z.literal("repo"), repoKey: repoKeySchema }),
]);
const entrySchema = z.intersection(targetSchema, factFeedbackSchema);
const fileSchema = z.object({ version: z.literal(1), entries: z.array(entrySchema).max(MAX_FEEDBACK_ENTRIES) }).strict();
type Entry = z.infer<typeof entrySchema>;
const keyOf = (target: { id: string; scope: Scope; repoKey: string | null }) => JSON.stringify([target.scope, target.scope === "global" ? null : target.repoKey, target.id]);

// Explicit local user votes only. Memory text, usage, ranking and evaluation never enter this file.
export class MemoryFeedback {
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly path: string;

  constructor(private readonly root: string, private readonly store: MemoryStore, private readonly now = () => new Date().toISOString()) {
    this.path = join(root, "feedback.json");
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Memorise feedback is closed; reload the plugin and retry."));
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.queue;
  }

  private async read(): Promise<Entry[]> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (Reflect.get(Object(error), "code") === "ENOENT") return [];
      throw new Error("Could not read Memorise feedback.json; check its file permissions and retry.", { cause: error });
    }
    try {
      const { entries } = fileSchema.parse(JSON.parse(text));
      if (new Set(entries.map(keyOf)).size !== entries.length) throw new Error("Duplicate scoped fact IDs");
      return entries;
    } catch (error) {
      throw new Error("Memorise feedback.json is invalid or has an unsupported version. Restore a valid backup, or move the file aside to start fresh; memories are unchanged.", { cause: error });
    }
  }

  forFacts(facts: readonly FactListItem[]): Promise<Map<string, FactFeedback>> {
    return this.serialize(async () => {
      const current = new Set(facts.filter((fact) => fact.status === "active" && !fact.superseded).map(keyOf));
      return new Map((await this.read()).filter((entry) => current.has(keyOf(entry))).map((entry) => [keyOf(entry), { vote: entry.vote, at: entry.at }]));
    });
  }

  of(feedback: ReadonlyMap<string, FactFeedback>, fact: FactListItem): FactFeedback | null {
    return feedback.get(keyOf(fact)) ?? null;
  }

  set(repoKey: string | null, id: string, scope: Scope, vote: FeedbackVote | null): Promise<FactFeedback | null> {
    return this.serialize(async () => {
      factIdSchema.parse(id);
      scopeSchema.parse(scope);
      feedbackVoteSchema.nullable().parse(vote);
      if (repoKey !== null) repoKeySchema.parse(repoKey);
      // Membership is a snapshot, not a lock on MemoryStore's separate mutation queue. A concurrent
      // deletion can leave an inert vote; reads filter it out and feedback never writes facts.
      const fact = (await this.store.list(scope === "global" ? null : repoKey)).find((item) => item.id === id && item.scope === scope && item.repoKey === (scope === "global" ? null : repoKey));
      if (!fact || fact.status !== "active" || fact.superseded) throw new Error("Feedback requires a current active memory in the chosen scope. Refresh the memory list.");
      const target = targetSchema.parse({ id: fact.id, scope: fact.scope, repoKey: fact.repoKey });
      const entries = (await this.read()).filter((entry) => keyOf(entry) !== keyOf(target));
      const feedback = vote === null ? null : factFeedbackSchema.parse({ vote, at: this.now() });
      if (feedback) entries.push({ ...target, ...feedback });
      // Newest votes win; stable ordering breaks equal-time ties in update order.
      entries.sort((a, b) => a.at.localeCompare(b.at));
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const temp = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify({ version: 1, entries: entries.slice(-MAX_FEEDBACK_ENTRIES) }), { mode: 0o600, flag: "wx" });
      await rename(temp, this.path);
      return feedback;
    });
  }
}
