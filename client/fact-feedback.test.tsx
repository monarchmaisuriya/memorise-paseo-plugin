import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { factSchema } from "../shared/memory";
import { FactCard, type ListedFact } from "./fact-card";
import { useStyles } from "./panel-ui";

const host = vi.hoisted(() => ({ calls: [] as unknown[], pending: false, error: null as Error | null }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useState: (initial: unknown) => [initial, () => undefined], useMemo: (make: () => unknown) => make() }));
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
const fact: ListedFact = { ...factSchema.parse({ id: "01JB8Z6X3T5Q9V2M4N7P8R1S0W", scope: "global", repoKey: null, type: "howto", subject: "Build", body: "Run make.", status: "active", supersedes: null, created: "2026-12-09T00:00:00.000Z", modified: "2026-12-09T00:00:00.000Z", lastUsed: "2026-12-09T00:00:00.000Z", source: { by: "user", provider: null, branch: null, commit: null }, citations: [] }), superseded: false, visibleToAgents: true, usage: { shown: 0, read: 0, found: 0, lastShown: null }, feedback: { vote: "useful", at: "2026-12-09T00:00:00.000Z" } };
function draw(value = fact) {
  const styles = useStyles({ colors: {} } as Parameters<typeof useStyles>[0], true);
  return render(<FactCard fact={value} where={{ repoKey: "github.com/acme/api" }} hasRepo styles={styles} />);
}

beforeEach(() => { host.calls = []; host.pending = false; host.error = null; });

describe("fact usefulness controls", () => {
  it("keeps memory actions enabled but disables voting when feedback is unavailable", () => {
    const tree = draw({ ...fact, feedback: undefined, feedbackError: "Restore feedback backup." });
    expect(text(tree)).toContain("Unavailable (vote unknown)");
    expect(text(tree)).not.toContain("Not rated");
    expect(text(tree)).toContain("Restore feedback backup.");
    expect(buttons(tree).find((node) => node.props.accessibilityLabel === "Mark Build useful")?.props.disabled).toBe(true);
    expect(buttons(tree).find((node) => node.props.accessibilityLabel === "Mark Build not useful")?.props.disabled).toBe(true);
    expect(buttons(tree).find((node) => node.props.accessibilityLabel === "Clear feedback for Build")?.props.disabled).toBe(true);
    expect(buttons(tree).find((node) => node.props.accessibilityLabel === "Edit")?.props.disabled).toBe(false);
  });
  it("shows the current vote and sends Useful, Not useful and Clear with the actual fact scope", async () => {
    const tree = draw();
    expect(text(tree)).toContain("Your feedback:  Useful . This rates usefulness, not factual accuracy.");
    const useful = buttons(tree).find((node) => node.props.accessibilityLabel === "Mark Build useful, current vote");
    const notUseful = buttons(tree).find((node) => node.props.accessibilityLabel === "Mark Build not useful");
    const clear = buttons(tree).find((node) => node.props.accessibilityLabel === "Clear feedback for Build");
    await (useful!.props.onPress as () => unknown)();
    await (notUseful!.props.onPress as () => unknown)();
    await (clear!.props.onPress as () => unknown)();
    expect(host.calls).toEqual([
      { name: "memory.feedback.set", input: { where: { repoKey: "github.com/acme/api" }, id: fact.id, scope: "global", vote: "useful" } },
      { name: "memory.feedback.set", input: { where: { repoKey: "github.com/acme/api" }, id: fact.id, scope: "global", vote: "not-useful" } },
      { name: "memory.feedback.set", input: { where: { repoKey: "github.com/acme/api" }, id: fact.id, scope: "global", vote: null } },
    ]);
  });

  it("disables feedback while saving and exposes actionable server errors", () => {
    host.pending = true;
    host.error = new Error("Restore a valid feedback backup and retry.");
    const tree = draw();
    expect(buttons(tree).find((node) => node.props.accessibilityLabel === "Clear feedback for Build")?.props.disabled).toBe(true);
    expect(text(tree)).toContain("Saving feedback");
    expect(text(tree)).toContain("Restore a valid feedback backup and retry.");
  });

  it("hides feedback on archived and older versions and reads legacy facts without votes", () => {
    expect(text(draw({ ...fact, status: "retired" }))).not.toContain("Your feedback");
    expect(text(draw({ ...fact, superseded: true }))).not.toContain("Your feedback");
    const tree = draw({ ...fact, feedback: undefined });
    expect(text(tree)).toContain("Not rated");
    expect(buttons(tree).find((node) => node.props.accessibilityLabel === "Clear feedback for Build")?.props.disabled).toBe(true);
  });
});
