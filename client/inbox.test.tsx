import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Inbox } from "./inbox";
import { useStyles } from "./panel-ui";

// Hook state is kept by tree position, so pressing a real handler and drawing again shows its effect.
const host = vi.hoisted(() => ({ calls: [] as unknown[], data: null as unknown, states: new Map<string, unknown>(), path: "", hook: 0 }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: () => undefined,
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useState: (initial: unknown) => {
    const key = `${host.path}:${host.hook++}`;
    if (!host.states.has(key)) host.states.set(key, initial);
    return [host.states.get(key), (value: unknown) => host.states.set(key, typeof value === "function" ? value(host.states.get(key)) : value)];
  },
}));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", Platform: { OS: "ios" } }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => async (input: unknown) => { host.calls.push({ name: contract.name, input }); },
  useSettings: () => ({ status: "ready", values: { captureEnabled: true, captureMaxPerDay: 10 } }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: host.data, isPending: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
  useMutation: ({ mutationFn }: { mutationFn: (value: unknown) => unknown }) => ({ mutate: mutationFn, isPending: false, error: null }),
}));

type Node = { type: unknown; props: Record<string, unknown>; children: Array<Node | string> };
function render(node: ReactNode, path = "root"): Array<Node | string> {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap((child, index) => render(child, `${path}.${(child as { key?: string } | null)?.key ?? index}`));
  if (!isValidElement<{ children?: ReactNode }>(node)) return [String(node)];
  if (typeof node.type === "function") {
    host.path = path;
    host.hook = 0;
    return render((node.type as (props: unknown) => ReactNode)(node.props), `${path}.component`);
  }
  return [{ type: node.type, props: node.props, children: render(node.props.children, `${path}.children`) }];
}
const flat = (nodes: Array<Node | string>): Node[] => nodes.flatMap((node) => (typeof node === "string" ? [] : [node, ...flat(node.children)]));
const text = (nodes: Array<Node | string>): string => nodes.map((node) => (typeof node === "string" ? node : text(node.children))).join(" ");
const pressables = (nodes: Array<Node | string>) => flat(nodes).filter((node) => node.type === "Pressable");
const fields = (nodes: Array<Node | string>) => flat(nodes).filter((node) => node.type === "TextInput").map((node) => node.props.accessibilityLabel);
const press = (nodes: Array<Node | string>, label: string) => (pressables(nodes).find((node) => node.props.accessibilityLabel === label)!.props.onPress as () => unknown)();

const proposal = { id: "p1", kind: "new", type: "gotcha", subject: "Docker", body: "Tests need DOCKER_HOST.", paths: ["scripts/**"], reason: null, created: "2026-12-20T00:00:00.000Z", source: { from: "capture", provider: "claude" }, targetFacts: [], evidence: [] };
const where = { repoKey: "github.com/acme/api" };
function draw() {
  const styles = useStyles({ colors: {} } as Parameters<typeof useStyles>[0], true);
  return render(<Inbox where={where} styles={styles} onChanged={() => undefined} />);
}

beforeEach(() => {
  host.calls = [];
  host.states.clear();
  host.data = { proposals: [proposal], captureRunsToday: 1, lastRun: null };
});

describe("suggestions list", () => {
  it("shows a suggestion's text read-only until Edit, then sends the edits with Approve", async () => {
    let tree = draw();
    expect(fields(tree)).toEqual([]);
    expect(text(tree)).toContain("Tests need DOCKER_HOST.");
    await press(tree, "Edit suggestion Docker");
    tree = draw();
    expect(fields(tree)).toEqual(["Title", "Memory", "About files"]);
    const title = flat(tree).find((node) => node.props.accessibilityLabel === "Title")!;
    (title.props.onChangeText as (value: string) => void)("Docker host");
    await press(draw(), "Approve");
    expect(host.calls).toContainEqual({ name: "memory.proposals.approve", input: { where, id: "p1", subject: "Docker host" } });
  });

  it("puts the suggestions first and folds the ways to ask for more below them", async () => {
    let tree = draw();
    const order = pressables(tree).map((node) => node.props.accessibilityLabel);
    expect(order.indexOf("Approve")).toBeLessThan(order.indexOf("Show ways to ask for suggestions"));
    expect(order).not.toContain("Suggest clean-ups");
    await press(tree, "Show ways to ask for suggestions");
    tree = draw();
    expect(pressables(tree).map((node) => node.props.accessibilityLabel)).toEqual(expect.arrayContaining(["Suggest from project files", "Check memories against project files", "Suggest clean-ups", "Refresh"]));
  });

  it("opens the ways to ask for suggestions when there is nothing to review", () => {
    host.data = { proposals: [], captureRunsToday: 0, lastRun: null };
    const labels = pressables(draw()).map((node) => node.props.accessibilityLabel);
    expect(labels).toEqual(expect.arrayContaining(["Hide ways to ask for suggestions", "Suggest from project files", "Suggest clean-ups"]));
  });
});
