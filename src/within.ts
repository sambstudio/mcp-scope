import { lstatSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";

const MAX_LINKS = 40;
const SEGMENTS = sep === "\\" ? /[\\/]+/ : /\/+/;

/** "~" and "~/x" are the home folder: many servers read them that way. */
const home = (p: string) => (p === "~" || p.startsWith("~/") || p.startsWith(`~${sep}`) ? homedir() + p.slice(1) : p);

export const folders = (w: string | string[]) => (Array.isArray(w) ? w : [w]).map((d) => resolve(home(d)));

const inside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Where an absolute path ends up on disk, following links one piece at a time.
 * ".." is applied after the link before it is followed, as the system does.
 * Pieces that don't exist yet are kept, so a new file can be checked before it's written.
 * Returns undefined when it can't be worked out: links in a circle, or no permission to look.
 */
function onDisk(path: string): string | undefined {
  const root = parse(path).root;
  let at = root;
  let links = 0;
  const todo = path.slice(root.length).split(SEGMENTS);
  while (todo.length) {
    const piece = todo.shift()!;
    if (piece === "" || piece === ".") continue;
    if (piece === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, piece);
    let link: string | undefined;
    try {
      if (lstatSync(next).isSymbolicLink()) link = readlinkSync(next);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
    }
    if (link === undefined) {
      at = next;
      continue;
    }
    if (++links > MAX_LINKS) return undefined;
    if (isAbsolute(link)) {
      at = parse(link).root;
      link = link.slice(at.length);
    }
    todo.unshift(...link.split(SEGMENTS));
  }
  return at;
}

/**
 * True if path is one of the folders or inside one, both as written and on disk.
 * A link that leads out of the folder doesn't count as inside.
 */
export function isWithin(path: string, within: string | string[]): boolean {
  if (/^~[^\\/]/.test(path)) return false; // "~name" is another user's home on some servers
  const raw = home(path);
  const full = isAbsolute(raw) ? raw : process.cwd() + sep + raw;
  const written = resolve(full);
  // Some servers clean up ".." before opening the path and some don't, so check both.
  const real = [onDisk(written), onDisk(full)];
  return folders(within).some((dir) => {
    const realDir = onDisk(dir);
    if (realDir === undefined) return false;
    return (
      (inside(written, dir) || inside(written, realDir)) && real.every((r) => r !== undefined && inside(r, realDir))
    );
  });
}
