// Where the access token lives: SCUTE_VAULT_TOKEN, else a file only you can
// read. The API address is saved with the token, so a token is only ever
// sent to the address it was saved for.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { UsageError } from "./args.mjs";

export const DEFAULT_API = "https://api.scute.io";

export const configDir = (env = process.env) =>
  env.SCUTE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "scute");
export const credentialsPath = (env) => join(configDir(env), "credentials.json");

// https, or a local address while developing.
export function apiUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError(`"${value}" isn't a web address`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new UsageError("The API address has to start with https://");
  return url.href.replace(/\/+$/, "");
}

export function readCredentials(env = process.env) {
  if (env.SCUTE_VAULT_TOKEN) return { token: env.SCUTE_VAULT_TOKEN.trim(), api: apiUrl(env.SCUTE_BASE_URL || DEFAULT_API), from: "SCUTE_VAULT_TOKEN" };
  try {
    const saved = JSON.parse(readFileSync(credentialsPath(env), "utf-8"));
    if (typeof saved.token === "string" && saved.token) return { token: saved.token, api: apiUrl(saved.api || DEFAULT_API), from: credentialsPath(env) };
  } catch (e) {
    if (e instanceof UsageError) throw e;
    // No file yet, or not one of ours: not signed in.
  }
  return null;
}

export function saveCredentials({ token, api }, env = process.env) {
  mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
  const path = credentialsPath(env);
  const next = `${path}.${process.pid}`;
  // Written private from the start, then moved into place whole.
  writeFileSync(next, `${JSON.stringify({ token, api }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
  return path;
}

export const deleteCredentials = (env = process.env) => rmSync(credentialsPath(env), { force: true });
