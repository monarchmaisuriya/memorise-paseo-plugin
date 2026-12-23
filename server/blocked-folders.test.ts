import { mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blockedFolderEntrySchema, DEFAULT_BLOCKED_FOLDERS, memorySettings } from "../shared/memory";
import { blockedFolderOf } from "./blocked-folders";
import { tempDir } from "./test-temp-dir";

describe("blocked folders", () => {
  it("blocks a home folder, everything inside it, and nothing beside it", async () => {
    const home = await realpath(tempDir("blocked-home-"));
    expect(await blockedFolderOf(join(home, ".ssh"), ["~/.ssh"], home)).toBe("~/.ssh");
    expect(await blockedFolderOf(join(home, ".ssh", "keys", "old"), ["~/.ssh"], home)).toBe("~/.ssh");
    expect(await blockedFolderOf(join(home, ".sshx"), ["~/.ssh"], home)).toBeNull();
    expect(await blockedFolderOf(join(home, "code"), ["~/.ssh"], home)).toBeNull();
  });

  it("blocks absolute folders and any folder with a listed bare name", async () => {
    const root = await realpath(tempDir("blocked-abs-"));
    expect(await blockedFolderOf(join(root, "vault", "x"), [join(root, "vault")])).toBe(join(root, "vault"));
    expect(await blockedFolderOf(join(root, "app", "secrets", "prod"), ["secrets"])).toBe("secrets");
    expect(await blockedFolderOf(join(root, "app", "secrets-docs"), ["secrets"])).toBeNull();
  });

  it("matches without regard to case, as the default macOS disk does", async () => {
    const home = await realpath(tempDir("blocked-case-"));
    expect(await blockedFolderOf(join(home, "app", "Secrets", "prod"), ["secrets"], home)).toBe("secrets");
    expect(await blockedFolderOf(join(home, ".SSH", "new"), ["~/.ssh"], home)).toBe("~/.ssh");
    expect(await blockedFolderOf(join(home, ".sshx"), ["~/.SSH"], home)).toBeNull();
  });

  it("blocks a folder reached through a symlink, and an entry written through one", async () => {
    const root = await realpath(tempDir("blocked-link-"));
    await mkdir(join(root, "real", "inner"), { recursive: true });
    await symlink(join(root, "real"), join(root, "link"));
    expect(await blockedFolderOf(join(root, "link", "inner"), [join(root, "real")])).toBe(join(root, "real"));
    expect(await blockedFolderOf(join(root, "real", "inner"), [join(root, "link")])).toBe(join(root, "link"));
  });

  it("blocks nothing with an empty list, and checks a folder that does not exist yet by its path", async () => {
    const home = await realpath(tempDir("blocked-empty-"));
    expect(await blockedFolderOf(join(home, ".aws"), [], home)).toBeNull();
    expect(await blockedFolderOf(join(home, ".aws", "missing"), ["~/.aws"], home)).toBe("~/.aws");
  });

  it("starts with the built-in list and refuses entries it cannot match", () => {
    expect(memorySettings.schema.parse({}).blockedFolders).toEqual([...DEFAULT_BLOCKED_FOLDERS]);
    expect(DEFAULT_BLOCKED_FOLDERS).toEqual(["~/.ssh", "~/.aws", "~/.gnupg", "~/.kube", "~/.docker", "~/.config/gcloud", "~/.claude", "~/.codex", "secrets"]);
    for (const good of ["~/.ssh", "/srv/keys", "secrets", "~/my dir"]) expect(blockedFolderEntrySchema.safeParse(good).success).toBe(true);
    for (const bad of ["", "relative/path", "~user/x", "/", "~", "a/../b", "//", "/.", "~/.", "~//", ".", ".."]) expect(blockedFolderEntrySchema.safeParse(bad).success, bad).toBe(false);
    expect(memorySettings.schema.safeParse({ blockedFolders: [] }).success).toBe(true);
  });
});
