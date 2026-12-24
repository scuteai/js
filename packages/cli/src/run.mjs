// Running a command with secrets in its environment, and the project file
// (scute.json) that lists the ones a project needs:
//
//   { "workspace": "contoso", "env": "shop/.env", "secrets": { "GITHUB_TOKEN": "GitHub" } }
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { UsageError, isEnvName, isUnsafeEnv, parseBinding } from "./args.mjs";
import { trustProject, trustedProject, usedWorkspace } from "./config.mjs";
import { parseDotenv } from "./dotenv.mjs";
import { clean, confirm, note } from "./io.mjs";

export const PROJECT_FILE = "scute.json";

// Runs it and answers its exit code. The command gets the secrets it was
// given, not the key to all of them.
export function start(command, secrets = {}) {
  const env = { ...process.env, ...secrets };
  delete env.SCUTE_TOKEN;
  return new Promise((done, fail) => {
    const child = spawn(command[0], command.slice(1), { stdio: "inherit", env });
    // The terminal sends Ctrl-C to both; the command decides when to end.
    process.on("SIGINT", () => {});
    for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
    child.on("error", (e) => fail(new UsageError(e.code === "ENOENT" ? `Command not found: ${command[0]}` : `Couldn't run ${command[0]}: ${e.message}`)));
    child.on("exit", (code, signal) => done(signal ? 128 + (constants.signals[signal] ?? 0) : code));
  });
}

// bindings: [{ item, env }]. A whole .env file sets each of its variables; a
// variable asked for by name wins over the same one in a file.
export async function collect(api, bindings, command) {
  const named = {};
  const fromFiles = {};
  for (const { item, env: asked } of bindings) {
    const found = await api.read(item, command);
    if (found.kind === "env" && !asked) {
      for (const [k, v] of Object.entries(parseDotenv(found.secret))) {
        if (!isEnvName(k) || isUnsafeEnv(k)) note(`Left out ${clean(k)} from ${clean(found.name)}: it can't be set from the vault.`);
        else fromFiles[k] = v;
      }
      continue;
    }
    const name = asked ?? found.env_name;
    if (!name) throw new UsageError(`${item} has no variable saved with it. Say which: VAR="${item}"`);
    if (name in named) throw new UsageError(`Two items go in ${name}. Give one another variable: OTHER="${item}"`);
    if (found.secret.includes("\0")) throw new UsageError(`${item} can't go in a variable. Use: scute vault get`);
    named[name] = found.secret;
  }
  return { ...fromFiles, ...named };
}

// ---- scute.json --------------------------------------------------------------

// The nearest one, from this folder up to the repository's root.
export function findProject(from = process.cwd()) {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    const path = join(dir, PROJECT_FILE);
    if (existsSync(path)) return { path, ...readProject(path) };
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return null;
  }
}

function readProject(path) {
  let json;
  try {
    json = JSON.parse(readFileSync(path, "utf-8"));
  } catch (e) {
    throw new UsageError(`${path} isn't valid JSON: ${e.message}`);
  }
  const bad = (what) => new UsageError(`${path}: ${what}`);
  const { workspace, env, secrets = {} } = json ?? {};
  for (const [k, v] of Object.entries({ workspace, env })) if (v !== undefined && typeof v !== "string") throw bad(`"${k}" has to be text`);
  if (typeof secrets !== "object" || secrets === null || Array.isArray(secrets)) throw bad(`"secrets" has to be { "VARIABLE": "item" }`);
  for (const [k, v] of Object.entries(secrets)) {
    if (!isEnvName(k) || isUnsafeEnv(k)) throw bad(`"${clean(k)}" can't be a variable here`);
    if (typeof v !== "string" || !v) throw bad(`"${k}" needs an item's name`);
  }
  return { workspace, env, secrets };
}

const bindingsOf = (p) => [...(p.env ? [{ item: p.env, env: null }] : []), ...Object.entries(p.secrets).map(([env, item]) => ({ env, item }))];

// A project file comes with the code, so it may be someone else's: what it
// asks for goes to that code. The first run, and any change to what it asks
// for, takes a yes.
async function trusted(project, workspace, yes) {
  const asks = JSON.stringify([workspace ?? null, project.env ?? null, Object.entries(project.secrets).sort()]);
  const hash = createHash("sha256").update(asks).digest("hex");
  if (trustedProject(project.path) === hash) return;
  note(`${project.path} asks for these from your vault${workspace ? ` (${clean(workspace)})` : ""}:`);
  for (const { item, env } of bindingsOf(project)) note(`  ${env ?? "every variable in"} ${env ? "from " : ""}${clean(item)}`);
  if (!(await confirm("Give them to commands you run here?", { yes, hint: "Add --yes if you trust this project." }))) throw new UsageError("Nothing was run.");
  trustProject(project.path, hash);
}

export async function runProject(connect, flags, command) {
  if (!command?.length) throw new UsageError("Put the command after --: scute run -- npm start");
  const project = findProject();
  if (!project) throw new UsageError(`No ${PROJECT_FILE} here. Make one: scute init GITHUB_TOKEN=GitHub`);
  if (!bindingsOf(project).length) throw new UsageError(`${project.path} lists nothing to use`);
  const workspace = flags.workspace ?? project.workspace ?? usedWorkspace();
  await trusted(project, workspace, flags.yes);
  return start(command, await collect(connect(workspace), bindingsOf(project), basename(command[0])));
}

// Adds to the project file, or makes it.
export function initProject(words, flags) {
  const path = resolve(PROJECT_FILE);
  const now = existsSync(path) ? readProject(path) : { secrets: {} };
  const secrets = { ...now.secrets };
  for (const word of words) {
    const { item, env } = parseBinding(word);
    if (!env) throw new UsageError(`Say which variable: scute init VAR="${item}"`);
    if (isUnsafeEnv(env)) throw new UsageError(`"${env}" can't be a variable here`);
    secrets[env] = item;
  }
  const next = { workspace: flags.workspace ?? now.workspace ?? usedWorkspace(), env: flags.env ?? now.env, secrets };
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return path;
}
