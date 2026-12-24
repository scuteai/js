// Reading a .env file, the way dotenv does: KEY=value, export, comments,
// quotes over several lines, \n in double quotes.
const LINE = /^\s*(?:export\s+)?([\w.-]+)[ \t]*=[ \t]*('(?:\\'|[^'])*'|"(?:\\"|[^"])*"|`(?:\\`|[^`])*`|[^#\r\n]*)?[ \t]*(?:#.*)?$/gm;

export function parseDotenv(text) {
  const out = {};
  for (const [, key, raw = ""] of text.replace(/\r\n?/g, "\n").matchAll(LINE)) {
    const value = raw.trim();
    const quote = /^(['"`])([\s\S]*)\1$/.exec(value);
    out[key] = !quote ? value : quote[1] === '"' ? quote[2].replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\"/g, '"') : quote[2];
  }
  return out;
}

// What changes from one file to another, by name. Never a value.
export function diffDotenv(from, to) {
  const a = parseDotenv(from);
  const b = parseDotenv(to);
  return {
    added: Object.keys(b).filter((k) => !(k in a)),
    changed: Object.keys(b).filter((k) => k in a && a[k] !== b[k]),
    removed: Object.keys(a).filter((k) => !(k in b)),
  };
}
