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
  if (flat.length <= max) return flat;
  const half = Math.floor((max - 5) / 4);
  const points = [...flat];
  return `${points.slice(0, half).join("")} […] ${points.slice(-half).join("")}`;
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
// before anything leaves the plugin. Long input retains opening intent, recent outcomes, and
// selected failures/corrections; output stays chronological and declares gaps.
export function sliceTranscript(items: readonly AgentTimelineItem[], historyPartial = false): TranscriptSlice {
  const lines: string[] = [];
  const files = new Set<string>();
  let userMessages = 0;
  let partial = historyPartial;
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
  const safe = lines.map((line) => {
    const redacted = redactSecrets(line);
    if (Buffer.byteLength(redacted) <= 8_000) return redacted;
    partial = true;
    // Slice code points, not UTF-8 bytes: no replacement character at a clipped boundary.
    const points = [...redacted];
    return `${points.slice(0, 900).join("")} […] ${points.slice(-900).join("")}`;
  });
  const prefix = historyPartial ? "[Timeline input is partial; history may be omitted.]\n" : "";
  const budget = TRANSCRIPT_MAX_BYTES - Buffer.byteLength(prefix);
  if (Buffer.byteLength(safe.join("\n")) <= budget) return { text: prefix + safe.join("\n"), userMessages, files: [...files], partial };
  partial = true;
  const selected = new Set<number>();
  const cost = (i: number) => Buffer.byteLength(safe[i]) + 1 + 48;
  let used = 0;
  const take = (i: number, budget: number) => {
    if (selected.has(i)) return 0;
    const size = cost(i);
    if (size > budget || used + size > TRANSCRIPT_MAX_BYTES - Buffer.byteLength(prefix)) return 0;
    selected.add(i);
    used += size;
    return size;
  };
  let head = Math.floor(TRANSCRIPT_MAX_BYTES / 4);
  for (let i = 0; i < safe.length; i += 1) { const size = take(i, head); if (!size && !selected.has(i)) break; head -= size; }
  let tail = Math.floor(TRANSCRIPT_MAX_BYTES / 2);
  for (let i = safe.length - 1; i >= 0; i -= 1) { const size = take(i, tail); if (!size && !selected.has(i)) break; tail -= size; }
  for (let i = safe.length - 1; i >= 0; i -= 1) {
    if (/\berror:|\(exit [1-9]\d*\)|\bfailed:|^(user|agent):.*\b(correct|correction|instead|wrong|never|must|fixed|verified)\b/i.test(safe[i])) take(i, TRANSCRIPT_MAX_BYTES - used);
  }
  for (let i = safe.length - 1; i >= 0; i -= 1) take(i, TRANSCRIPT_MAX_BYTES - used);
  const kept: string[] = [];
  let previous = -1;
  for (const i of [...selected].sort((a, b) => a - b)) {
    if (i > previous + 1) kept.push(`[${i - previous - 1} projected entries omitted]`);
    kept.push(safe[i]);
    previous = i;
  }
  if (previous < safe.length - 1) kept.push(`[${safe.length - previous - 1} projected entries omitted]`);
  return { text: prefix + kept.join("\n"), userMessages, files: [...files], partial };
}
