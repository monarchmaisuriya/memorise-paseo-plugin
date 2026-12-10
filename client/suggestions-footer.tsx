import { type PluginChatFooterItemProps, useAgent, usePaseo, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { listProposalsRpc, memorySettings } from "../shared/memory";
import { onMemoryChanged } from "./memory-events";
import { FOOTER_DISMISSED_KEY, waitingFooter } from "./proposals-view";

// At the end of a chat, once its turn has finished: how many of this chat's own suggestions wait for
// review, with Review and a dismiss button. Drawn like Paseo's own step rows (icon, muted text, same left
// inset, no card), so it reads as part of the chat. Nothing when none wait, the project is unknown,
// Memorise is hidden from chats, or the user dismissed it and no newer suggestion arrived.
export function SuggestionsFooter({ agentId, theme, openScreen }: PluginChatFooterItemProps) {
  const settings = useSettings(memorySettings);
  const cwd = useAgent(agentId, (agent) => agent.cwd);
  const running = useAgent(agentId, (agent) => agent.status === "running" || agent.status === "initializing");
  const saved = useAgent(agentId, (agent) => agent.metadata?.[FOOTER_DISMISSED_KEY]);
  const paseo = usePaseo();
  const list = useRpc(listProposalsRpc);
  const queryClient = useQueryClient();
  // Shown at once on dismiss, before the metadata write comes back.
  const [dismissedHere, setDismissedHere] = useState<string | null>(null);
  const shown = settings.status === "ready" && settings.values.showInAgentChats;
  const where = { directory: cwd ?? "" };
  // The same query key as the chat's suggestion cards, so a decision anywhere updates both.
  const query = useQuery({ queryKey: ["memorise-proposals", where], queryFn: () => list({ where }), enabled: shown && cwd !== null && !running });
  useEffect(() => onMemoryChanged(() => void queryClient.invalidateQueries({ queryKey: ["memorise-proposals"] })), [queryClient]);
  const repoKey = query.data?.repoKey ?? null;
  const dismissedAt = [dismissedHere, typeof saved === "string" ? saved : null].reduce<string | null>((latest, at) => (at !== null && (latest === null || at > latest) ? at : latest), null);
  const footer = waitingFooter(query.data?.proposals, { agentId, running: running ?? true, dismissedAt });
  if (!shown || !repoKey || !footer) return null;
  const dismiss = () => {
    setDismissedHere(footer.newest);
    void paseo.agents
      .ref(agentId)
      .setMetadata({ [FOOTER_DISMISSED_KEY]: footer.newest })
      .catch((error: unknown) => console.error(`[memorise] could not save the dismissed footer for ${agentId}: ${error instanceof Error ? error.message : String(error)}`));
  };
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 12, paddingLeft: 12, paddingRight: 4, minHeight: 32 }}>
      <Icon name="Brain" size={16} color={muted} />
      <Text style={{ flex: 1, fontSize: 14, color: muted }} numberOfLines={1}>
        {footer.text}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`Review ${footer.text} in Memorise`} onPress={() => openScreen({ screenId: "manager", params: { repo: repoKey } })} hitSlop={6} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}>
        <Text style={{ fontSize: 14, color: theme.colors.foreground }}>Review</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss until this chat makes a new suggestion" onPress={dismiss} hitSlop={6} style={{ padding: 4, borderRadius: 6 }}>
        <Icon name="X" size={14} color={muted} />
      </Pressable>
    </View>
  );
}
