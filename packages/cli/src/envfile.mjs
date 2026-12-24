// Moving .env files between computers through the vault:
//   scute env push     this folder's .env goes in the vault
//   scute env pull     and comes back on another computer
//   --all              every .env file in the repository
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { UsageError } from "./args.mjs";
import { ApiError } from "./api.mjs";
import { writePrivate } from "./config.mjs";
import { diffDotenv, parseDotenv } from "./dotenv.mjs";
import { clean, confirm, note, print } from "./io.mjs";
import { findProject } from "./run.mjs";

const MAX_NAME = 255;
const git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  return r.status === 0 ? r.stdout.trim() : null;
};

// The same on every computer: the repository's name, wherever it is cloned.
function repository(dir) {
  const origin = git(["config", "--get", "remote.origin.url"], dir);
  return origin ? basename(origin.replace(/\/+$/, "")).replace(/\.git$/, "").split(":").pop() : null;
}
export function itemName(file) {
  const dir = dirname(resolve(file));
  const repo = repository(dir);
  const inside = repo ? git(["rev-parse", "--show-prefix"], dir) ?? "" : "";
  return `${repo || basename(dir)}/${inside}${basename(file)}`;
}

function say(diff) {
  for (const [sign, keys] of [["+", diff.added], ["~", diff.changed], ["-", diff.removed]]) for (const k of keys) note(`    ${sign} ${clean(k)}`);
}
const same = (d) => !d.added.length && !d.changed.length && !d.removed.length;
const variables = (n) => `${n} ${n === 1 ? "variable" : "variables"}`;

async function saved(api, name) {
  try {
    return await api.read(name, "scute env");
  } catch (e) {
    if (e instanceof ApiError && e.code === "vault_item_not_found") return null;
    throw e;
  }
}

export async function env(sub, words, flags, connect) {
  if (!["push", "pull", "diff"].includes(sub)) throw new UsageError("scute env push, pull or diff");
  const project = findProject();
  const api = connect(flags.workspace ?? project?.workspace);
  if (flags.all) {
    if (sub === "diff" || words.length || flags.name) throw new UsageError("--all goes with scute env push or pull, and takes no file or name");
    return sub === "push" ? push(api, filesHere(), flags) : pull(api, await filesThere(api), flags);
  }
  const file = words[0] ?? ".env";
  // The project's own name is for its .env, not for another file.
  const name = flags.name ?? (words.length ? undefined : project?.env) ?? itemName(file);
  if (sub === "push") return push(api, [{ file, name }], flags);
  if (sub === "pull") return pull(api, [{ file, name }], flags);
  const there = await saved(api, name);
  if (!there) throw new UsageError(`"${name}" isn't in the vault. Put it there: scute env push`);
  const diff = diffDotenv(there.secret, readLocal(file));
  print(same(diff) ? "The same as in the vault." : `${file} compared with "${clean(there.name)}" in the vault:`);
  say(diff);
}

function readLocal(file) {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    throw new UsageError(`No ${file} here`);
  }
}

// ---- Every file in the repository --------------------------------------------

const ENV_FILE = /^\.env(\.[\w-]+)*$/;
const EXAMPLE = /\.(example|sample|template|dist|defaults?)$/;
const SKIP = new Set(["node_modules", ".git", "vendor", "dist", "build", ".next", ".venv", "venv"]);

function rootHere() {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  const repo = root && repository(root);
  if (!repo) throw new UsageError("--all needs a git repository with an origin, so the other computer can find the same files");
  return { root: realpathSync(root), repo };
}
const shown = (path) => relative(process.cwd(), path) || basename(path);

function filesHere() {
  const { root, repo } = rootHere();
  // Committed ones are on every computer already, and aren't secret.
  const committed = new Set((git(["ls-files", "-z"], root) ?? "").split("\0"));
  const found = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        // Another repository inside this one has its own files.
        if (!SKIP.has(e.name) && !existsSync(join(path, ".git"))) walk(path);
      } else if (e.isFile() && ENV_FILE.test(e.name) && !EXAMPLE.test(e.name)) {
        const inside = relative(root, path).split(sep).join("/");
        if (committed.has(inside)) note(`Left out ${clean(inside)}: it's committed to git.`);
        else found.push({ file: shown(path), name: `${repo}/${inside}` });
      }
    }
  };
  walk(root);
  if (!found.length) throw new UsageError("No .env files here to save");
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

// The saved name says where a file goes, and a teammate may have typed it: it
// only ever leads to a .env file in a folder this repository has.
export function placeFor(root, inside) {
  const parts = inside.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p === ".git" || /[\\\0:]/.test(p)) || !ENV_FILE.test(parts.at(-1))) return null;
  const path = join(root, ...parts);
  try {
    // A folder that is a link could be anywhere.
    return realpathSync(dirname(path)) === dirname(path) ? path : null;
  } catch {
    return null;
  }
}

async function filesThere(api) {
  const { root, repo } = rootHere();
  const { items } = await api.items();
  const found = [];
  for (const { kind, name } of items) {
    if (kind !== "env" || !name.toLowerCase().startsWith(`${repo.toLowerCase()}/`)) continue;
    const path = placeFor(root, name.slice(repo.length + 1));
    if (path) found.push({ file: shown(path), name });
    else note(`Left out "${clean(name)}": there is no such folder in this repository.`);
  }
  if (!found.length) throw new UsageError(`No .env files of ${repo} in the vault. On the other computer: scute env push --all`);
  return found;
}

// ---- Push and pull -------------------------------------------------------------

// Both look at every file first and ask once, so a no changes nothing.
async function push(api, files, flags) {
  const plan = [];
  for (const { file, name } of files) {
    if (name.length > MAX_NAME) throw new UsageError(`${file} is too deep for a name in the vault. Give it one: scute env push ${file} --name <item>`);
    const text = readLocal(file);
    const count = Object.keys(parseDotenv(text)).length;
    if (!count && files.length > 1) {
      note(`Left out ${file}: it has no variables in it.`);
      continue;
    }
    if (!count) throw new UsageError(`${file} has no variables in it`);
    const there = await saved(api, name);
    if (there?.secret === text) print(`"${clean(there.name)}" in the vault is already the same.`);
    else plan.push({ file, name, text, count, there });
  }
  const over = plan.filter((p) => p.there);
  for (const p of over) {
    note(`"${clean(p.there.name)}" is in the vault. Saving ${p.file} over it changes:`);
    say(diffDotenv(p.there.secret, p.text));
  }
  if (over.length && !(await confirm(over.length > 1 ? `Replace these ${over.length}?` : "Replace it?", { yes: flags.yes }))) return note("Nothing was saved.");
  for (const p of plan) {
    await api.save({ name: p.name, kind: "env", secret: p.text, replace: Boolean(p.there) });
    print(`Saved ${variables(p.count)} as "${p.name}".`);
  }
  if (plan.length) print(`On another computer: scute env pull${flags.all ? " --all" : ""}`);
}

async function pull(api, files, flags) {
  const plan = [];
  for (const { file, name } of files) {
    const there = await saved(api, name);
    if (!there) throw new UsageError(`"${name}" isn't in the vault. See what is: scute vault ls. Then: scute env pull --name <item>`);
    // lstat, so a link to nowhere counts too. Through one, the file could be anywhere.
    const at = lstatSync(file, { throwIfNoEntry: false });
    if (at?.isSymbolicLink()) throw new UsageError(`${file} is a link to another file. Move it first.`);
    const here = at ? readFileSync(file, "utf-8") : null;
    if (here === there.secret) print(`${file} is already the same.`);
    else plan.push({ file, there, here });
  }
  const over = plan.filter((p) => p.here !== null);
  for (const p of over) {
    note(`${p.file} is here already. Pulling changes:`);
    say(diffDotenv(p.here, p.there.secret));
  }
  if (over.length && !(await confirm(over.length > 1 ? `Replace these ${over.length}?` : "Replace it?", { yes: flags.yes }))) return note("Nothing was changed.");
  for (const { file, there } of plan) {
    writePrivate(resolve(file), there.secret);
    print(`Wrote ${file} from "${clean(there.name)}", readable only by you.`);
    const dir = dirname(resolve(file));
    if (git(["rev-parse", "--is-inside-work-tree"], dir) && git(["check-ignore", "-q", basename(file)], dir) === null) {
      note(`${file} isn't in .gitignore. Add it so it isn't committed.`);
    }
  }
}
