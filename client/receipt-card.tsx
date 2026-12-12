import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { Receipt } from "../shared/memory";
import { receiptText } from "./copy";
import { fontSizeOf } from "./panel-ui";

// One quiet line in an agent's chat: the memories its prompt listed, and how it has used them. Drawn like
// Paseo's own step rows (icon, muted text, the same left inset). The model never sees it.
export function ReceiptCard({ item, theme }: PluginTimelineItemProps<Receipt>) {
  const muted = theme.colors.foregroundMuted;
  return (
    <View accessibilityRole="text" style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 12, minHeight: 28 }}>
      <Icon name="Brain" size={16} color={muted} />
      <Text style={{ flex: 1, minWidth: 0, color: muted, fontSize: fontSizeOf(theme, "base", 14) }} numberOfLines={1}>
        {receiptText(item.data)}
      </Text>
    </View>
  );
}
