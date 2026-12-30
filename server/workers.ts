import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PaseoApi } from "./paseo-types";
import type { Provider } from "./providers";

// Background "worker" agents run the capture and tidy passes. They read untrusted text, so each one
// runs with its provider's tools switched off through provider options, in a restricted mode, in the
// plugin's empty worker folder, and the plugin denies every permission request a worker raises.
// Workers never get memory themselves, and their own turns are never captured.
export const WORKER_ENV = "MEMORISE_ROLE";
export const WORKER_ROLE = "worker";

const RESTRICTED_MODES: Record<Provider, string> = { claude: "plan", codex: "auto", opencode: "plan" };

// Mode alone is not enough (checked live): in their restricted modes all three providers ran shell
// commands without asking, and OpenCode ran Paseo's own tools (which Paseo adds after plugin hooks).
// Claude: every built-in tool and Paseo's tool server are disallowed, and only the MCP servers given
// here are loaded, so the user's own servers are not. OpenCode: one deny-all rule; that rule also
// blocks Paseo's structured-output tool, so OpenCode workers get no output schema and their JSON reply
// is read from the final message, as for every provider. Codex cannot drop its shell: a read-only
// sandbox without network or web search (Codex rejects approval_policy "untrusted"), and anything
// that needs more than reading asks, which the plugin denies.
export const CLAUDE_BLOCKED_TOOLS = [
  "Bash", "BashOutput", "KillShell", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "LS",
  "WebFetch", "WebSearch", "Task", "Agent", "TodoWrite", "Skill", "SlashCommand", "mcp__paseo",
];
export const LOCKDOWN_OPTIONS: Record<Provider, Record<string, unknown>> = {
  claude: { disallowedTools: CLAUDE_BLOCKED_TOOLS, settings: { permissions: { deny: CLAUDE_BLOCKED_TOOLS } }, extraArgs: { "strict-mcp-config": null } },
  codex: { sandbox_mode: "read-only", web_search: "disabled" },
  opencode: { permission: "deny" },
};
// A worker reads only its prompt. Claude would also load the user's CLAUDE.md files into every worker
// session, which on a large personal CLAUDE.md costs more than the transcript the worker reads.
const LOCKDOWN_ENV: Record<Provider, Record<string, string>> = { claude: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" }, codex: {}, opencode: {} };
const POLL_MS = 15_000;
const PERMISSION_BACKOFF_MS = 2_000;
const MAX_PERMISSION_WAITS = 10;
const CLEANUP_TIMEOUT_MS = 1_000;

async function beforeDeadline<T>(work: () => Promise<T>, deadline: number, message: string): Promise<T> {
  if (Date.now() >= deadline) throw new Error(message);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), Math.max(0, deadline - Date.now()));
  });
  try {
    const result = await Promise.race([work(), timeout]);
    if (Date.now() >= deadline) throw new Error(message);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export function workersDir(root: string): string {
  return join(root, "workers");
}

export function isWorkerCwd(root: string, cwd: string): boolean {
  const dir = resolve(workersDir(root));
  const target = resolve(cwd);
  return target === dir || target.startsWith(`${dir}${sep}`);
}

// Whether `cwd` is any plugin's helper folder, `<plugin-data>/<plugin>/workers`, where plugins such as
// Contextualise run their summary helpers. Only `workers`: other plugin-data folders can hold M's own
// chats (Morphise's Quick Chat). `<plugin-data>` is the folder that holds this plugin's data root.
export function isPluginWorkerCwd(root: string, cwd: string): boolean {
  if (isWorkerCwd(root, cwd)) return true;
  const pluginData = resolve(dirname(root));
  const parts = relative(pluginData, resolve(cwd)).split(sep);
  return basename(pluginData) === "plugin-data" && parts.length >= 2 && parts[0] !== ".." && !isAbsolute(parts[0]) && parts[1] === "workers";
}

export function isWorkerRequest(root: string, cwd: string, env: Record<string, string> | undefined): boolean {
  return env?.[WORKER_ENV] === WORKER_ROLE || isWorkerCwd(root, cwd);
}

export interface WorkerJob {
  provider: Provider;
  model: string;
  title: string;
  prompt: string;
  outputSchema: Record<string, unknown>;
  timeoutMs: number;
  // The "notifyBackgroundRuns" setting. Required, so a new caller must decide: Paseo raises "Agent
  // finished" only for an agent that is not a background agent.
  notify: boolean;
}

// The SDK needs "provider/model". A configured model is a model id as `paseo provider models <provider>`
// lists it (OpenCode ids themselves contain a slash); with none, the provider's default model is used.
export async function resolveModel(paseo: PaseoApi, provider: Provider, model: string): Promise<string> {
  if (model) return `${provider}/${model}`;
  const { models } = await paseo.providers.listModels(provider);
  const chosen = models?.find((candidate) => candidate.isDefault) ?? models?.[0];
  if (!chosen) throw new Error(`Paseo lists no models for ${provider}; set a model in Memorise Settings, Advanced`);
  return `${provider}/${chosen.id}`;
}

export const WORKER_WORKSPACE_TITLE = "Memorise background work";
const workspaceLookups = new Map<string, Promise<string>>();

// The one hidden workspace that holds every worker, on the worker folder. Paseo makes a project for
// each new workspace folder, and shows that project in the sidebar once its last workspace is
// archived (checked live), so a workspace per run left a project behind per run. This workspace is
// made once, found again on later runs (and made again if it was archived), and never archived.
// Lookups for one folder run one at a time, so two workers starting together share one workspace.
export function workerWorkspace(paseo: PaseoApi, root: string, deadline = Date.now() + 5 * 60_000): Promise<string> {
  const dir = workersDir(root);
  const message = "Finding the Memorise worker workspace exceeded the worker time limit";
  const within = <T>(work: () => Promise<T>) => beforeDeadline(work, deadline, message);
  const next = (workspaceLookups.get(dir) ?? Promise.resolve("")).catch(() => "").then(async () => {
    if (Date.now() >= deadline) throw new Error(message);
    await within(() => mkdir(dir, { recursive: true, mode: 0o700 }));
    const real = await within(() => realpath(dir));
    let cursor: string | undefined;
    do {
      const { entries, pageInfo } = await within(() => paseo.workspaces.list({ includeBackground: true, page: { limit: 200, ...(cursor ? { cursor } : {}) } }));
      const found = entries.find((workspace) => [workspace.workspaceDirectory, workspace.projectRootPath].some((folder) => folder != null && (resolve(folder) === real || resolve(folder) === resolve(dir))));
      if (found) return found.id;
      cursor = pageInfo.hasMore && pageInfo.nextCursor ? pageInfo.nextCursor : undefined;
    } while (cursor);
    const created = await within(() => paseo.workspaces.create({ source: { kind: "directory", path: dir }, background: true, title: WORKER_WORKSPACE_TITLE }));
    return created.id;
  });
  const bounded = within(() => next);
  workspaceLookups.set(dir, bounded);
  void bounded.finally(() => {
    if (workspaceLookups.get(dir) === bounded) workspaceLookups.delete(dir);
  }).catch(() => undefined);
  return bounded;
}

// Startup and execution share one deadline. Archive gets a separate bounded cleanup attempt; the
// daemon also archives on the terminal turn so completion survives plugin unload. The workspace stays.
export async function runWorker(paseo: PaseoApi, root: string, job: WorkerJob, onCreated: (agentId: string) => void): Promise<string> {
  if (!Number.isFinite(job.timeoutMs) || job.timeoutMs <= 0) throw new Error("Worker timeoutMs must be finite and positive");
  const deadline = Date.now() + job.timeoutMs;
  const message = `${job.title} did not finish in ${Math.round(job.timeoutMs / 1000)} s`;
  const within = <T>(work: () => Promise<T>) => beforeDeadline(work, deadline, message);
  const workspaceId = await workerWorkspace(paseo, root, deadline);
  let handle: Awaited<ReturnType<PaseoApi["agents"]["create"]>> | null = null;
  try {
    // Created through the workspace, so Paseo places the worker in it instead of making a new one.
    const provider = await within(() => resolveModel(paseo, job.provider, job.model));
    let creating: Promise<Awaited<ReturnType<PaseoApi["agents"]["create"]>>> | undefined;
    try {
      handle = await within(() => {
        creating = paseo.workspaces.ref(workspaceId).agents.create({
          title: job.title,
          config: { provider, modeId: RESTRICTED_MODES[job.provider], options: LOCKDOWN_OPTIONS[job.provider], mcpServers: {} },
          env: { ...LOCKDOWN_ENV[job.provider], [WORKER_ENV]: WORKER_ROLE },
          prompt: job.prompt,
          ...(job.provider === "opencode" ? {} : { outputSchema: job.outputSchema }),
          background: !job.notify,
          // The daemon owns terminal-turn cleanup even if this plugin unloads before the reply.
          autoArchive: true,
        });
        return creating;
      });
    } catch (error) {
      // Keep the exact returned handle: timing out a request does not cancel remote creation.
      void creating?.then((late) => archiveWorker(late), () => undefined);
      throw error;
    }
    const active = handle;
    onCreated(active.id);
    let permissionWaits = 0;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`${job.title} did not finish in ${Math.round(job.timeoutMs / 1000)} s`);
      const result = await within(() => active.waitForFinish(Math.min(left, POLL_MS)));
      if (result.status === "timeout") continue;
      // The worker asked for a tool. The plugin's permission hook denies it; Paseo answers this wait
      // at once while the request is pending, so wait before asking again instead of spinning.
      if (result.status === "permission") {
        permissionWaits += 1;
        if (permissionWaits > MAX_PERMISSION_WAITS) throw new Error(`${job.title} kept asking for tools; stopped`);
        await within(() => new Promise((resolve) => setTimeout(resolve, Math.min(PERMISSION_BACKOFF_MS, left))));
        continue;
      }
      if (result.status === "error") throw new Error(`${job.title} failed: ${result.error ?? "unknown error"}`);
      if (!result.lastMessage) throw new Error(`${job.title} finished without a reply`);
      return result.lastMessage;
    }
  } finally {
    if (handle) await archiveWorker(handle);
  }
}

async function archiveWorker(handle: Awaited<ReturnType<PaseoApi["agents"]["create"]>>): Promise<void> {
  await beforeDeadline(() => handle.archive(), Date.now() + CLEANUP_TIMEOUT_MS, `Archiving worker ${handle.id} exceeded ${CLEANUP_TIMEOUT_MS} ms; termination is unconfirmed`)
    .catch((error: unknown) => console.error(`[memorise] could not archive worker ${handle.id}; termination is unconfirmed: ${String(error)}`));
}

// Workers answer with JSON, sometimes wrapped in a Markdown code fence or a sentence.
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = (fenced ? fenced[1] : text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The worker's reply contains no JSON object");
  return JSON.parse(candidate.slice(start, end + 1));
}
