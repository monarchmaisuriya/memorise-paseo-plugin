import { type PluginChatFooterItemProps, useAgent, useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { listProposalsRpc, memorySettings } from "../shared/memory";
import { onMemoryChanged } from "./memory-events";
import { Button, useStyles } from "./panel-ui";
import { waitingFooterText } from "./proposals-view";

// At the end of a chat: how many of this chat's own suggestions wait for review, with a way to open
// them. Nothing when none wait, the project is unknown, or Memorise is hidden from chats.
export function SuggestionsFooter({ agentId, theme, layout, openScreen }: PluginChatFooterItemProps) {
  const styles = useStyles(theme, layout.compact);
  const settings = useSettings(memorySettings);
  const cwd = useAgent(agentId, (agent) => agent.cwd);
  const list = useRpc(listProposalsRpc);
  const queryClient = useQueryClient();
  const shown = settings.status === "ready" && settings.values.showInAgentChats;
  const where = { directory: cwd ?? "" };
  // The same query key as the chat's suggestion cards, so a decision anywhere updates both.
  const query = useQuery({ queryKey: ["memorise-proposals", where], queryFn: () => list({ where }), enabled: shown && cwd !== null });
  useEffect(() => onMemoryChanged(() => void queryClient.invalidateQueries({ queryKey: ["memorise-proposals"] })), [queryClient]);
  const repoKey = query.data?.repoKey ?? null;
  const text = waitingFooterText(query.data?.proposals, agentId);
  if (!shown || !repoKey || !text) return null;
  // Its own bordered line with space above, so it never runs into Paseo's turn status drawn just after it.
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12, marginBottom: 4, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface1 }}>
      <Text style={[styles.muted, { flex: 1 }]} numberOfLines={1}>
        Memorise · {text}
      </Text>
      <Button label="Review" accessibilityLabel={`Review ${text} in Memorise`} styles={styles} onPress={() => openScreen({ screenId: "manager", params: { repo: repoKey } })} />
    </View>
  );
}
