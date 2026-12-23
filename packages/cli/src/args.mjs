// Command line parsing: small enough to have no dependency for it.

export class UsageError extends Error {}

const VALUE_FLAGS = new Set(["workspace", "field", "api-url"]);
const BARE_FLAGS = new Set(["json", "help", "version"]);
const SHORT = { "-w": "--workspace", "-h": "--help", "-v": "--version" };

// Everything after "--" is the command to run, untouched.
export function parseArgs(argv) {
  const cut = argv.indexOf("--");
  const own = cut < 0 ? argv : argv.slice(0, cut);
  const out = { words: [], flags: {}, command: cut < 0 ? null : argv.slice(cut + 1) };
  for (let i = 0; i < own.length; i++) {
    const arg = SHORT[own[i]] ?? own[i];
    if (!arg.startsWith("-")) {
      out.words.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    if (BARE_FLAGS.has(name) && eq < 0) out.flags[name] = true;
    else if (VALUE_FLAGS.has(name)) {
      const value = eq < 0 ? own[++i] : arg.slice(eq + 1);
      if (!value) throw new UsageError(`${arg} needs a value`);
      out.flags[name] = value;
    } else throw new UsageError(`Unknown option ${arg}`);
  }
  return out;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// "GITHUB_TOKEN=GitHub" puts the item GitHub in GITHUB_TOKEN; "GitHub" alone
// uses the variable saved with the item.
export function parseBinding(word) {
  const eq = word.indexOf("=");
  if (eq < 0) return { item: word, env: null };
  const env = word.slice(0, eq);
  const item = word.slice(eq + 1);
  if (!ENV_NAME.test(env)) throw new UsageError(`"${env}" can't be a variable name`);
  if (!item) throw new UsageError(`${env}= needs an item after it`);
  return { item, env };
}
