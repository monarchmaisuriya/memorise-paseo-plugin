import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type NewProposal, ProposalStore } from "./proposals";
import { MemoryStore } from "./store";
import { tempDir } from "./test-temp-dir";

const repoKey = "github.com/acme/api";
const suggestion = (subject: string): NewProposal => ({ repoKey, kind: "new", targets: [], type: "howto", subject, body: `Run make ${subject}.`, paths: [], reason: "", source: { from: "capture", agentId: "a", provider: "codex", model: null } });

const faults = vi.hoisted(() => ({ publish: false, cleanup: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rename: async (...args: Parameters<typeof fs.rename>) => {
    if (faults.publish && String(args[0]).includes("/.reviews/") && String(args[0]).endsWith(".tmp")) throw new Error("publication failed");
    return fs.rename(...args);
  }, rm: async (...args: Parameters<typeof fs.rm>) => {
    if (faults.cleanup && String(args[0]).includes("/proposals/")) throw new Error("cleanup failed");
    return fs.rm(...args);
  } };
});
afterEach(() => { faults.publish = false; faults.cleanup = false; });

async function memory(store: MemoryStore, body: string, key = repoKey) {
  return store.create({ scope: "repo", repoKey: key, type: "howto", subject: body, body, supersedes: null, source: { by: "user", provider: null, branch: null, commit: null }, citations: [] });
}

describe("repeat-safe review", () => {
  it("leaves both merge targets current if publication fails and publishes one result on retry", async () => {
    const root = tempDir("review-merge-");
    const store = new MemoryStore(root);
    const a = await memory(store, "First.");
    const b = await memory(store, "Second.");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([{ ...suggestion("combined"), kind: "merge", targets: [a.id, b.id] }], await store.list(repoKey));
    faults.publish = true;
    await expect(proposals.approve(proposal.id, repoKey, store, {})).rejects.toThrow("publication failed");
    expect((await new MemoryStore(root).list(repoKey)).filter((fact) => !fact.superseded).map((fact) => fact.body)).toEqual(["First.", "Second."]);
    faults.publish = false;
    await proposals.approve(proposal.id, repoKey, store, {});
    expect((await new MemoryStore(root).list(repoKey)).filter((fact) => !fact.superseded).map((fact) => fact.body)).toEqual(["Run make combined."]);
  });

  it("keeps completed approval identity after cleanup failure and deletion", async () => {
    const root = tempDir("review-cleanup-");
    const proposals = new ProposalStore(root);
    const store = new MemoryStore(root);
    const [proposal] = await proposals.add([suggestion("test")], []);
    faults.cleanup = true;
    await expect(proposals.approve(proposal.id, repoKey, store, {})).rejects.toThrow("cleanup failed");
    faults.cleanup = false;
    await new ProposalStore(root).approve(proposal.id, repoKey, new MemoryStore(root), {});
    expect(await store.list(repoKey)).toHaveLength(1);
    await store.setPinned(proposal.id, repoKey, true);
    await store.delete(proposal.id, repoKey);
    await new ProposalStore(root).approve(proposal.id, repoKey, new MemoryStore(root), {});
    expect(await store.list(repoKey)).toEqual([]);
  });

  it("refuses a merge targeting another project without changing either project", async () => {
    const root = tempDir("review-scope-");
    const store = new MemoryStore(root);
    const own = await memory(store, "Own.");
    const other = await memory(store, "Other.", "github.com/acme/web");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([{ ...suggestion("combined"), kind: "merge", targets: [own.id, other.id] }], await store.list(repoKey));
    await expect(proposals.approve(proposal.id, repoKey, store, {})).rejects.toThrow("not a current active memory");
    expect((await store.list(repoKey)).map((fact) => fact.body)).toEqual(["Own."]);
    expect((await store.list("github.com/acme/web")).map((fact) => fact.body)).toEqual(["Other."]);
  });

  it("preserves review receipts and original evidence when a project key is consolidated", async () => {
    const root = tempDir("review-consolidate-");
    const store = new MemoryStore(root);
    const proposals = new ProposalStore(root);
    const evidence = [{ kind: "project" as const, repoKey, path: "README.md", hash: "a".repeat(64), at: "2026-12-03T06:00:00.000Z" }];
    const [proposal] = await proposals.add([{ ...suggestion("test"), evidence }], []);
    await proposals.approve(proposal.id, repoKey, store, {});
    await store.setPinned(proposal.id, repoKey, true);
    await store.mergeRepo(repoKey, "github.com/acme/new");
    expect(await store.reviewed(proposal.id, "github.com/acme/new")).toBe(true);
    expect(await store.get(proposal.id, "github.com/acme/new")).toMatchObject({ pinned: true, evidence });
    await store.delete(proposal.id, "github.com/acme/new");
    await new ProposalStore(root).approve(proposal.id, "github.com/acme/new", new MemoryStore(root), {});
    expect(await store.list("github.com/acme/new")).toEqual([]);
  });

  it("publishes neither migrated merge targets nor a receipt when consolidation publication fails", async () => {
    const root = tempDir("review-migrate-fault-");
    const store = new MemoryStore(root);
    const proposals = new ProposalStore(root);
    const a = await memory(store, "First.");
    const b = await memory(store, "Second.");
    const [proposal] = await proposals.add([{ ...suggestion("combined"), kind: "merge", targets: [a.id, b.id] }], await store.list(repoKey));
    await proposals.approve(proposal.id, repoKey, store, {});
    faults.publish = true;
    await expect(store.mergeRepo(repoKey, "github.com/acme/new")).rejects.toThrow("publication failed");
    expect(await new MemoryStore(root).list("github.com/acme/new")).toEqual([]);
    expect(await store.reviewed(proposal.id, "github.com/acme/new")).toBe(false);
    expect((await store.list(repoKey)).filter((fact) => !fact.superseded).map((fact) => fact.body)).toEqual(["Run make combined."]);
    faults.publish = false;
    await store.mergeRepo(repoKey, "github.com/acme/new");
    expect((await new MemoryStore(root).list("github.com/acme/new")).filter((fact) => !fact.superseded).map((fact) => fact.body)).toEqual(["Run make combined."]);
    expect(await store.reviewed(proposal.id, "github.com/acme/new")).toBe(true);
  });

  it("serializes concurrent approvals into one result and rejects a later conflicting decision", async () => {
    const root = tempDir("review-concurrent-");
    const store = new MemoryStore(root);
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([suggestion("test")], []);
    await Promise.all([proposals.approve(proposal.id, repoKey, store, {}), proposals.approve(proposal.id, repoKey, store, {})]);
    expect(await store.list(repoKey)).toHaveLength(1);
    await expect(proposals.reject(proposal.id, repoKey)).rejects.toThrow("No suggestion");
  });

  it("does not reimport a deleted destination memory after interrupted source cleanup", async () => {
    const root = tempDir("review-transfer-retry-");
    const store = new MemoryStore(root);
    const original = await memory(store, "Never resurrect.");
    await store.mergeRepo(repoKey, "github.com/acme/new");
    const path = join(root, "repos", ...repoKey.split("/"), `${original.id}.md`);
    await rename(`${path}.merged`, path);
    await store.delete(original.id, "github.com/acme/new");
    await new MemoryStore(root).mergeRepo(repoKey, "github.com/acme/new");
    expect(await new MemoryStore(root).list("github.com/acme/new")).toEqual([]);
  });

  it("retains combined evidence through review and edit but strips it on a global move", async () => {
    const root = tempDir("review-evidence-");
    const store = new MemoryStore(root);
    const proposals = new ProposalStore(root);
    const evidence = [{ kind: "project" as const, repoKey, path: "README.md", hash: "a".repeat(64), at: "2026-12-03T06:00:00.000Z" }];
    const [proposal] = await proposals.add([{ ...suggestion("test"), evidence }], []);
    await proposals.approve(proposal.id, repoKey, store, {});
    const edited = await store.supersede(proposal.id, repoKey, { body: "Revised." });
    expect(edited.evidence).toEqual(evidence);
    const global = await store.move(edited.id, repoKey, "global");
    expect(global.evidence).toBeUndefined();
    expect(global.mergedFrom).toBeUndefined();
  });

  it("rejects duplicate merge targets without mutating a memory", async () => {
    const root = tempDir("review-duplicate-");
    const store = new MemoryStore(root);
    const original = await memory(store, "Keep.");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([{ ...suggestion("combined"), kind: "merge", targets: [original.id, original.id] }], await store.list(repoKey));
    await expect(proposals.approve(proposal.id, repoKey, store, {})).rejects.toThrow("invalid targets");
    expect((await store.list(repoKey)).map((fact) => fact.body)).toEqual(["Keep."]);
  });

  it("rejects a misplaced proposal whose embedded project differs from the requested project", async () => {
    const root = tempDir("review-misplaced-");
    const store = new MemoryStore(root);
    const foreign = await memory(store, "Foreign.", "github.com/acme/web");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([{ ...suggestion("replacement"), repoKey: "github.com/acme/web", kind: "replace", targets: [foreign.id] }], []);
    const dir = join(root, "proposals", ...repoKey.split("/"));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${proposal.id}.json`), JSON.stringify(proposal));
    await expect(proposals.approve(proposal.id, repoKey, store, {})).rejects.toThrow("belongs to");
    expect((await store.list("github.com/acme/web")).map((fact) => fact.body)).toEqual(["Foreign."]);
  });

  it("finds both predecessor branches and the current successor from any merge input", async () => {
    const root = tempDir("review-branches-");
    const store = new MemoryStore(root);
    const a = await memory(store, "First.");
    const b = await memory(store, "Second.");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([{ ...suggestion("combined"), kind: "merge", targets: [a.id, b.id] }], await store.list(repoKey));
    await proposals.approve(proposal.id, repoKey, store, {});
    expect((await store.history(proposal.id, repoKey)).map((fact) => fact.body)).toEqual(["Run make combined.", "First.", "Second."]);
    expect((await store.history(b.id, repoKey)).map((fact) => fact.body)).toEqual(["Run make combined.", "First.", "Second."]);
  });

  it("keeps project rejections when an alias is consolidated", async () => {
    const root = tempDir("review-rejection-move-");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([suggestion("test")], []);
    await proposals.reject(proposal.id, repoKey);
    await proposals.mergeRepo(repoKey, "github.com/acme/new", []);
    expect(await proposals.add([{ ...suggestion("test"), repoKey: "github.com/acme/new" }], [])).toEqual([]);
  });

  it("keeps a new rejection inside its project", async () => {
    const root = tempDir("review-rejection-");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([suggestion("test")], []);
    await proposals.reject(proposal.id, repoKey);
    expect(await proposals.add([{ ...suggestion("test"), repoKey: "github.com/acme/web" }], [])).toHaveLength(1);
  });

  it("keeps merge links through controls, edits and revert, then deletes the complete predecessor graph", async () => {
    const root = tempDir("review-history-");
    const proposals = new ProposalStore(root);
    const store = new MemoryStore(root);
    const a = await memory(store, "First.");
    const b = await memory(store, "Second.");
    const [proposal] = await proposals.add([{ ...suggestion("combined"), kind: "merge", targets: [a.id, b.id] }], await store.list(repoKey));
    await proposals.approve(proposal.id, repoKey, store, {});
    await store.markUsed(proposal.id, repoKey);
    await store.setPinned(proposal.id, repoKey, true);
    await store.retire(proposal.id, repoKey);
    await store.restore(proposal.id, repoKey);
    const edited = await store.supersede(proposal.id, repoKey, { body: "Edited." });
    const reverted = await store.revert(edited.id, proposal.id, repoKey, edited.source);
    expect((await new MemoryStore(root).list(repoKey)).filter((fact) => !fact.superseded).map((fact) => fact.body)).toEqual(["Run make combined."]);
    await store.delete(reverted.id, repoKey);
    expect(await new MemoryStore(root).list(repoKey)).toEqual([]);
  });

  it("does not create another memory when approval is repeated after restarting the stores", async () => {
    const root = tempDir("review-restart-");
    const proposals = new ProposalStore(root);
    const [proposal] = await proposals.add([suggestion("test")], []);
    await proposals.approve(proposal.id, repoKey, new MemoryStore(root), {});
    await new ProposalStore(root).approve(proposal.id, repoKey, new MemoryStore(root), {});
    expect((await new MemoryStore(root).list(repoKey)).map((fact) => fact.body)).toEqual(["Run make test."]);
  });
});

describe("the order suggestions are listed in", () => {
  afterEach(() => vi.useRealTimers());

  it("is the order they were saved in, even when the clock does not move between saves", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-17T10:00:00.000Z") });
    // Ids from one millisecond compare randomly, so one run could pass by luck; twenty cannot.
    for (let run = 0; run < 20; run += 1) {
      const store = new ProposalStore(tempDir("proposal-order-"));
      await store.add([suggestion("test")], []);
      await store.add([suggestion("lint"), suggestion("build")], []);
      expect((await store.list(repoKey)).map((item) => item.subject)).toEqual(["test", "lint", "build"]);
    }
  });

  it("is by id for stored suggestions that share a time, whatever their file names", async () => {
    const root = tempDir("proposal-ties-");
    const store = new ProposalStore(root);
    const [first] = await store.add([suggestion("test")], []);
    const dir = join(root, "proposals", ...repoKey.split("/"));
    await mkdir(dir, { recursive: true });
    // Eight more with the same time as `first`. A folder's files come back in no promised order, and
    // these names are unrelated to the ids, so only a sort by id can list all nine in id order.
    const ids = ["7", "2", "9", "4", "1", "8", "3", "6"].map((digit) => `${first.id.slice(0, -1)}${digit}`.replace(/^./, digit));
    for (const [index, id] of ids.entries()) await writeFile(join(dir, `tied-${index}.json`), JSON.stringify({ ...first, id, subject: `tied ${index}` }));
    expect((await store.list(repoKey)).map((item) => item.id)).toEqual([first.id, ...ids].sort());
  });
});
