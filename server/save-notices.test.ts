import { describe, expect, it, vi } from "vitest";
import type { PluginNotificationSendInput, PluginNotificationSendResult } from "@getpaseo/plugin/server";
import { factSchema } from "../shared/memory";
import { SaveNotices } from "./save-notices";

const fact = (overrides: Record<string, unknown> = {}) =>
  factSchema.parse({
    id: "01JB8Z6X3T5Q9V2M4N7P8R1S0W",
    scope: "repo",
    repoKey: "github.com/acme/api",
    type: "gotcha",
    subject: "Integration tests need Docker",
    body: "Start Docker first.",
    status: "active",
    created: "2026-12-12T10:00:00.000Z",
    modified: "2026-12-12T10:00:00.000Z",
    lastUsed: "2026-12-12T10:00:00.000Z",
    supersedes: null,
    source: { by: "agent", provider: "claude", branch: null, commit: null },
    citations: [],
    ...overrides,
  });

function notices(result: PluginNotificationSendResult = { status: "sent", notificationId: "n1" }) {
  const sent: PluginNotificationSendInput[] = [];
  const send = vi.fn(async (input: PluginNotificationSendInput) => {
    sent.push(input);
    return result;
  });
  return { sent, notices: new SaveNotices({ send }, async (saved) => (saved.supersedes ? "01JB8Z6X3T5Q9V2M4N7P8R1S00" : saved.id)) };
}

describe("notices when an agent saves a memory", () => {
  it("opens the agent that saved it, once Paseo has opened that agent", async () => {
    const { sent, notices: saves } = notices();
    const tag = saves.newTag();
    const scope = { repoKey: "github.com/acme/api", cwd: "/tmp", provider: "claude/opus", agentTag: tag };
    await saves.saved(scope, fact());
    saves.agentOpened("agent-7", tag);
    await saves.saved(scope, fact());
    expect(sent).toEqual([
      { title: "Memory saved", body: "Claude saved “Integration tests need Docker”", key: "memory:01JB8Z6X3T5Q9V2M4N7P8R1S0W" },
      { title: "Memory saved", body: "Claude saved “Integration tests need Docker”", key: "memory:01JB8Z6X3T5Q9V2M4N7P8R1S0W", open: { type: "agent", agentId: "agent-7" } },
    ]);
    saves.agentClosed("agent-7");
    await saves.saved(scope, fact());
    expect(sent[2]).not.toHaveProperty("open");
  });

  it("keys every version of a memory by its first version, so an update right after a save collapses into it", async () => {
    const { sent, notices: saves } = notices();
    await saves.saved({ repoKey: null, cwd: "/tmp", provider: "codex" }, fact({ id: "01JB8Z6X3T5Q9V2M4N7P8R1S11", supersedes: "01JB8Z6X3T5Q9V2M4N7P8R1S00" }));
    expect(sent[0]).toEqual({ title: "Memory updated", body: "Codex updated “Integration tests need Docker”", key: "memory:01JB8Z6X3T5Q9V2M4N7P8R1S00" });
  });

  it("records nothing when the user had the agent on screen", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { notices: saves } = notices({ status: "suppressed", reason: "focused" });
    await saves.saved({ repoKey: null, cwd: "/tmp", provider: "claude" }, fact());
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
