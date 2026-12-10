import { type PluginChatFooterItemProps, useAgent, useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { listProposalsRpc, memorySettings } from "../shared/memory";
import { onMemoryChanged } from "./memory-events";
import { Button, useStyles } from "./panel-ui";
import { waitingFooterText } from "./proposals-view";

// At the end of a chat: how many suggestions wait for review in the chat's project, with a way to
// open them. Nothing when none wait, the project is unknown, or Memorise is hidden from chats.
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
  const text = waitingFooterText(query.data?.proposals.length);
  if (!shown || !repoKey || !text) return null;
  return (
    <View style={[styles.row, { paddingVertical: 4 }]}>
      <Text style={[styles.muted, { flexShrink: 1 }]}>Memorise · {text}</Text>
      <Button label="Review" accessibilityLabel={`Review ${text} in Memorise`} styles={styles} onPress={() => openScreen({ screenId: "manager", params: { repo: repoKey } })} />
    </View>
  );
}
