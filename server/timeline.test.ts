import { describe, expect, it } from "vitest";
import type { PaseoApi } from "./paseo-types";
import { readCaptureTimeline } from "./timeline";

describe("bounded capture history", () => {
  it("advances by certified page coverage rather than a tool's future lifecycle range", async () => {
    const cursors: number[] = [];
    const paseo = { agents: { ref: () => ({ timeline: { refetch: async (options: { cursor: { seq: number } }) => {
      cursors.push(options.cursor.seq);
      if (options.cursor.seq === 0) return { epoch: "a", entries: [{ seqStart: 1, seqEnd: 1000, turnId: "turn", item: { type: "tool_call", callId: "tool", name: "Read", status: "running" } }], endCursor: { epoch: "a", seq: 200 }, hasNewer: true };
      return { epoch: "a", entries: [{ seqStart: 201, seqEnd: 201, item: { type: "user_message", text: "Must not skip." } }], endCursor: { epoch: "a", seq: 201 }, hasNewer: false };
    } } }) } } as unknown as PaseoApi;
    const result = await readCaptureTimeline(paseo, "agent", { epoch: "a", seq: 0 });
    expect(cursors).toEqual([0, 200]);
    expect(result.end).toBe(201);
    expect(result.entries.at(-1)?.item).toMatchObject({ text: "Must not skip." });
  });

  it("caps retained entries even when the server expands a tail beyond its requested limit", async () => {
    const entries = Array.from({ length: 1_499 }, (_, i) => ({ seqStart: i + 1, seqEnd: i + 1, item: { type: "user_message", text: `entry ${i + 1}` } }));
    const paseo = { agents: { ref: () => ({ timeline: { refetch: async () => ({ epoch: "a", entries, endCursor: { epoch: "a", seq: 1_500 }, hasOlder: false }) } }) } } as unknown as PaseoApi;
    const result = await readCaptureTimeline(paseo, "agent", undefined);
    expect(result.entries).toHaveLength(1_000);
    expect(result.entries[0].seqStart).toBe(1);
    expect(result.entries.at(-1)?.seqEnd).toBe(1_499);
    expect(result.end).toBe(1_500);
    expect(result.partial).toBe(true);
  });

  it("reconciles a tool updated between tail and opening reads by identity", async () => {
    let reads = 0;
    const paseo = { agents: { ref: () => ({ timeline: { refetch: async () => {
      reads += 1;
      return { epoch: "a", entries: [{ seqStart: 101, seqEnd: reads === 1 ? 1001 : 1002, turnId: "turn", item: { type: "tool_call", callId: "same-tool", name: "Read", status: reads === 1 ? "running" : "completed" } }], startCursor: { epoch: "a", seq: 101 }, endCursor: { epoch: "a", seq: reads === 1 ? 1001 : 1002 }, window: { minSeq: 1, maxSeq: 1002 }, hasOlder: reads === 1 };
    } } }) } } as unknown as PaseoApi;
    const result = await readCaptureTimeline(paseo, "agent", undefined);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].item).toMatchObject({ callId: "same-tool", status: "completed" });
  });

  it("never performs a sixth read or mixes epochs when the final continuation page resets", async () => {
    let reads = 0;
    const paseo = { agents: { ref: () => ({ timeline: { refetch: async () => {
      reads += 1;
      return { epoch: reads === 5 ? "new" : "old", entries: [{ seqStart: reads, seqEnd: reads, item: { type: "user_message", text: reads === 5 ? "New epoch only." : "Discard old epoch." } }], endCursor: { epoch: reads === 5 ? "new" : "old", seq: reads }, hasNewer: true, reset: reads === 5, staleCursor: reads === 5, gap: false };
    } } }) } } as unknown as PaseoApi;
    const result = await readCaptureTimeline(paseo, "agent", { epoch: "old", seq: 0 });
    expect(reads).toBe(5);
    expect(result.epoch).toBe("new");
    expect(result.entries.map((entry) => entry.item)).toEqual([{ type: "user_message", text: "New epoch only." }]);
    expect(result.partial).toBe(true);
  });

  it("marks a capped continuation partial and leaves its cursor at the processed range", async () => {
    let reads = 0;
    const paseo = { agents: { ref: () => ({ timeline: { refetch: async () => {
      reads += 1;
      return { epoch: "same", entries: [{ seqStart: reads, seqEnd: reads, item: { type: "user_message", text: "Input." } }], endCursor: { epoch: "same", seq: reads }, hasNewer: true, reset: false, staleCursor: false, gap: false };
    } } }) } } as unknown as PaseoApi;
    const result = await readCaptureTimeline(paseo, "agent", { epoch: "same", seq: 0 });
    expect(reads).toBe(5);
    expect(result.end).toBe(5);
    expect(result.entries).toHaveLength(5);
    expect(result.continued).toBe(true);
    expect(result.partial).toBe(true);
  });

  it("reads opening and recent context on first capture rather than only the last page", async () => {
    const entries = Array.from({ length: 1_500 }, (_, i) => ({ seqStart: i + 1, seqEnd: i + 1, item: { type: "user_message", text: `entry ${i + 1}` } }));
    let reads = 0;
    const paseo = { agents: { ref: () => ({ timeline: { refetch: async (options: { direction: string; cursor?: { epoch: string; seq: number }; limit: number }) => {
      reads += 1;
      const eligible = options.direction === "after" ? entries.filter((entry) => entry.seqStart > (options.cursor?.seq ?? 0)) : options.direction === "before" ? entries.filter((entry) => entry.seqEnd < (options.cursor?.seq ?? Infinity)) : entries;
      const page = options.direction === "after" ? eligible.slice(0, options.limit) : eligible.slice(-options.limit);
      return { epoch: "epoch-a", entries: page, startCursor: { epoch: "epoch-a", seq: page[0]?.seqStart ?? 0 }, endCursor: { epoch: "epoch-a", seq: page.at(-1)?.seqEnd ?? 0 }, hasOlder: (page[0]?.seqStart ?? 1) > 1, hasNewer: (page.at(-1)?.seqEnd ?? 1_500) < 1_500, gap: false, reset: false, staleCursor: false };
    } } }) } } as unknown as PaseoApi;
    const result = await readCaptureTimeline(paseo, "agent", undefined);
    expect(result.entries[0].item).toMatchObject({ text: "entry 1" });
    expect(result.entries.at(-1)?.item).toMatchObject({ text: "entry 1500" });
    expect(result.entries).toHaveLength(1_000);
    expect(reads).toBe(5);
    expect(result.partial).toBe(true);
    expect(result.end).toBe(1_500);
  });
});
