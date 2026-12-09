import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MemoryFeedback } from "./feedback";
import { MemoryStore, serializeFact } from "./store";
import { tempDir } from "./test-temp-dir";

const repoKey = "github.com/acme/api";
const input = { scope: "repo" as const, repoKey, type: "howto", subject: "private subject", body: "Private body stays in memory files.", supersedes: null, source: { by: "user" as const, provider: null, branch: null, commit: null }, citations: [] };
const at = "2026-12-09T00:00:00.000Z";

describe("explicit local memory feedback", () => {
  it("closes admission and waits for an accepted write before shutdown completes", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const fact = await store.create(input);
    const feedback = new MemoryFeedback(root, store, () => at);
    const list = store.list.bind(store);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    // Gate scheduling only; membership still comes from the real on-disk store.
    vi.spyOn(store, "list").mockImplementationOnce(async (key) => { entered(); await gate; return list(key); });
    const write = feedback.set(repoKey, fact.id, "repo", "useful");
    await waiting;
    let closed = false;
    const closing = feedback.close().then(() => { closed = true; });
    await Promise.resolve();
    expect(closed).toBe(false);
    await expect(feedback.set(repoKey, fact.id, "repo", null)).rejects.toThrow("feedback is closed");
    release();
    await write;
    await closing;
    expect(JSON.parse(await readFile(join(root, "feedback.json"), "utf8"))).toMatchObject({ entries: [{ id: fact.id, vote: "useful" }] });
    await expect(feedback.forFacts(await store.list(repoKey))).rejects.toThrow("feedback is closed");
  });
  it("persists only scope, ID, vote and time privately without rewriting facts", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const fact = await store.create(input);
    const memoryPath = join(root, "repos", repoKey, `${fact.id}.md`);
    const before = await readFile(memoryPath, "utf8");
    const feedback = new MemoryFeedback(root, store, () => at);
    await feedback.set(repoKey, fact.id, "repo", "useful");
    expect(JSON.parse(await readFile(join(root, "feedback.json"), "utf8"))).toEqual({ version: 1, entries: [{ id: fact.id, scope: "repo", repoKey, vote: "useful", at }] });
    expect((await stat(join(root, "feedback.json"))).mode & 0o777).toBe(0o600);
    expect(await readFile(memoryPath, "utf8")).toBe(before);
    const listed = await store.list(repoKey);
    const reloaded = new MemoryFeedback(root, store);
    expect(reloaded.of(await reloaded.forFacts(listed), listed[0])).toEqual({ vote: "useful", at });
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps concurrent updates, replaces one vote and clears only its scoped owner", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const first = await store.create(input);
    const second = await store.create({ ...input, repoKey: "github.com/acme/web" });
    const feedback = new MemoryFeedback(root, store, () => at);
    await Promise.all([feedback.set(repoKey, first.id, "repo", "useful"), feedback.set("github.com/acme/web", second.id, "repo", "not-useful")]);
    expect(JSON.parse(await readFile(join(root, "feedback.json"), "utf8"))).toMatchObject({ entries: [{ id: first.id, vote: "useful" }, { id: second.id, vote: "not-useful" }] });
    await feedback.set(repoKey, first.id, "repo", "not-useful");
    await feedback.set(repoKey, first.id, "repo", null);
    expect(JSON.parse(await readFile(join(root, "feedback.json"), "utf8"))).toMatchObject({ entries: [{ id: second.id, vote: "not-useful" }] });
  });

  it("retains the 5000 newest votes and rejects unknown versions without overwriting", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const fact = await store.create(input);
    const entries = Array.from({ length: 5_000 }, (_, index) => ({ id: String(index).padStart(26, "0"), scope: "global", repoKey: null, vote: "useful", at: "2026-12-08T00:00:00.000Z" }));
    await writeFile(join(root, "feedback.json"), JSON.stringify({ version: 1, entries }));
    const feedback = new MemoryFeedback(root, store, () => at);
    await feedback.set(repoKey, fact.id, "repo", "useful");
    const saved = JSON.parse(await readFile(join(root, "feedback.json"), "utf8"));
    expect(saved.entries).toHaveLength(5_000);
    expect(saved.entries[0].id).toBe("00000000000000000000000001");
    expect(saved.entries[4_999]).toEqual({ id: fact.id, scope: "repo", repoKey, vote: "useful", at });
    await writeFile(join(root, "feedback.json"), '{"version":2,"entries":[]}');
    await expect(feedback.set(repoKey, fact.id, "repo", null)).rejects.toThrow("Restore a valid backup, or move the file aside");
    expect(await readFile(join(root, "feedback.json"), "utf8")).toBe('{"version":2,"entries":[]}');
  });

  it("reports malformed feedback with recovery guidance and leaves it intact", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const fact = await store.create(input);
    await writeFile(join(root, "feedback.json"), "{");
    const feedback = new MemoryFeedback(root, store);
    await expect(feedback.forFacts(await store.list(repoKey))).rejects.toThrow("feedback.json is invalid");
    await expect(feedback.set(repoKey, fact.id, "repo", "useful")).rejects.toThrow("memories are unchanged");
    expect(await readFile(join(root, "feedback.json"), "utf8")).toBe("{");
  });

  it("never collides when a global and project fact have the same ID", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const global = await store.create({ ...input, scope: "global", repoKey: null });
    const project = await store.create(input);
    await writeFile(join(root, "repos", repoKey, `${project.id}.md`), serializeFact({ ...project, id: global.id }));
    const feedback = new MemoryFeedback(root, store, () => at);
    await feedback.set(repoKey, global.id, "global", "useful");
    await feedback.set(repoKey, global.id, "repo", "not-useful");
    expect(JSON.parse(await readFile(join(root, "feedback.json"), "utf8"))).toEqual({ version: 1, entries: [
      { id: global.id, scope: "global", repoKey: null, vote: "useful", at },
      { id: global.id, scope: "repo", repoKey, vote: "not-useful", at },
    ] });
    await feedback.set(repoKey, global.id, "repo", null);
    expect(JSON.parse(await readFile(join(root, "feedback.json"), "utf8"))).toMatchObject({ entries: [{ scope: "global", vote: "useful" }] });
  });

  it("rejects invalid IDs, scope, vote and project keys before creating a file", async () => {
    const root = tempDir("feedback-");
    const store = new MemoryStore(root);
    const feedback = new MemoryFeedback(root, store);
    await expect(feedback.set(repoKey, "../not-a-fact", "repo", "useful")).rejects.toThrow();
    await expect(feedback.set("../outside", "00000000000000000000000001", "repo", "useful")).rejects.toThrow();
    await expect(feedback.set(repoKey, "00000000000000000000000001", "other" as "repo", "useful")).rejects.toThrow();
    await expect(feedback.set(repoKey, "00000000000000000000000001", "repo", "other" as "useful")).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
});
