// The terminal: printing other people's text safely, and asking.
import { spawn } from "node:child_process";
import { UsageError } from "./args.mjs";

export const print = (s = "") => process.stdout.write(`${s}\n`);
export const note = (s) => process.stderr.write(`${s}\n`);
export const interactive = () => Boolean(process.stdin.isTTY && process.stderr.isTTY);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Names and reasons are other people's text: no control characters into the
// terminal, where they could hide or fake a line.
export const clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "");

export function table(head, rows) {
  const all = [head, ...rows.map((r) => r.map(clean))];
  const widths = head.map((_, c) => Math.max(...all.map((r) => r[c].length)));
  for (const r of all) print(r.map((v, c) => v.padEnd(widths[c])).join("  ").trimEnd());
}

async function piped() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf-8");
}

function typed(question, { hidden }) {
  process.stderr.write(question);
  return new Promise((resolve) => {
    const stdin = process.stdin;
    let line = "";
    stdin.setRawMode(true);
    stdin.setEncoding("utf-8");
    stdin.resume();
    const done = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      resolve(line);
    };
    function onData(chunk) {
      for (const c of chunk) {
        if (c === "\u0003") {
          line = "";
          done();
          process.exit(130);
        } else if (c === "\r" || c === "\n") return done();
        else if (c === "\u007f" || c === "\b") {
          if (line && !hidden) process.stderr.write("\b \b");
          line = line.slice(0, -1);
        } else if (c >= " ") {
          line += c;
          if (!hidden) process.stderr.write(c);
        }
      }
    }
    stdin.on("data", onData);
  });
}

// A secret is typed unseen or piped in, never an argument: those end up in
// the shell's history and in the process list. A pipe's last line break goes,
// unless the text has more lines (a key, a file).
export async function readSecret(question) {
  if (process.stdin.isTTY) return typed(question, { hidden: true });
  const text = await piped();
  return /\n.*\n/s.test(text) ? text : text.replace(/\r?\n$/, "");
}

export async function ask(question) {
  if (!interactive()) throw new UsageError(`${question.replace(/[:\s]+$/, "")} is needed, and there is no terminal to ask in`);
  return (await typed(question, { hidden: false })).trim();
}

export async function confirm(question, { yes = false, hint = "Add --yes to go ahead" } = {}) {
  if (yes) return true;
  if (!interactive()) throw new UsageError(`${question} ${hint}`);
  return /^y(es)?$/i.test(await ask(`${question} [y/N] `));
}

// Opens a web address, if this computer can. Never through a shell.
export function openBrowser(url) {
  if (process.env.SCUTE_NO_BROWSER || process.env.SSH_CONNECTION) return false;
  const [cmd, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
