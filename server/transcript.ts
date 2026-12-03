import type { AgentTimelineItem } from "./paseo-types";
import { redactSecrets } from "./secrets";

export const TRANSCRIPT_MAX_BYTES = 40 * 1024;
const TEXT_MAX_CHARS = 4_000;

export interface TranscriptSlice {
  text: string;
  userMessages: number;
  files: string[];
  partial: boolean;
}

// Redacts before clipping: a secret cut in half by the clip would no longer match its pattern.
function clip(text: string, max = TEXT_MAX_CHARS, omitted?: () => void): string {
  const flat = redactSecrets(text.trim());
  if (flat.length > max) omitted?.();
  return flat.length > max ? `${flat.slice(0, max)} […]` : flat;
}

function describeTool(item: Extract<AgentTimelineItem, { type: "tool_call" }>, files: Set<string>, omitted: () => void): string | null {
  const detail = item.detail as { type?: string; command?: string; exitCode?: number | null; filePath?: string; query?: string } | undefined;
  switch (detail?.type) {
    case "shell":
      return `ran: ${clip(detail.command ?? "", 500, omitted)}${detail.exitCode != null ? ` (exit ${detail.exitCode})` : ""}`;
    case "read":
    case "write":
    case "edit":
      if (detail.filePath) files.add(detail.filePath);
      return `${detail.type}: ${detail.filePath ?? "?"}`;
    case "search":
      return `searched: ${clip(detail.query ?? "", 200, omitted)}`;
    default:
      return item.status === "failed" ? `tool ${item.name} failed: ${clip(item.error ? String(Reflect.get(Object(item.error), "message") ?? item.error) : "", 500, omitted)}` : null;
  }
}

// What a capture worker reads: user asks, the agent's replies, commands and their exit codes, files
// touched, and errors. Reasoning and tool output bodies are left out. Secret-shaped text is replaced
// before anything leaves the plugin, and the newest turns are kept when the slice is too long.
export function sliceTranscript(items: readonly AgentTimelineItem[]): TranscriptSlice {
  const lines: string[] = [];
  const files = new Set<string>();
  let userMessages = 0;
  let partial = false;
  const omitted = () => { partial = true; };
  for (const item of items) {
    if (item.type === "user_message") {
      if (item.text.length > TEXT_MAX_CHARS) partial = true;
      userMessages += 1;
      lines.push(`user: ${clip(item.text)}`);
    } else if (item.type === "assistant_message") {
      if (item.text.length > TEXT_MAX_CHARS) partial = true;
      lines.push(`agent: ${clip(item.text)}`);
    } else if (item.type === "tool_call") {
      const line = describeTool(item, files, omitted);
      if (line) lines.push(`  [${line}]`);
    } else if (item.type === "error") {
      lines.push(`error: ${clip(item.message, 500, omitted)}`);
    }
  }
  const kept: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = redactSecrets(lines[i]);
    const size = Buffer.byteLength(line) + 1;
    if (bytes + size > TRANSCRIPT_MAX_BYTES) { partial = true; break; }
    kept.unshift(line);
    bytes += size;
  }
  return { text: kept.join("\n"), userMessages, files: [...files], partial };
}
