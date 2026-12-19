import { mkdir } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { PaseoApi } from "./paseo-types";
import { tempDir } from "./test-temp-dir";
import { runWorker, workerWorkspace, workersDir, type WorkerJob } from "./workers";

const job: WorkerJob = { provider: "claude", model: "model", title: "test worker", prompt: "test", outputSchema: {}, timeoutMs: 100, notify: false };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function api(root: string) {
  const archived: string[] = [];
  const handle = { id: "exact-worker", waitForFinish: vi.fn(async () => ({ status: "idle", lastMessage: "reply" })), archive: vi.fn(async () => { archived.push("exact-worker"); }) };
  const create = vi.fn(async () => handle);
  const list = vi.fn(async () => ({ entries: [{ id: "workspace", workspaceDirectory: workersDir(root) }], pageInfo: { hasMore: false } }));
  const models = vi.fn(async () => ({ models: [{ id: "model", isDefault: true }] }));
  const createWorkspace = vi.fn(async () => ({ id: "workspace" }));
  const paseo = { workspaces: { list, create: createWorkspace, ref: () => ({ agents: { create } }) }, providers: { listModels: models } } as unknown as PaseoApi;
  return { paseo, handle, create, list, models, archived, createWorkspace };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("expires stalled workspace startup and releases its folder queue", async () => {
  const root = tempDir("worker-deadline-");
  await mkdir(workersDir(root));
  const fake = api(root);
  const listing = deferred<Awaited<ReturnType<typeof fake.list>>>();
  fake.list.mockReturnValueOnce(listing.promise);
  vi.useFakeTimers();
  let outcome = "pending";
  void runWorker(fake.paseo, root, job, () => {}).then(() => { outcome = "finished"; }, () => { outcome = "expired"; });
  await vi.waitFor(() => expect(fake.list).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(100);
  expect(outcome).toBe("expired");
  const next = runWorker(fake.paseo, root, job, () => {});
  await expect(next).resolves.toBe("reply");
  expect(fake.archived).toEqual(["exact-worker"]);
  listing.resolve({ entries: [], pageInfo: { hasMore: false } });
  await vi.advanceTimersByTimeAsync(0);
  expect(fake.create).toHaveBeenCalledTimes(1);
});

it("asks the daemon to archive the single-turn worker even after plugin unload", async () => {
  const root = tempDir("worker-autoarchive-");
  const fake = api(root);
  await expect(runWorker(fake.paseo, root, job, () => {})).resolves.toBe("reply");
  expect(fake.create).toHaveBeenCalledWith(expect.objectContaining({ autoArchive: true }));
});

it("archives the exact handle returned after creation expires", async () => {
  const root = tempDir("worker-late-");
  const fake = api(root);
  const creation = deferred<typeof fake.handle>();
  fake.create.mockReturnValueOnce(creation.promise);
  vi.useFakeTimers();
  let outcome = "pending";
  void runWorker(fake.paseo, root, job, () => {}).then(() => { outcome = "finished"; }, () => { outcome = "expired"; });
  await vi.waitFor(() => expect(fake.create).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(100);
  expect(outcome).toBe("expired");
  creation.resolve(fake.handle);
  await vi.advanceTimersByTimeAsync(0);
  expect(fake.archived).toEqual(["exact-worker"]);
  expect(fake.handle.waitForFinish).not.toHaveBeenCalled();
});

it("does not start an agent when model discovery finishes after the deadline", async () => {
  const root = tempDir("worker-model-");
  const fake = api(root);
  const models = deferred<{ models: { id: string; isDefault: boolean }[] }>();
  fake.models.mockReturnValueOnce(models.promise);
  vi.useFakeTimers();
  let outcome = "pending";
  void runWorker(fake.paseo, root, { ...job, model: "" }, () => {}).then(() => { outcome = "finished"; }, () => { outcome = "expired"; });
  await vi.waitFor(() => expect(fake.models).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(100);
  expect(outcome).toBe("expired");
  models.resolve({ models: [{ id: "model", isDefault: true }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(fake.create).not.toHaveBeenCalled();
});

it("keeps execution inside the remaining startup budget even when the SDK wait stalls", async () => {
  const root = tempDir("worker-wait-");
  const fake = api(root);
  const creation = deferred<typeof fake.handle>();
  fake.create.mockReturnValueOnce(creation.promise);
  fake.handle.waitForFinish.mockReturnValue(new Promise(() => {}));
  vi.useFakeTimers();
  let outcome = "pending";
  void runWorker(fake.paseo, root, job, () => {}).then(() => { outcome = "finished"; }, () => { outcome = "expired"; });
  await vi.waitFor(() => expect(fake.create).toHaveBeenCalledTimes(1), { interval: 1 });
  await vi.advanceTimersByTimeAsync(20);
  creation.resolve(fake.handle);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(80);
  expect(outcome).toBe("expired");
  expect(fake.archived).toEqual(["exact-worker"]);
});

it("reports unconfirmed termination instead of waiting forever for archive", async () => {
  const root = tempDir("worker-archive-");
  const fake = api(root);
  fake.handle.archive.mockReturnValue(new Promise(() => {}));
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
  let outcome = "pending";
  void runWorker(fake.paseo, root, job, () => {}).then((reply) => { outcome = reply; });
  await vi.waitFor(() => expect(fake.handle.archive).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(outcome).toBe("reply");
  expect(errors).toHaveBeenCalledWith(expect.stringContaining("exact-worker; termination is unconfirmed"));
});

it("ends permission backoff at the overall deadline", async () => {
  const root = tempDir("worker-permission-");
  const fake = api(root);
  fake.handle.waitForFinish.mockResolvedValue({ status: "permission", lastMessage: "" });
  vi.useFakeTimers();
  let outcome = "pending";
  void runWorker(fake.paseo, root, job, () => {}).then(() => { outcome = "finished"; }, () => { outcome = "expired"; });
  await vi.waitFor(() => expect(fake.handle.waitForFinish).toHaveBeenCalledTimes(1), { interval: 1 });
  await vi.advanceTimersByTimeAsync(100);
  expect(outcome).toBe("expired");
  expect(fake.archived).toEqual(["exact-worker"]);
});

it("does not admit agent creation after model discovery crosses the deadline before timers fire", async () => {
  const root = tempDir("worker-model-clock-");
  const fake = api(root);
  const models = deferred<Awaited<ReturnType<typeof fake.models>>>();
  fake.models.mockReturnValueOnce(models.promise);
  vi.useFakeTimers();
  const started = Date.now();
  const outcome = runWorker(fake.paseo, root, { ...job, model: "" }, () => {}).catch(() => "expired");
  await vi.waitFor(() => expect(fake.models).toHaveBeenCalledTimes(1), { interval: 1 });
  vi.setSystemTime(started + 101);
  models.resolve({ models: [{ id: "model", isDefault: true }] });
  expect(await outcome).toBe("expired");
  expect(fake.create).not.toHaveBeenCalled();
});

it("does not admit workspace creation after listing crosses the deadline before timers fire", async () => {
  const root = tempDir("worker-list-clock-");
  const fake = api(root);
  const listing = deferred<Awaited<ReturnType<typeof fake.list>>>();
  fake.list.mockReturnValueOnce(listing.promise);
  vi.useFakeTimers();
  const started = Date.now();
  const outcome = runWorker(fake.paseo, root, job, () => {}).catch(() => "expired");
  await vi.waitFor(() => expect(fake.list).toHaveBeenCalledTimes(1), { interval: 1 });
  vi.setSystemTime(started + 101);
  listing.resolve({ entries: [], pageInfo: { hasMore: false } });
  expect(await outcome).toBe("expired");
  expect(fake.createWorkspace).not.toHaveBeenCalled();
  expect(fake.create).not.toHaveBeenCalled();
});

it("archives a creation accepted after clock expiry without firing deadline timers", async () => {
  const root = tempDir("worker-create-clock-");
  const fake = api(root);
  const creation = deferred<typeof fake.handle>();
  fake.create.mockReturnValueOnce(creation.promise);
  const created = vi.fn();
  vi.useFakeTimers();
  const started = Date.now();
  const outcome = runWorker(fake.paseo, root, job, created).catch(() => "expired");
  await vi.waitFor(() => expect(fake.create).toHaveBeenCalledTimes(1), { interval: 1 });
  vi.setSystemTime(started + 101);
  creation.resolve(fake.handle);
  expect(await outcome).toBe("expired");
  expect(fake.archived).toEqual(["exact-worker"]);
  expect(created).not.toHaveBeenCalled();
});

it("does no listing for an expired request queued behind another workspace lookup", async () => {
  const root = tempDir("worker-queued-clock-");
  const fake = api(root);
  const listing = deferred<Awaited<ReturnType<typeof fake.list>>>();
  fake.list.mockReturnValueOnce(listing.promise);
  vi.useFakeTimers();
  const started = Date.now();
  const first = workerWorkspace(fake.paseo, root, started + 1_000);
  await vi.waitFor(() => expect(fake.list).toHaveBeenCalledTimes(1), { interval: 1 });
  const queued = workerWorkspace(fake.paseo, root, started + 100).catch(() => "expired");
  vi.setSystemTime(started + 101);
  listing.resolve({ entries: [{ id: "workspace", workspaceDirectory: workersDir(root) }], pageInfo: { hasMore: false } });
  expect(await first).toBe("workspace");
  expect(await queued).toBe("expired");
  expect(fake.list).toHaveBeenCalledTimes(1);
});

it("finds its worker workspace past a workspace that belongs to no project", async () => {
  const root = tempDir("worker-projectless-");
  const fake = api(root);
  fake.list.mockResolvedValueOnce({ entries: [{ id: "scratch", workspaceDirectory: "/scratch", projectRootPath: null }, { id: "workspace", workspaceDirectory: workersDir(root), projectRootPath: null }], pageInfo: { hasMore: false } } as never);
  await expect(workerWorkspace(fake.paseo, root)).resolves.toBe("workspace");
  expect(fake.createWorkspace).not.toHaveBeenCalled();
});
