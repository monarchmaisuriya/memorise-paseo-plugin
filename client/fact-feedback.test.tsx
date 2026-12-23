import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { factSchema } from "../shared/memory";
import { FactCard, type ListedFact } from "./fact-card";
import { useStyles } from "./panel-ui";

// `open` starts the card's More and cited-files toggles on (its 2nd and 4th boolean states, after
// editing), so the folded controls can be read. `state` counts useState calls within one render.
const host = vi.hoisted(() => ({ calls: [] as unknown[], pending: false, error: null as Error | null, open: false, state: 0 }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useState: (initial: unknown) => { const index = host.state++; return [host.open && (index === 1 || index === 3) ? true : initial, () => undefined]; }, useMemo: (make: () => unknown) => make() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", Switch: "Switch" }));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: (contract: { name: string }) => async (input: unknown) => { host.calls.push({ name: contract.name, input }); }, useSettings: () => ({ status: "pending" }) }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: ({ mutationFn }: { mutationFn: (value: unknown) => unknown }) => ({ mutate: mutationFn, isPending: host.pending, error: host.error }),
  useQuery: () => ({ isPending: true }),
}));

type Node = { type: unknown; props: Record<string, unknown>; children: Array<Node | string> };
function render(node: ReactNode): Array<Node | string> {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(render);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [String(node)];
  if (typeof node.type === "function") return render((node.type as (props: unknown) => ReactNode)(node.props));
  return [{ type: node.type, props: node.props, children: render(node.props.children) }];
}
const text = (nodes: Array<Node | string>): string => nodes.map((node) => typeof node === "string" ? node : text(node.children)).join(" ");
const buttons = (nodes: Array<Node | string>): Node[] => nodes.flatMap((node) => typeof node === "string" ? [] : [...(node.type === "Pressable" ? [node] : []), ...buttons(node.children)]);
const labels = (nodes: Array<Node | string>) => buttons(nodes).map((node) => node.props.accessibilityLabel);
const fact: ListedFact = { ...factSchema.parse({ id: "01JB8Z6X3T5Q9V2M4N7P8R1S0W", scope: "global", repoKey: null, type: "howto", subject: "Build", body: "Run make.", status: "active", supersedes: null, created: "2026-12-09T00:00:00.000Z", modified: "2026-12-09T00:00:00.000Z", lastUsed: "2026-12-09T00:00:00.000Z", source: { by: "user", provider: null, branch: null, commit: null }, citations: [{ path: "Makefile", commit: "abc1234" }] }), superseded: false, visibleToAgents: true, usage: { shown: 0, read: 0, found: 0, lastShown: null }, feedback: { vote: "useful", at: "2026-12-09T00:00:00.000Z" } };
function draw(value = fact) {
  host.state = 0;
  const styles = useStyles({ colors: {} } as Parameters<typeof useStyles>[0], true);
  return render(<FactCard fact={value} where={{ repoKey: "github.com/acme/api" }} hasRepo styles={styles} />);
}
const find = (tree: Array<Node | string>, label: string) => buttons(tree).find((node) => node.props.accessibilityLabel === label);

beforeEach(() => { host.calls = []; host.pending = false; host.error = null; host.open = false; });

describe("memory card controls", () => {
  it("shows only Edit, Pin, the two votes and More until More is opened", () => {
    expect(labels(draw())).toEqual(["Edit", "Pin", "Mark Build useful, current vote, press to clear", "Mark Build not useful", "More actions for Build"]);
  });

  it("keeps every other action under More", () => {
    host.open = true;
    expect(labels(draw())).toEqual([
      "Edit", "Pin", "Mark Build useful, current vote, press to clear", "Mark Build not useful", "Fewer actions for Build",
      "Turn off", "Archive", "Move to this project", "History", "Delete", "Hide cited files",
    ]);
    expect(text(draw()).replace(/\s+/g, " ")).toContain("Makefile (as of commit abc1234)");
  });

  it("keeps Restore, History, Delete and the cited files in view on an archived memory", () => {
    expect(labels(draw({ ...fact, status: "retired" }))).toEqual(["Restore", "History", "Delete", "Cites 1 file"]);
    host.open = true;
    expect(text(draw({ ...fact, superseded: true })).replace(/\s+/g, " ")).toContain("Makefile (as of commit abc1234)");
  });
});

describe("fact usefulness controls", () => {
  it("keeps memory actions enabled but disables voting when feedback is unavailable", () => {
    const tree = draw({ ...fact, feedback: undefined, feedbackError: "Restore feedback backup." });
    expect(text(tree)).toContain("Votes unavailable");
    expect(text(tree)).toContain("Restore feedback backup.");
    expect(find(tree, "Mark Build useful")?.props.disabled).toBe(true);
    expect(find(tree, "Mark Build not useful")?.props.disabled).toBe(true);
    expect(find(tree, "Edit")?.props.disabled).toBe(false);
  });

  it("sends a vote with the fact's scope, and clears it when the current vote is pressed again", async () => {
    const tree = draw();
    await (find(tree, "Mark Build useful, current vote, press to clear")!.props.onPress as () => unknown)();
    await (find(tree, "Mark Build not useful")!.props.onPress as () => unknown)();
    expect(host.calls).toEqual([
      { name: "memory.feedback.set", input: { where: { repoKey: "github.com/acme/api" }, id: fact.id, scope: "global", vote: null } },
      { name: "memory.feedback.set", input: { where: { repoKey: "github.com/acme/api" }, id: fact.id, scope: "global", vote: "not-useful" } },
    ]);
    host.calls = [];
    await (find(draw({ ...fact, feedback: null }), "Mark Build useful")!.props.onPress as () => unknown)();
    expect(host.calls).toEqual([{ name: "memory.feedback.set", input: { where: { repoKey: "github.com/acme/api" }, id: fact.id, scope: "global", vote: "useful" } }]);
  });

  it("disables feedback while saving and exposes actionable server errors", () => {
    host.pending = true;
    host.error = new Error("Restore a valid feedback backup and retry.");
    const tree = draw();
    expect(find(tree, "Mark Build not useful")?.props.disabled).toBe(true);
    expect(text(tree)).toContain("Saving feedback");
    expect(text(tree)).toContain("Restore a valid feedback backup and retry.");
  });

  it("hides feedback on archived and older versions and reads legacy facts without votes", () => {
    expect(labels(draw({ ...fact, status: "retired" }))).not.toContain("Mark Build not useful");
    expect(labels(draw({ ...fact, superseded: true }))).not.toContain("Mark Build not useful");
    expect(find(draw({ ...fact, feedback: undefined }), "Mark Build useful")?.props.disabled).toBe(false);
  });
});
