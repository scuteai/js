// Copying a secret, and taking it off the clipboard again. Run by itself
// (node clipboard.mjs), it is the part that waits and clears.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { UsageError } from "./args.mjs";

const CLEAR_MS = Number(process.env.SCUTE_CLEAR_MS) || 30_000;
// [copy, paste] for each clipboard; the first that works here.
const TOOLS = process.platform === "darwin" ? [[["pbcopy"], ["pbpaste"]]]
  : process.platform === "win32" ? [[["powershell", "-NoProfile", "-Command", "$input | Set-Clipboard"], ["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"]]]
  : [[["wl-copy"], ["wl-paste", "-n"]], [["xclip", "-selection", "clipboard"], ["xclip", "-selection", "clipboard", "-o"]], [["xsel", "-ib"], ["xsel", "-ob"]]];

// pbcopy reads its input in the locale's encoding.
const env = { ...process.env, ...(process.platform === "darwin" ? { LC_CTYPE: "UTF-8" } : {}) };
const put = ([cmd, ...args], text) => spawnSync(cmd, args, { input: text, stdio: ["pipe", "ignore", "ignore"], env, timeout: 5000 }).status === 0;
const take = ([cmd, ...args]) => spawnSync(cmd, args, { encoding: "utf-8", env, timeout: 5000, maxBuffer: 10_000_000 }).stdout ?? "";

export function copySecret(text) {
  const tool = TOOLS.findIndex(([copy]) => put(copy, text));
  if (tool < 0) throw new UsageError("No clipboard here. On Linux, install wl-clipboard or xclip.");
  // It outlives this command. The secret goes in through a pipe: an argument
  // would show in the process list.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), String(tool)], { detached: true, stdio: ["pipe", "ignore", "ignore"], env });
  child.stdin.end(text);
  child.unref();
  return CLEAR_MS / 1000;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const text = Buffer.concat(chunks).toString("utf-8");
  await new Promise((r) => setTimeout(r, CLEAR_MS));
  const [copy, paste] = TOOLS[Number(process.argv[2])] ?? TOOLS[0];
  // Something copied since then stays.
  if (take(paste).replace(/\r?\n$/, "") === text.replace(/\r?\n$/, "")) put(copy, "");
}
