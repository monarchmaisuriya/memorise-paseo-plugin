import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

// The real path of `path`, or of its nearest existing parent with the rest appended, so a folder that
// does not exist yet is still compared as it will be once created.
async function realOrNearest(path: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(basename(current));
      current = parent;
    }
  }
}

// Compared without regard to case: the default macOS disk treats `Secrets` and `secrets` as one folder,
// so a case-sensitive check would let a differently spelled path step around an entry.
const fold = (path: string) => path.toLowerCase();
const inside = (folder: string, root: string) => folder === root || folder.startsWith(root.endsWith(sep) ? root : root + sep);

// The first entry of `entries` (as written) that blocks `folder`, or null. The folder is compared as
// given and by its real path, and each path entry by its written and real path, so a symlink on
// either side cannot step around the list.
export async function blockedFolderOf(folder: string, entries: readonly string[], home = homedir()): Promise<string | null> {
  if (entries.length === 0) return null;
  const candidates = [...new Set([resolve(folder), await realOrNearest(folder)].map(fold))];
  for (const entry of entries) {
    if (!entry.includes("/")) {
      if (candidates.some((candidate) => candidate.split(sep).includes(fold(entry)))) return entry;
      continue;
    }
    const written = resolve(entry.startsWith("~/") ? join(home, entry.slice(2)) : entry);
    const roots = [...new Set([written, await realOrNearest(written)].map(fold))];
    if (candidates.some((candidate) => roots.some((root) => inside(candidate, root)))) return entry;
  }
  return null;
}

export function blockedFolderMessage(entry: string, what: string): string {
  return `This folder is inside a blocked folder (${entry}), so ${what}. Change the list in Settings > Plugins > Memorise > Advanced.`;
}
