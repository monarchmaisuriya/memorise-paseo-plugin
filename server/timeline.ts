import type { PaseoApi } from "./paseo-types";

const TIMELINE_PAGE = 200;
// At most this many pages are read forward at once; the next read continues from where this one ended.
const MAX_TIMELINE_PAGES = 5;

export type TimelineCursor = { epoch: string; seq: number };

export async function readCaptureTimeline(paseo: PaseoApi, agentId: string, previous: TimelineCursor | undefined) {
  const timeline = paseo.agents.ref(agentId).timeline;
  type Page = Awaited<ReturnType<typeof timeline.refetch>>;
  const retainedLimit = TIMELINE_PAGE * MAX_TIMELINE_PAGES;
  const reconcile = (entries: Page["entries"]): Page["entries"] => {
    const byIdentity = new Map<string, Page["entries"][number]>();
    for (const entry of entries) {
      const key = entry.item.type === "tool_call" ? `tool:${entry.turnId ?? ""}:${entry.item.callId}` : `anchor:${entry.seqStart}:${entry.item.type}`;
      const old = byIdentity.get(key);
      if (!old || entry.seqEnd >= old.seqEnd) byIdentity.set(key, entry);
    }
    return [...byIdentity.values()].sort((a, b) => a.seqStart - b.seqStart || a.seqEnd - b.seqEnd);
  };
  const bounded = (entries: Page["entries"]) => {
    const ordered = reconcile(entries);
    return ordered.length <= retainedLimit ? ordered : [...ordered.slice(0, TIMELINE_PAGE), ...ordered.slice(-(retainedLimit - TIMELINE_PAGE))];
  };
  const pageEnd = (page: Page) => page.endCursor?.seq ?? page.window?.maxSeq ?? 0;
  const rewound = (page: Page) => {
    const retirements: unknown = Reflect.get(page, "retirements");
    return Array.isArray(retirements) && retirements.length > 0;
  };
  const resetPage = (page: Page) => ({ epoch: page.epoch, entries: bounded(page.entries), end: pageEnd(page), continued: false, partial: true });
  let reads = 0;
  if (previous) {
    const entries: Page["entries"] = [];
    let cursor = previous;
    for (; reads < MAX_TIMELINE_PAGES; ) {
      const page = await timeline.refetch({ direction: "after", cursor, limit: TIMELINE_PAGE, projection: "projected" });
      reads += 1;
      if ((page.epoch !== previous.epoch || page.reset || page.staleCursor || page.gap || rewound(page)) && reads === MAX_TIMELINE_PAGES) return resetPage(page);
      if (page.epoch !== previous.epoch || page.reset || page.staleCursor || page.gap || rewound(page)) break;
      entries.push(...page.entries.filter((entry) => entry.seqEnd > cursor.seq));
      const end = page.endCursor?.seq;
      if (!page.hasNewer || end === undefined || end <= cursor.seq || entries.length >= retainedLimit) return { epoch: page.epoch, entries: bounded(entries), end: end ?? cursor.seq, continued: true, partial: Boolean(page.hasNewer) || entries.length > retainedLimit };
      cursor = { epoch: page.epoch, seq: end };
      if (reads === MAX_TIMELINE_PAGES) return { epoch: page.epoch, entries: bounded(entries), end, continued: true, partial: true };
    }
  }
  const tail = await timeline.refetch({ direction: "tail", limit: TIMELINE_PAGE, projection: "projected" });
  reads += 1;
  const end = pageEnd(tail);
  const fallback = resetPage(tail);
  if (tail.entries.length === 0 || !tail.hasOlder || reads >= MAX_TIMELINE_PAGES) return fallback;
  const head = await timeline.refetch({ direction: "after", cursor: { epoch: tail.epoch, seq: Math.max(0, (tail.window?.minSeq ?? 1) - 1) }, limit: TIMELINE_PAGE, projection: "projected" });
  reads += 1;
  if (head.epoch !== tail.epoch || head.reset || head.staleCursor || head.gap || rewound(head)) return resetPage(head);
  let combined = reconcile([...tail.entries, ...head.entries]);
  let oldest = tail.startCursor?.seq ?? tail.entries[0].seqStart;
  let older: boolean = tail.hasOlder;
  while (older && reads < MAX_TIMELINE_PAGES && combined.length < retainedLimit && oldest > (head.endCursor?.seq ?? 0) + 1) {
    const page = await timeline.refetch({ direction: "before", cursor: { epoch: tail.epoch, seq: oldest }, limit: TIMELINE_PAGE, projection: "projected" });
    reads += 1;
    if (page.epoch !== tail.epoch || page.reset || page.staleCursor || page.gap || rewound(page)) return resetPage(page);
    if (page.entries.length === 0) break;
    combined = reconcile([...combined, ...page.entries]);
    const next = page.startCursor?.seq ?? page.entries[0].seqStart;
    if (next >= oldest) break;
    oldest = next;
    older = page.hasOlder;
  }
  const entries = bounded(combined);
  return { epoch: tail.epoch, entries, end, continued: false, partial: true };
}

// An agent's timeline entries after a saved cursor, paging forward. A rebuilt timeline (new epoch,
// or a cursor Paseo no longer knows), or no cursor, starts again from the most recent page;
// `continued` is false then, so a caller that must not count entries twice can tell.
export async function readTimelineSince(paseo: PaseoApi, agentId: string, previous: TimelineCursor | undefined) {
  const timeline = paseo.agents.ref(agentId).timeline;
  if (previous) {
    const entries = [];
    let cursor = { epoch: previous.epoch, seq: previous.seq };
    for (let pageNumber = 0; pageNumber < MAX_TIMELINE_PAGES; pageNumber += 1) {
      const page = await timeline.refetch({ direction: "after", cursor, limit: TIMELINE_PAGE, projection: "projected" });
      if (page.epoch !== previous.epoch || page.reset || page.staleCursor) break;
      entries.push(...page.entries.filter((entry) => entry.seqEnd > cursor.seq));
      const end = page.entries.at(-1)?.seqEnd;
      if (!page.hasNewer || end === undefined) return { epoch: page.epoch, entries, end: end ?? cursor.seq, continued: true };
      cursor = { epoch: page.epoch, seq: end };
    }
    if (entries.length > 0) return { epoch: previous.epoch, entries, end: cursor.seq, continued: true };
  }
  const tail = await timeline.refetch({ direction: "tail", limit: TIMELINE_PAGE, projection: "projected" });
  return { epoch: tail.epoch, entries: tail.entries, end: tail.entries.at(-1)?.seqEnd ?? 0, continued: false };
}

// Where an agent's timeline ends now, so later reads start after it.
export async function timelineEnd(paseo: PaseoApi, agentId: string): Promise<TimelineCursor> {
  const tail = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, projection: "projected" });
  return { epoch: tail.epoch, seq: tail.entries.at(-1)?.seqEnd ?? 0 };
}
