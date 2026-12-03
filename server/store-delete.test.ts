import { describe, expect, it, vi } from "vitest";
import { tempDir } from "./test-temp-dir";

// Fail the second removal, as a crash or a permission error partway through a delete would.
const removals = vi.hoisted(() => ({ count: 0, failAt: 2 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      removals.count += 1;
      if (removals.count === removals.failAt) throw new Error("simulated failure");
      return actual.rm(...args);
    },
  };
});

const { MemoryStore } = await import("./store");

describe("an interrupted delete", () => {
  it("never makes a replaced version current again", async () => {
    removals.count = 0;
    removals.failAt = 2;
    const store = new MemoryStore(tempDir("memorise-"));
    const source = { by: "user" as const, provider: null, branch: null, commit: null };
    const v1 = await store.create({ scope: "repo", repoKey: "github.com/acme/api", type: "howto", subject: "s", body: "v1", supersedes: null, source, citations: [] });
    const v2 = await store.supersede(v1.id, "github.com/acme/api", { body: "v2" });
    const v3 = await store.supersede(v2.id, "github.com/acme/api", { body: "v3" });
    await expect(store.delete(v3.id, "github.com/acme/api")).rejects.toThrow("simulated failure");
    const current = (await store.list("github.com/acme/api")).filter((fact) => !fact.superseded).map((fact) => fact.body);
    expect(current).toEqual(["v3"]);
  });

  it.each([1, 2, 3, 4, 5, 6])("does not expose nested merge predecessors or fallback copies when deletion stops at removal %s", async (failAt) => {
    const root = tempDir("merged-delete-");
    const store = new MemoryStore(root);
    const { ProposalStore } = await import("./proposals");
    const proposals = new ProposalStore(root);
    const repoKey = "github.com/acme/api";
    const source = { by: "user" as const, provider: null, branch: null, commit: null };
    const a = await store.create({ scope: "repo", repoKey, type: "howto", subject: "A", body: "A", supersedes: null, source, citations: [] });
    const b = await store.create({ scope: "repo", repoKey, type: "howto", subject: "B", body: "B", supersedes: null, source, citations: [] });
    const c = await store.create({ scope: "repo", repoKey, type: "howto", subject: "C", body: "C", supersedes: null, source, citations: [] });
    const input = { repoKey, kind: "merge" as const, type: "howto", paths: [], reason: "", source: { from: "tidy" as const, agentId: null, provider: "codex", model: null } };
    const [first] = await proposals.add([{ ...input, targets: [a.id, b.id], subject: "AB", body: "AB" }], await store.list(repoKey));
    await proposals.approve(first.id, repoKey, store, {});
    await store.setPinned(first.id, repoKey, true);
    const [second] = await proposals.add([{ ...input, targets: [first.id, c.id], subject: "ABC", body: "ABC" }], await store.list(repoKey));
    await proposals.approve(second.id, repoKey, store, {});
    await store.setPinned(second.id, repoKey, true);
    removals.count = 0;
    removals.failAt = failAt;
    await expect(store.delete(second.id, repoKey)).rejects.toThrow("simulated failure");
    expect((await new MemoryStore(root).list(repoKey)).filter((fact) => !fact.superseded).map((fact) => ({ body: fact.body, pinned: fact.pinned }))).toEqual([{ body: "ABC", pinned: true }]);
  });
});
