// Tab completion: scute completion zsh|bash|fish prints a script that asks
// `scute __complete` what could come next. Clients and items are read from
// Scute and remembered for a minute.
import { UsageError } from "./args.mjs";
import { client } from "./api.mjs";
import { cacheNames, cachedNames, readCredentials, usedWorkspace } from "./config.mjs";
import { clean, print } from "./io.mjs";
import { findProject } from "./run.mjs";

const SUBS = {
  vault: ["ls", "get", "add", "set", "generate", "run"],
  env: ["push", "pull", "diff"],
  helpdesk: ["clients", "find", "verify", "unlock", "lock", "sign-out", "reset-password"],
  approvals: ["approve", "deny"],
  completion: ["zsh", "bash", "fish"],
};
const TOP = ["login", "logout", "whoami", "use", "vault", "env", "init", "run", "ssh", "verify", "helpdesk", "approvals", "logs", "completion", "help"];
const FLAGS = {
  login: ["--allow", "--name", "--token", "--api-url"], use: ["--clear"], "vault get": ["--copy", "--field", "--reason"],
  "vault add": ["--kind", "--file", "--username", "--url", "--env", "--expires", "--reason"], "vault set": ["--file", "--expires", "--reason"],
  "vault generate": ["--length", "--no-symbols", "--copy", "--replace", "--username", "--url", "--env", "--reason"],
  "env push": ["--all", "--name", "--yes", "--reason"], "env pull": ["--all", "--name", "--yes", "--reason"], "env diff": ["--name", "--reason"], ssh: ["--key", "--user", "--reason"],
  "helpdesk reset-password": ["--temporary", "--provider", "--reason"], "helpdesk verify": ["--method"], verify: ["--method"],
  "helpdesk unlock": ["--provider", "--reason"], "helpdesk lock": ["--provider", "--reason"], "helpdesk sign-out": ["--provider", "--reason"],
  "vault ls": ["--reason"], "vault run": ["--reason"],
  approvals: ["--all"], "approvals approve": ["--comment", "--for-an-hour"], logs: ["--follow", "--limit", "--category", "--json"],
};
const VALUES = { "--kind": ["login", "token", "ssh_key", "env", "note"], "--field": ["username", "url", "env_name"], "--provider": ["entra", "google"],
  "--method": ["push", "approve", "code", "duo", "duo_passcode"], "--allow": ["all", "vault", "vault:write", "approvals", "helpdesk", "logs"] };

async function names(key, read) {
  const known = cachedNames(key);
  if (known) return known;
  const saved = readCredentials();
  if (!saved) return [];
  const fresh = await read(saved);
  cacheNames(key, fresh);
  return fresh;
}
const clients = () => names("clients", async (s) => (await client(s).workspaces()).workspaces.map((w) => w.slug));
// Tab never asks for a reason: a client whose list a reason rule covers offers no names.
const items = (workspace) => names(`items:${workspace ?? ""}`, async (s) => (await client(s, workspace, { ask: async () => { throw new Error("a reason is needed"); } }).items()).items.map((i) => i.name));

// words: everything after "scute", the last being the one under the cursor.
export async function complete(words) {
  const now = words.at(-1) ?? "";
  const before = words.slice(0, -1);
  if (before.includes("--")) return [];
  const last = before.at(-1);
  const w = before.findIndex((x) => x === "-w" || x === "--workspace");
  // The one before a flag's value isn't a command.
  const plain = before.filter((x, i) => !x.startsWith("-") && !["-w", "--workspace", ...Object.keys(VALUES)].includes(before[i - 1]));
  const command = SUBS[plain[0]] ? plain.slice(0, 2).join(" ") : plain[0];
  let found = [];
  if (last === "-w" || last === "--workspace") found = await clients();
  else if (VALUES[last]) found = VALUES[last];
  else if (now.startsWith("-")) found = [...(FLAGS[command] ?? []), "--workspace", "--help"];
  else if (!plain.length) found = TOP;
  else if (SUBS[plain[0]] && plain.length === 1) found = SUBS[plain[0]];
  else if (command === "use") found = await clients();
  else if (["vault get", "vault set", "vault run"].includes(command) || (plain[0] === "ssh" && plain.length === 1) || last === "--key") {
    found = await items((w >= 0 ? before[w + 1] : undefined) ?? (plain[0] === "env" ? findProject()?.workspace : undefined) ?? usedWorkspace());
  }
  return found.map(clean).filter((x) => x.toLowerCase().startsWith(now.toLowerCase()));
}

// An item's name is a teammate's text: every script quotes it, and none lets
// the shell read it as code.
const SCRIPTS = {
  zsh: `
(( $+functions[compdef] )) || { autoload -Uz compinit && compinit }
_scute() {
  local -a found
  found=("\${(@f)$(scute __complete -- "\${(@Q)words[2,CURRENT]}" 2>/dev/null)}")
  if [[ -n "\${found[1]}" ]]; then compadd -U -- "\${found[@]}"; else _files; fi
}
compdef _scute scute`,
  bash: `
_scute() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" line
  COMPREPLY=()
  case "$cur" in [\\"\\']*) return ;; esac
  while IFS= read -r line; do
    [ -n "$line" ] && COMPREPLY+=("$(printf '%q' "$line")")
  done < <(scute __complete -- "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null)
}
complete -o default -F _scute scute`,
  fish: `
complete -c scute -f -a '(scute __complete -- (commandline -opc)[2..-1] (commandline -ct) 2>/dev/null)'`,
};

export function completion(shell) {
  if (!SCRIPTS[shell]) {
    if (shell) throw new UsageError("scute completion zsh, bash or fish");
    return print(`Turn it on by adding a line to your shell's own file:
  zsh   ~/.zshrc                    eval "$(scute completion zsh)"
  bash  ~/.bashrc                   eval "$(scute completion bash)"
  fish  ~/.config/fish/config.fish  scute completion fish | source`);
  }
  print(SCRIPTS[shell].trim());
}
