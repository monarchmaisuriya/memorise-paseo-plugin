import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useMemo: (make: () => unknown) => make() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable" }));
const { fontSizeOf, useStyles } = await import("./panel-ui");

const colors = { surface0: "", surface1: "", surface2: "", foreground: "", foregroundMuted: "", border: "", accent: "", accentForeground: "", statusDanger: "" };
const theme = (fontSize?: Record<string, number>) => ({ colors, ...(fontSize ? { fontSize } : {}) }) as never;
const paseoDefaults = { code: 12, content: 15, sm: 12, base: 14, lg: 16, xl: 18, "2xl": 20, "3xl": 22, "4xl": 26 };

describe("text sizes", () => {
  it("keep today's sizes when the app sends no sizes or Paseo's defaults", () => {
    for (const sizes of [undefined, paseoDefaults]) {
      const styles = useStyles(theme(sizes), false);
      expect([styles.title.fontSize, styles.muted.fontSize, styles.body.fontSize, styles.badgeText.fontSize, styles.label.fontSize]).toEqual([20, 13, 14, 12, 12]);
      expect(useStyles(theme(sizes), true).title.fontSize).toBe(18);
    }
  });

  it("follow the user's font scale, in proportion for sizes that differ from Paseo's", () => {
    const larger = { ...paseoDefaults, sm: 15, base: 17, xl: 22, "2xl": 24 };
    const styles = useStyles(theme(larger), false);
    expect([styles.title.fontSize, styles.muted.fontSize, styles.body.fontSize, styles.badgeText.fontSize]).toEqual([24, 16, 17, 15]);
    expect(useStyles(theme(larger), true).title.fontSize).toBe(22);
    expect(fontSizeOf(theme(larger), "base", 13)).toBe(Math.round((13 * 17) / 14));
  });
});
