// scute ssh <item>: signs in with a private key from the vault. The key goes
// from memory into an ssh-agent started for this one connection, never to a
// file, and the agent is stopped when the connection ends.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageError } from "./args.mjs";
import { note, sleep } from "./io.mjs";
import { start } from "./run.mjs";

const HOST = /^[A-Za-z0-9_[][A-Za-z0-9._:%\]-]*$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9._@\\-]*$/;

// "ssh://deploy@web1:2222", "web1:2222", "deploy@10.0.0.4", "fe80::1".
export function parseTarget(text) {
  let rest = text.trim().replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
  const at = rest.lastIndexOf("@");
  const user = at < 0 ? undefined : rest.slice(0, at);
  rest = rest.slice(at + 1);
  const port = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(rest);
  const host = (port ? port[1] : rest).replace(/^\[|\]$/g, "");
  // These become ssh's own arguments: nothing that could read as an option.
  if (!HOST.test(host)) throw new UsageError(`"${text}" isn't an address ssh can use`);
  if (user !== undefined && !USER.test(user)) throw new UsageError(`"${user}" isn't a username ssh can use`);
  return { user, host, port: port ? port[2] : undefined };
}

export async function ssh(words, flags, command, api) {
  if (process.platform === "win32") throw new UsageError("scute ssh needs a Mac or Linux for now. In WSL it works.");
  if (!words.length || words.length > 2) throw new UsageError("scute ssh <item> [address], or scute ssh <address> --key <item>");
  const item = flags.key ?? words[0];
  const address = flags.key ? words[0] : words[1];
  const found = await api.read(item, "ssh");
  if (found.kind !== "ssh_key") throw new UsageError(`${item} isn't an SSH key. ssh can't be handed a password: see it with scute vault get "${item}"`);
  if (!address && !found.url) throw new UsageError(`${item} has no address saved with it. Say where: scute ssh "${item}" web1.example.com`);
  const target = parseTarget(address ?? found.url);
  const user = flags.user ?? target.user ?? (found.username || undefined);
  if (user && !USER.test(user)) throw new UsageError(`"${user}" isn't a username ssh can use`);

  const dir = mkdtempSync(join(tmpdir(), "scute-ssh-"));
  const socket = join(dir, "agent");
  const agent = spawn("ssh-agent", ["-D", "-a", socket], { stdio: "ignore" });
  const stop = () => {
    agent.kill();
    rmSync(dir, { recursive: true, force: true });
  };
  process.on("exit", stop);
  let failed = false;
  agent.on("error", () => (failed = true));
  try {
    for (let i = 0; i < 100 && !existsSync(socket) && !failed; i++) await sleep(20);
    if (!existsSync(socket)) throw new UsageError("Couldn't start ssh-agent. Is OpenSSH installed?");
    // A key with a passphrase asks for it in the terminal.
    const key = found.secret.replace(/\r\n/g, "\n").replace(/\n*$/, "\n");
    const added = spawnSync("ssh-add", ["-q", "-"], { input: key, stdio: ["pipe", "ignore", "pipe"], encoding: "utf-8", env: { ...process.env, SSH_AUTH_SOCK: socket } });
    if (added.status !== 0) throw new UsageError(`ssh-add didn't take the key in ${item}: ${added.stderr.trim() || "it isn't a private key"}`);
    note(`Connecting to ${target.host}${user ? ` as ${user}` : ""} with ${item}`);
    return await start(["ssh", "-o", `IdentityAgent=${socket}`, "-o", "ForwardAgent=no", ...(user ? ["-l", user] : []), ...(target.port ? ["-p", target.port] : []), "--", target.host, ...(command ?? [])]);
  } finally {
    stop();
  }
}
