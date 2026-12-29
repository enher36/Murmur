import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
export function normalizeKey(key: string) {
  if (key === "") return key;
  for (const p of key.split("/"))
    if (
      !p ||
      /[\\:\x00-\x1f]|%[a-f\d]{2}|[. ]$/i.test(p) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)
    )
      throw Error("UNSAFE_PATH");
  return key;
}
export function child(parent: string, name: string) {
  if (!name || name.includes("/")) throw Error("UNSAFE_NAME");
  return normalizeKey(parent ? parent + "/" + name : name);
}
export function encoded(key: string) {
  return normalizeKey(key).split("/").map(encodeURIComponent).join("/");
}
export function within(root: string, target: string) {
  const rel = path.relative(root, target);
  if (path.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + path.sep))
    throw Error("OUTSIDE_ROOT");
  return target;
}
export async function resolveInside(root: string, key: string) {
  if ((await lstat(root)).isSymbolicLink()) throw Error("LINK");
  const base = await realpath(root);
  let current = base;
  for (const part of normalizeKey(key).split("/").filter(Boolean)) {
    current = within(base, path.resolve(current, part));
    if ((await lstat(current)).isSymbolicLink()) throw Error("LINK");
    within(base, await realpath(current));
  }
  return current;
}
