// Moving a .env file between computers through the vault:
//   scute env push     this folder's .env goes in the vault
//   scute env pull     and comes back on another computer
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { UsageError } from "./args.mjs";
import { ApiError } from "./api.mjs";
import { writePrivate } from "./config.mjs";
import { diffDotenv, parseDotenv } from "./dotenv.mjs";
import { clean, confirm, note, print } from "./io.mjs";
import { findProject } from "./run.mjs";

const git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  return r.status === 0 ? r.stdout.trim() : null;
};

// The same name on every computer: the repository's, wherever it is cloned.
export function itemName(file) {
  const dir = dirname(resolve(file));
  const origin = git(["config", "--get", "remote.origin.url"], dir);
  const repo = origin ? basename(origin.replace(/\/+$/, "")).replace(/\.git$/, "").split(":").pop() : null;
  const inside = repo ? git(["rev-parse", "--show-prefix"], dir) ?? "" : "";
  return `${repo || basename(dir)}/${inside}${basename(file)}`.slice(0, 100);
}

function say(diff) {
  for (const [sign, keys] of [["+", diff.added], ["~", diff.changed], ["-", diff.removed]]) for (const k of keys) note(`  ${sign} ${clean(k)}`);
}
const same = (d) => !d.added.length && !d.changed.length && !d.removed.length;

async function saved(api, name) {
  try {
    return await api.read(name, "scute env");
  } catch (e) {
    if (e instanceof ApiError && e.code === "vault_item_not_found") return null;
    throw e;
  }
}

export async function env(sub, words, flags, connect) {
  const project = findProject();
  const file = words[0] ?? ".env";
  const api = connect(flags.workspace ?? project?.workspace);
  // The project's own name is for its .env, not for another file.
  const name = flags.name ?? (words.length ? undefined : project?.env) ?? itemName(file);
  if (sub === "push") return push(api, file, name, flags);
  if (sub === "pull") return pull(api, file, name, flags);
  if (sub === "diff") {
    const there = await saved(api, name);
    if (!there) throw new UsageError(`"${name}" isn't in the vault. Put it there: scute env push`);
    const diff = diffDotenv(there.secret, readLocal(file));
    print(same(diff) ? "The same as in the vault." : `${file} compared with "${clean(there.name)}" in the vault:`);
    return say(diff);
  }
  throw new UsageError("scute env push, pull or diff");
}

function readLocal(file) {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    throw new UsageError(`No ${file} here`);
  }
}

async function push(api, file, name, flags) {
  const text = readLocal(file);
  const count = Object.keys(parseDotenv(text)).length;
  if (!count) throw new UsageError(`${file} has no variables in it`);
  const there = await saved(api, name);
  if (there) {
    if (there.secret === text) return print(`"${clean(there.name)}" in the vault is already the same.`);
    note(`"${clean(there.name)}" is in the vault. Saving ${file} over it changes:`);
    say(diffDotenv(there.secret, text));
    if (!(await confirm("Replace it?", { yes: flags.yes }))) return note("Nothing was saved.");
  }
  await api.save({ name, kind: "env", secret: text, replace: Boolean(there) });
  print(`Saved ${count} ${count === 1 ? "variable" : "variables"} as "${name}". On another computer: scute env pull`);
}

async function pull(api, file, name, flags) {
  const there = await saved(api, name);
  if (!there) throw new UsageError(`"${name}" isn't in the vault. See what is: scute vault ls. Then: scute env pull --name <item>`);
  if (existsSync(file)) {
    // Through a link the file could be anywhere.
    if (lstatSync(file).isSymbolicLink()) throw new UsageError(`${file} is a link to another file. Move it first.`);
    const here = readFileSync(file, "utf-8");
    if (here === there.secret) return print(`${file} is already the same.`);
    note(`${file} is here already. Pulling changes:`);
    say(diffDotenv(here, there.secret));
    if (!(await confirm("Replace it?", { yes: flags.yes }))) return note("Nothing was changed.");
  }
  writePrivate(resolve(file), there.secret);
  print(`Wrote ${file} from "${clean(there.name)}", readable only by you.`);
  const dir = dirname(resolve(file));
  if (git(["rev-parse", "--is-inside-work-tree"], dir) && git(["check-ignore", "-q", basename(file)], dir) === null) {
    note(`${file} isn't in .gitignore. Add it so it isn't committed.`);
  }
}
