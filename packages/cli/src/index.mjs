#!/usr/bin/env node
// scute: Scute from the command line. Each command's own file says more:
// run.mjs (scute run, scute.json), envfile.mjs (scute env), ssh.mjs,
// helpdesk.mjs (helpdesk, approvals, logs).
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename } from "node:path";
import { UsageError, parseArgs, parseBinding } from "./args.mjs";
import { ApiError, client, pollSignIn, startSignIn } from "./api.mjs";
import { copySecret } from "./clipboard.mjs";
import { complete, completion } from "./completion.mjs";
import { DEFAULT_API, apiUrl, deleteCredentials, forgetNames, readCredentials, saveCredentials, useWorkspace, usedWorkspace } from "./config.mjs";
import { env } from "./envfile.mjs";
import { approvals, helpdesk, logs } from "./helpdesk.mjs";
import { clean, interactive, note, openBrowser, print, readSecret, sleep, table } from "./io.mjs";
import { password } from "./password.mjs";
import { PROJECT_FILE, collect, initProject, runProject, start } from "./run.mjs";
import { ssh } from "./ssh.mjs";
import { use } from "./use.mjs";

const HELP = `
  Sign in
    scute login                          Approve this computer in your browser
    scute login --token                  Paste an access token instead
    scute logout | scute whoami
    scute use [client]                   Work in a client from now on

  Vault
    scute vault ls                       What you can use here
    scute vault get <item> [--copy]      Print one secret, or copy it for 30 seconds
    scute vault add <name>               Save one: typed, piped in, or --file <path>
    scute vault set <name>               Replace the secret of one
    scute vault generate <name>          Make a strong password and save it
    scute vault run <item...> -- <cmd>   Run a command with secrets in its environment

  Projects
    scute env push | pull | diff [file]  Move a .env file between computers
    scute env push | pull --all          Every .env file in the repository
    scute init VAR=<item>...             List what this project needs, in ${PROJECT_FILE}
    scute run -- <cmd>                   Run a command with them

  Servers
    scute ssh <item> [address]           Sign in with an SSH key from the vault

  Helpdesk
    scute helpdesk clients | find <text>
    scute verify <person>                Check it's them, on their phone
    scute helpdesk unlock | lock | sign-out | reset-password <person>
    scute approvals [approve | deny <id>]
    scute logs [--follow]

  -w, --workspace <client>   Work in a client of your workspace
  -y, --yes                  Don't ask
      --json                 For ls, whoami, find, approvals and logs
      --reason <why>         The reason, where a workspace asks for one before an action
  scute <command> --help     Its options

  Tab completion: scute completion
  In CI, set SCUTE_TOKEN instead of signing in.
`;

const MORE = {
  use: `
  scute use            The clients you can work in, and the one you are in
  scute use <client>   Work in it until you change it, instead of -w each time
  scute use --clear    Back to your own workspace
    -w and a project's own workspace win over it.
`,
  completion: `
  scute completion zsh|bash|fish   The script for your shell. Without one: how to turn it on
`,
  login: `
  scute login [--allow <what>] [--name <computer>] [--api-url <url>]
    --allow   What this computer asks to do, separated by commas:
              vault, vault:write, approvals, helpdesk, logs, or all.
              You choose in the browser. Default: vault,vault:write,logs
    --token   Paste an access token made in Vault > CLI access
`,
  vault: `
  scute vault get <item> [--copy] [--field username|url|env_name]
  scute vault add <name> [--kind token|login|ssh_key|env|note] [--file <path>]
                         [--username <name>] [--url <address>] [--env <VARIABLE>] [--expires 2027-01-31]
  scute vault set <name> [--file <path>] [--expires <date>]
  scute vault generate <name> [--length 24] [--no-symbols] [--copy] [--replace]
                              [--username <name>] [--url <address>] [--env <VARIABLE>]
  scute vault run <item...> -- <command>
    <item> is a name or id. VAR=<item> picks the variable, else the one saved with it:
      scute vault run GitHub -- gh repo list
      scute vault run AWS_KEY=Deploy NPM_TOKEN=npm -- ./release.sh
    --reason <why>   Where a rule of the workspace asks for a reason before the vault is used.
                     Without it you are asked in the terminal; a script has to pass it.
`,
  env: `
  scute env push [file] [--name <item>]   Save .env in the vault
  scute env pull [file] [--name <item>]   Write it here, readable only by you
  scute env diff [file] [--name <item>]   What differs, by name, never the values
  scute env push --all                    Every .env file in the repository, but those committed to git
  scute env pull --all                    Each back in its own folder
    The name is the repository's and the file's, so it is the same on every computer.
`,
  init: `
  scute init VAR=<item>... [--env <item>] [-w <client>]
    --env   Also give commands every variable of a saved .env file
`,
  ssh: `
  scute ssh <item> [user@host[:port]] [-- <command>]
  scute ssh <user@host> --key <item>
    The address and username saved with the key are used when you give none.
`,
  helpdesk: `
  scute helpdesk clients
  scute helpdesk find <name or email>
  scute helpdesk verify <person> [--method push|approve|code|duo|duo_passcode]
  scute helpdesk unlock|lock|sign-out|reset-password <person>
    --provider google    Their Google Workspace account instead of Microsoft
    --temporary          reset-password: make a temporary password, shown once
    --reason <why>       For the approval, or for a rule that asks for a reason, when one is needed
`,
  approvals: `
  scute approvals [--all]
  scute approvals approve <id> [--comment <text>] [--for-an-hour]
  scute approvals deny <id> [--comment <text>]
`,
  logs: `
  scute logs [--follow] [--limit 20] [--category <name>] [--json]
`,
};

// --reason, for a call a reason rule of the workspace covers (api.mjs asks when it is missing).
let reasonFlag;
function connect(workspace) {
  const saved = readCredentials();
  if (!saved) throw new UsageError("Not signed in. Run: scute login");
  return client(saved, workspace ?? usedWorkspace(), { reason: reasonFlag });
}

// ---- Signing in ------------------------------------------------------------------

const SCOPES = ["vault", "vault:write", "approvals", "helpdesk", "logs"];
function scopesFrom(allow) {
  if (!allow) return ["vault", "vault:write", "logs"];
  if (allow === "all") return SCOPES;
  const asked = allow.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = asked.filter((s) => !SCOPES.includes(s));
  if (bad.length) throw new UsageError(`--allow takes ${SCOPES.join(", ")} or all, not ${bad.join(", ")}`);
  // Adding one keeps what a computer normally has.
  return [...new Set(["vault", ...asked])];
}

async function browserLogin(api, flags) {
  const asked = await startSignIn(api, { device_name: flags.name ?? hostname().replace(/\.local$/, ""), scopes: scopesFrom(flags.allow) });
  note(`\n  Your code: ${asked.user_code}\n\n  Type it at ${asked.url}\n`);
  if (interactive()) openBrowser(asked.url);
  note("  Waiting for you to approve this computer. Ctrl-C stops.");
  const wait = Number(process.env.SCUTE_POLL_MS) || asked.interval * 1000;
  for (;;) {
    await sleep(wait);
    try {
      const token = await pollSignIn(api, asked.device_code);
      if (token) return token;
    } catch (e) {
      if (!(e instanceof ApiError) || (e.status !== 0 && e.status !== 429 && e.status < 500)) throw e;
    }
  }
}

async function login(flags) {
  const api = apiUrl(flags["api-url"] ?? process.env.SCUTE_BASE_URL ?? DEFAULT_API);
  const token = flags.token ? (await readSecret("Access token: ")).trim() : await browserLogin(api, flags);
  if (!token.startsWith("scli_")) throw new UsageError("That isn't a Scute CLI access token. They start with scli_ and are made in Vault > CLI access.");
  const me = await client({ token, api }).whoami();
  const path = saveCredentials({ token, api });
  // Picked under another sign-in, which may not reach the same clients.
  useWorkspace(null);
  forgetNames();
  print(`Signed in as ${clean(me.person)} in ${clean(me.workspace.name)}, until ${me.expires_at.slice(0, 10)}.`);
  note(`Allowed: ${me.scopes.join(", ")}. Saved in ${path}`);
  if (process.env.SCUTE_TOKEN) note("SCUTE_TOKEN is set, and is used instead of it.");
}

// The token stops working everywhere, not only here.
async function logout() {
  const saved = readCredentials({ ...process.env, SCUTE_TOKEN: "" });
  if (!saved) return note("Not signed in.");
  let revoked = true;
  try {
    await client(saved).signOut();
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    revoked = e.status === 401;
  }
  deleteCredentials();
  useWorkspace(null);
  forgetNames();
  print(revoked ? "Signed out." : "Signed out on this computer, but Scute couldn't be told. Revoke it in Vault > CLI access.");
}

async function whoami(flags) {
  const me = await connect(flags.workspace).whoami();
  if (flags.json) return print(JSON.stringify(me, null, 2));
  print(`${clean(me.person)} in ${clean(me.workspace.name)} (${me.workspace.slug})`);
  print(`"${clean(me.token)}", until ${me.expires_at.slice(0, 10)}. Allowed: ${me.scopes.join(", ")}`);
  if (usedWorkspace()) print(`Working in ${clean(usedWorkspace())}. Back to your own: scute use --clear`);
}

// ---- Vault -------------------------------------------------------------------------

async function list(flags) {
  const { items, workspace } = await connect(flags.workspace).items();
  if (flags.json) return print(JSON.stringify(items, null, 2));
  if (!items.length) return note(`Nothing in ${workspace} is switched on for the CLI. Save something with scute vault add, turn on "Use from the CLI" for an item in the vault, or pick a client with -w <client>.`);
  table(["NAME", "KIND", "VARIABLE", "USERNAME"], items.map((i) => [i.name, i.kind, i.env_name, i.username]));
}

const copied = (text) => note(`Copied. It leaves the clipboard in ${copySecret(text)} seconds.`);

const FIELDS = ["secret", "username", "url", "env_name"];
async function get(words, flags) {
  if (words.length !== 1) throw new UsageError("Name one item: scute vault get <item>");
  const field = flags.field ?? "secret";
  if (!FIELDS.includes(field)) throw new UsageError(`--field is one of ${FIELDS.join(", ")}`);
  const value = (await connect(flags.workspace).read(words[0], "scute vault get"))[field];
  if (value === undefined) throw new UsageError(`${words[0]} has no ${field}`);
  if (flags.copy) return copied(value);
  // Exactly the secret when it goes to a file or a pipe.
  process.stdout.write(process.stdout.isTTY && !value.endsWith("\n") ? `${value}\n` : value);
}

const KINDS = ["login", "token", "ssh_key", "env", "note"];
async function save(words, flags, replace) {
  if (words.length !== 1) throw new UsageError(`Name it: scute vault ${replace ? "set" : "add"} GitHub`);
  if (flags.kind && !KINDS.includes(flags.kind)) throw new UsageError(`--kind is one of ${KINDS.join(", ")}`);
  if (flags.expires && !/^\d{4}-\d{2}-\d{2}$/.test(flags.expires)) throw new UsageError("--expires is a date, like 2027-01-31");
  // Signed in first, so nobody types a secret for nothing.
  const api = connect(flags.workspace);
  let secret;
  if (flags.file) {
    try {
      secret = readFileSync(flags.file, "utf-8");
    } catch {
      throw new UsageError(`Couldn't read ${flags.file}`);
    }
  } else secret = await readSecret(`Secret for ${words[0]}: `);
  if (!secret.trim()) throw new UsageError("The secret is empty");
  const kind = flags.kind ?? (/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(secret.trimStart()) ? "ssh_key" : flags.username ? "login" : "token");
  const saved = await api.save({
    name: words[0], secret, kind: replace ? flags.kind : kind, username: flags.username, url: flags.url, env_name: flags.env,
    expires_at: flags.expires ? `${flags.expires}T23:59:59Z` : undefined, replace,
  });
  forgetNames();
  print(replace ? `${clean(saved.name)} has the new secret.` : `${clean(saved.name)} is in the vault, and you can use it from the CLI.`);
}

async function generate(words, flags) {
  if (words.length !== 1) throw new UsageError('Name it: scute vault generate "Office Wi-Fi"');
  const length = flags.length ? Number(flags.length) : 24;
  if (!Number.isInteger(length) || length < 12 || length > 128) throw new UsageError("--length is 12 to 128");
  const secret = password(length, !flags["no-symbols"]);
  const replace = Boolean(flags.replace);
  const saved = await connect(flags.workspace).save({ name: words[0], secret, kind: replace ? undefined : "login", username: flags.username, url: flags.url, env_name: flags.env, replace });
  forgetNames();
  print(`${clean(saved.name)} has a new password of ${length} characters, saved in the vault.`);
  if (flags.copy) copied(secret);
  else note(`Get it: scute vault get "${words[0]}" --copy`);
}

async function vaultRun(words, flags, command) {
  if (!command?.length) throw new UsageError("Put the command after --: scute vault run GitHub -- gh repo list");
  if (!words.length) throw new UsageError("Name at least one item: scute vault run GitHub -- gh repo list");
  const bindings = words.map(parseBinding);
  return start(command, await collect(connect(flags.workspace), bindings, basename(command[0])));
}

// ---- Which command -------------------------------------------------------------------

// Answers an exit code for the commands that run another one.
async function main(argv) {
  // Asked by the shell on Tab: it never says anything but words.
  if (argv[0] === "__complete") return print((await complete(argv.slice(argv[1] === "--" ? 2 : 1)).catch(() => [])).join("\n"));
  const { words, flags, command } = parseArgs(argv);
  reasonFlag = flags.reason;
  if (flags.version) return print(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")).version);
  const [top, sub, ...rest] = words;
  if (flags.help || !top) return print(MORE[top === "verify" ? "helpdesk" : top] ?? HELP);
  const after = words.slice(1);
  switch (top) {
    case "help": return print(MORE[sub] ?? HELP);
    case "login": return login(flags);
    case "logout": return logout();
    case "whoami": return whoami(flags);
    case "vault":
      switch (sub) {
        case "ls": case "list": return list(flags);
        case "get": return get(rest, flags);
        case "add": return save(rest, flags, Boolean(flags.replace));
        case "set": return save(rest, flags, true);
        case "generate": return generate(rest, flags);
        case "run": return vaultRun(rest, flags, command);
      }
      break;
    case "use": return use(after, flags);
    case "completion": return completion(sub);
    case "env": return env(sub, rest, flags, connect);
    case "init": return print(`Wrote ${initProject(after, flags)}. It names items, not secrets, so commit it. Then: scute run -- <command>`);
    case "run": return runProject(connect, flags, command);
    case "ssh": return ssh(after, flags, command, connect(flags.workspace));
    case "verify": return helpdesk("verify", after, flags, connect(flags.workspace));
    case "helpdesk": return helpdesk(sub, rest, flags, connect(flags.workspace));
    case "approvals": return approvals(sub, rest, flags, connect(flags.workspace));
    case "logs": return logs(flags, connect(flags.workspace));
  }
  throw new UsageError(`Unknown command: ${words.slice(0, 2).join(" ")}. See: scute --help`);
}

// A closed pipe (scute logs | head) is an ordinary end.
process.stdout.on("error", (e) => process.exit(e.code === "EPIPE" ? 0 : 1));

main(process.argv.slice(2)).then(
  (code) => { if (typeof code === "number") process.exitCode = code; },
  (e) => {
    note(e instanceof UsageError || e instanceof ApiError ? clean(e.message) : `Something went wrong: ${e.message}`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  },
);
