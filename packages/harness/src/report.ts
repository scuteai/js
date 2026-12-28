// What a content detection looks like on its way to Scute
// (POST /v1/auth/:app_id/agent/findings). The API refuses a whole batch over
// one name it doesn't accept, so every report is shaped here first.

/** At most this many kinds in one finding; the rest are counted together as "other". */
const KINDS_MAX = 20;
const NAME_MAX = 40;
const TOOL_MAX = 200;

/** One half of a kind name: [a-z0-9][a-z0-9_.-]{0,39}. Empty when nothing usable is left. */
const name = (raw: string) =>
  raw
    .replace(/[^A-Za-z0-9_.-]/gu, "_")
    .toLowerCase()
    .replace(/^[_.-]+/, "")
    .slice(0, NAME_MAX);

/**
 * Kind counts as the API accepts them, whatever a provider called its
 * kinds: lowercase names of letters, digits, "_", "." and "-" (anything else
 * becomes "_"), starting with a letter or digit, at most 40 characters, with
 * one optional ":subkind" of the same form; whole counts above 0; at most 20
 * kinds, the first 19 as they are and the rest counted together as "other".
 * A name with nothing usable in it is "other" too.
 */
export function reportKinds(kinds: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [raw, n] of Object.entries(kinds)) {
    const count = Math.floor(Number(n));
    if (!(count > 0)) continue;
    const at = raw.indexOf(":");
    const family = name(at < 0 ? raw : raw.slice(0, at)) || "other";
    const sub = at < 0 ? "" : name(raw.slice(at + 1));
    const key = sub ? `${family}:${sub}` : family;
    out[key] = (out[key] ?? 0) + count;
  }
  const names = Object.keys(out);
  if (names.length <= KINDS_MAX) return out;
  const kept: Record<string, number> = {};
  let other = 0;
  names.forEach((key, i) => {
    if (i < KINDS_MAX - 1) kept[key] = out[key];
    else other += out[key];
  });
  kept.other = (kept.other ?? 0) + other;
  return kept;
}

/** A tool name as the API takes it: trimmed, at most 200 characters, never empty. */
export const reportTool = (tool: string) => String(tool ?? "").trim().slice(0, TOOL_MAX) || "unknown";
