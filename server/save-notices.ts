import { randomUUID } from "node:crypto";
import type { PluginNotifications } from "@getpaseo/plugin/server";
import type { Fact } from "../shared/memory";
import type { AgentScope } from "./mcp-auth";
import { supportedProvider } from "./providers";

// The agent metadata key that carries the tag also minted into the agent's memory token.
export const AGENT_TAG_KEY = "memorise.agentTag";
const PROVIDER_NAME: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode" };

// Tells the user when an agent saves a memory with the memory tools. The tools only know the token's
// tag, so each agent's tag is matched to its id when Paseo opens the agent; until then a notice opens
// nothing. Paseo collapses repeats of one memory's key within 60 s, per agent.
export class SaveNotices {
  private readonly agentByTag = new Map<string, string>();

  // `firstVersion` finds the id of a memory's first version, which every later version shares as its key.
  constructor(
    private readonly notifications: Pick<PluginNotifications, "send">,
    private readonly firstVersion: (fact: Fact) => Promise<string>,
  ) {}

  newTag(): string {
    return randomUUID();
  }

  agentOpened(agentId: string, tag: unknown): void {
    if (typeof tag === "string") this.agentByTag.set(tag, agentId);
  }

  // A closed agent is matched again when it is opened again.
  agentClosed(agentId: string): void {
    for (const [tag, id] of this.agentByTag) if (id === agentId) this.agentByTag.delete(tag);
  }

  async saved(scope: AgentScope, fact: Fact): Promise<void> {
    const agentId = scope.agentTag ? this.agentByTag.get(scope.agentTag) : undefined;
    const base = supportedProvider(scope.provider) ?? scope.provider;
    const result = await this.notifications.send({
      title: fact.supersedes ? "Memory updated" : "Memory saved",
      body: `${PROVIDER_NAME[base] ?? scope.provider} ${fact.supersedes ? "updated" : "saved"} “${fact.subject}”`,
      key: `memory:${await this.firstVersion(fact)}`,
      ...(agentId ? { open: { type: "agent" as const, agentId } } : {}),
    });
    // "suppressed" means the user had the agent on screen: nothing was shown and the key stays free, so
    // nothing is recorded here either.
    if (result.status === "rate_limited") console.error(`[memorise] the notice for memory ${fact.id} was dropped: too many notices`);
  }
}
