#!/usr/bin/env node
// scute: use what's in your Scute vault from the command line.
//
//   scute login                                  save an access token (Vault > CLI access)
//   scute vault ls                               what you can use
//   scute vault run GitHub -- gh repo list       run a command with a secret in its environment
//   scute vault get GitHub                       print one
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants } from "node:os";
import { basename } from "node:path";
import { UsageError, parseArgs, parseBinding } from "./args.mjs";
import { ApiError, client } from "./api.mjs";
import { DEFAULT_API, apiUrl, deleteCredentials, readCredentials, saveCredentials } from "./config.mjs";

const HELP = `
  scute login                              Save an access token from Vault > CLI access
  scute logout                             Forget it on this computer
  scute whoami                             Who the token acts as, and until when

  scute vault ls                           Items switched on for the CLI
  scute vault run <item...> -- <command>   Run a command with the secrets in its environment
  scute vault get <item>                   Print one secret

  <item>  a name or id. VAR=<item> picks the variable, else the one saved with the item:
            scute vault run GitHub -- gh repo list
            scute vault run AWS_KEY=Deploy NPM_TOKEN=npm -- ./release.sh

  -w, --workspace <slug>   A client under the token's workspace
      --field username     With get: the username, address or variable instead of the secret (username, url, env_name)
      --json               With ls and whoami
      --api-url <url>      With login: another API address

  In CI, set SCUTE_VAULT_TOKEN instead of running scute login.
`;

const print = (s = "") => process.stdout.write(`${s}\n`);
const note = (s) => process.stderr.write(`${s}\n`);

function signedIn() {
  const saved = readCredentials();
  if (!saved) throw new UsageError("Not signed in. Make an access token in the dashboard under Vault > CLI access, then run: scute login");
  return client(saved);
}

// The token is typed unseen or piped in, never an argument: those end up in
// the shell's history and in the process list.
async function readToken() {
  if (!process.stdin.isTTY) {
    let piped = "";
    for await (const chunk of process.stdin) piped += chunk;
    return piped.trim();
  }
  process.stderr.write("Access token: ");
  return new Promise((resolve) => {
    let typed = "";
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.setEncoding("utf-8");
    stdin.resume();
    const done = (value) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      resolve(value);
    };
    function onData(chunk) {
      for (const c of chunk) {
        if (c === "\u0003") {
          done("");
          process.exit(130);
        } else if (c === "\r" || c === "\n") return done(typed.trim());
        else if (c === "\u007f" || c === "\b") typed = typed.slice(0, -1);
        else if (c >= " ") typed += c;
      }
    }
    stdin.on("data", onData);
  });
}

async function login(flags) {
  const api = apiUrl(flags["api-url"] ?? process.env.SCUTE_BASE_URL ?? DEFAULT_API);
  const token = await readToken();
  if (!token.startsWith("scvt_")) throw new UsageError("That isn't a vault access token. They start with scvt_ and are made in Vault > CLI access.");
  const me = await client({ token, api }).whoami();
  const path = saveCredentials({ token, api });
  print(`Signed in as ${me.person} in ${me.workspace.name}, until ${me.expires_at.slice(0, 10)}.`);
  note(`Saved in ${path}`);
  if (process.env.SCUTE_VAULT_TOKEN) note("SCUTE_VAULT_TOKEN is set, and is used instead of it.");
}

async function whoami(flags) {
  const me = await signedIn().whoami();
  if (flags.json) return print(JSON.stringify(me, null, 2));
  print(`${me.person} in ${me.workspace.name} (${me.workspace.slug})`);
  print(`Token "${me.token}", until ${me.expires_at.slice(0, 10)}`);
}

// Names are other people's text: no control characters into the terminal.
const clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

async function list(flags) {
  const { items, workspace } = await signedIn().items(flags.workspace);
  if (flags.json) return print(JSON.stringify(items, null, 2));
  if (!items.length) return note(`Nothing in ${workspace} is switched on for the CLI. Turn on "Use from the CLI" for an item in the vault, or pick a client with -w <client>.`);
  const rows = [["NAME", "KIND", "VARIABLE", "USERNAME"], ...items.map((i) => [i.name, i.kind, i.env_name, i.username].map(clean))];
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  for (const r of rows) print(r.map((v, c) => v.padEnd(widths[c])).join("  ").trimEnd());
}

const FIELDS = ["secret", "username", "url", "env_name"];
async function get(words, flags) {
  if (words.length !== 1) throw new UsageError("Name one item: scute vault get <item>");
  const field = flags.field ?? "secret";
  if (!FIELDS.includes(field)) throw new UsageError(`--field is one of ${FIELDS.join(", ")}`);
  const value = (await signedIn().read(words[0], { workspace: flags.workspace, command: "scute vault get" }))[field];
  if (value === undefined) throw new UsageError(`${words[0]} has no ${field}`);
  // Exactly the secret when it goes to a file or a pipe.
  process.stdout.write(process.stdout.isTTY && !value.endsWith("\n") ? `${value}\n` : value);
}

async function run(words, flags, command) {
  if (!command?.length) throw new UsageError("Put the command after --: scute vault run GitHub -- gh repo list");
  if (!words.length) throw new UsageError("Name at least one item: scute vault run GitHub -- gh repo list");
  const api = signedIn();
  const env = { ...process.env };
  // The command gets the secrets it was given, not the key to all of them.
  delete env.SCUTE_VAULT_TOKEN;
  const taken = new Set();
  for (const { item, env: asked } of words.map(parseBinding)) {
    const found = await api.read(item, { workspace: flags.workspace, command: basename(command[0]) });
    const name = asked ?? found.env_name;
    if (!name) throw new UsageError(`${item} has no variable saved with it. Say which: scute vault run VAR="${item}" -- ...`);
    if (taken.has(name)) throw new UsageError(`Two items go in ${name}. Give one another variable: OTHER="${item}"`);
    if (found.secret.includes("\0")) throw new UsageError(`${item} can't go in a variable. Use: scute vault get`);
    taken.add(name);
    env[name] = found.secret;
  }
  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { stdio: "inherit", env });
    // The terminal sends Ctrl-C to both; the command decides when to end.
    const forward = ["SIGTERM", "SIGHUP"].map((s) => [s, () => child.kill(s)]);
    process.on("SIGINT", () => {});
    forward.forEach(([s, f]) => process.on(s, f));
    child.on("error", (e) => reject(new UsageError(e.code === "ENOENT" ? `Command not found: ${command[0]}` : `Couldn't run ${command[0]}: ${e.message}`)));
    child.on("exit", (code, signal) => resolve(signal ? 128 + (constants.signals[signal] ?? 0) : code));
  });
}

async function main(argv) {
  const { words, flags, command } = parseArgs(argv);
  if (flags.version) return print(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")).version);
  if (flags.help || !words.length) return print(HELP);
  const [top, sub, ...rest] = words;
  if (top === "login") return login(flags);
  if (top === "logout") {
    deleteCredentials();
    return print("Signed out on this computer. The token still works elsewhere until you revoke it in Vault > CLI access.");
  }
  if (top === "whoami") return whoami(flags);
  if (top === "vault") {
    if (sub === "ls" || sub === "list") return list(flags);
    if (sub === "get") return get(rest, flags);
    if (sub === "run") return run(rest, flags, command);
  }
  throw new UsageError(`Unknown command: ${words.slice(0, 2).join(" ")}. See: scute --help`);
}

main(process.argv.slice(2)).catch((e) => {
  note(e instanceof UsageError || e instanceof ApiError ? e.message : `Something went wrong: ${e.message}`);
  process.exitCode = e instanceof UsageError ? 2 : 1;
});
