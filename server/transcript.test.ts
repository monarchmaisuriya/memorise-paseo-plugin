import { describe, expect, it } from "vitest";
import { sliceTranscript, TRANSCRIPT_MAX_BYTES } from "./transcript";
import type { AgentTimelineItem } from "./paseo-types";

describe("representative session projection", () => {
  it("retains opening intent and final outcome in order while declaring omitted middle input", () => {
    const items = [{ type: "user_message" as const, text: "Opening intent: preserve compatibility." }, ...Array.from({ length: 100 }, (_, i) => ({ type: "assistant_message" as const, text: `${i}: ${"x".repeat(1_000)}` })), { type: "assistant_message" as const, text: "Final outcome: compatibility verified." }];
    const slice = sliceTranscript(items);
    expect(slice.text).toContain("Opening intent: preserve compatibility.");
    expect(slice.text).toContain("Final outcome: compatibility verified.");
    expect(slice.text).toContain("omitted");
    expect(slice.text.indexOf("Opening intent")).toBeLessThan(slice.text.indexOf("Final outcome"));
    expect(Buffer.byteLength(slice.text)).toBeLessThanOrEqual(TRANSCRIPT_MAX_BYTES);
    expect(slice.partial).toBe(true);
  });

  it("counts Unicode, omission markers and history disclosure inside the final byte cap", () => {
    const items = [{ type: "user_message" as const, text: "开始: 保留约束" }, ...Array.from({ length: 100 }, () => ({ type: "assistant_message" as const, text: "🌍".repeat(3_000) })), { type: "assistant_message" as const, text: "完成: 已验证" }];
    const slice = sliceTranscript(items, true);
    expect(Buffer.byteLength(slice.text)).toBeLessThanOrEqual(TRANSCRIPT_MAX_BYTES);
    expect(slice.text).toContain("开始: 保留约束");
    expect(slice.text).toContain("完成: 已验证");
    expect(slice.text).not.toContain("\uFFFD");
    expect(Buffer.from(slice.text).toString("utf8")).toBe(slice.text);
    expect(slice.text).toContain("Timeline input is partial");
  });

  it("bounds huge tool paths and redacts secrets before selecting text", () => {
    const slice = sliceTranscript([{ type: "tool_call", name: "Read", callId: "a", status: "completed", error: null, detail: { type: "read", filePath: `src/${"🌍".repeat(50_000)}/file.ts` } }, { type: "user_message", text: "password=synthetic-secret-value" }] as unknown as AgentTimelineItem[]);
    expect(Buffer.byteLength(slice.text)).toBeLessThanOrEqual(TRANSCRIPT_MAX_BYTES);
    expect(slice.text).not.toContain("synthetic-secret-value");
    expect(slice.text).not.toContain("\uFFFD");
    expect(slice.partial).toBe(true);
  });

  it("retains a middle failure and correction once, without changing their chronological order", () => {
    const slice = sliceTranscript([{ type: "user_message", text: "Opening." }, ...Array.from({ length: 60 }, () => ({ type: "assistant_message" as const, text: "noise".repeat(200) })), { type: "error", message: "Unique middle failure." }, { type: "user_message", text: "Correction: use the supported path instead." }, ...Array.from({ length: 60 }, () => ({ type: "assistant_message" as const, text: "noise".repeat(200) })), { type: "assistant_message", text: "Final." }]);
    expect(slice.text.match(/Unique middle failure/g)).toHaveLength(1);
    expect(slice.text).toContain("Correction: use the supported path instead.");
    expect(slice.text.indexOf("Unique middle failure")).toBeLessThan(slice.text.indexOf("Correction:"));
    expect(slice.text.indexOf("Correction:")).toBeLessThan(slice.text.indexOf("Final."));
  });
});
