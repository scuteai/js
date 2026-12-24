// Where the access token lives: SCUTE_TOKEN, else a file only you can read.
// The API address is saved with the token, so a token is only ever sent to
// the address it was saved for.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { UsageError } from "./args.mjs";

export const DEFAULT_API = "https://api.scute.io";

export const configDir = (env = process.env) =>
  env.SCUTE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "scute");
export const credentialsPath = (env) => join(configDir(env), "credentials.json");
const trustPath = (env) => join(configDir(env), "projects.json");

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

// Private from the start, then moved into place whole.
export function writePrivate(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const next = `${path}.${process.pid}.tmp`;
  writeFileSync(next, text, { mode: 0o600, flag: "wx" });
  chmodSync(next, 0o600);
  renameSync(next, path);
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
};

export function readCredentials(env = process.env) {
  if (env.SCUTE_TOKEN) return { token: env.SCUTE_TOKEN.trim(), api: apiUrl(env.SCUTE_BASE_URL || DEFAULT_API), from: "SCUTE_TOKEN" };
  const saved = readJson(credentialsPath(env));
  return typeof saved?.token === "string" && saved.token ? { token: saved.token, api: apiUrl(saved.api || DEFAULT_API), from: credentialsPath(env) } : null;
}

export function saveCredentials({ token, api }, env = process.env) {
  mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
  writePrivate(credentialsPath(env), `${JSON.stringify({ token, api }, null, 2)}\n`);
  return credentialsPath(env);
}

export const deleteCredentials = (env = process.env) => rmSync(credentialsPath(env), { force: true });

// The client picked with scute use, for the sign-in saved here. A token from
// the environment (CI) never picks up what someone chose at a keyboard.
const choicePath = (env) => join(configDir(env), "workspace.json");
export const usedWorkspace = (env = process.env) => (env.SCUTE_TOKEN ? undefined : readJson(choicePath(env))?.workspace);
export function useWorkspace(workspace, env = process.env) {
  if (!workspace) return rmSync(choicePath(env), { force: true });
  mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
  writePrivate(choicePath(env), `${JSON.stringify({ workspace })}\n`);
}

// Names seen lately, for tab completion. Never a secret.
const namesPath = (env) => join(configDir(env), "names.json");
export const cachedNames = (key, env) => {
  const c = readJson(namesPath(env))?.[key];
  return c && Date.now() - c.at < 60_000 ? c.names : null;
};
export function cacheNames(key, names, env) {
  writePrivate(namesPath(env), `${JSON.stringify({ ...readJson(namesPath(env)), [key]: { at: Date.now(), names } })}\n`);
}
export const forgetNames = (env = process.env) => rmSync(namesPath(env), { force: true });

// Project files this person has said yes to: path -> a hash of what it asked for.
export const trustedProject = (path, env) => readJson(trustPath(env))?.[path] ?? null;
export function trustProject(path, hash, env) {
  mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
  writePrivate(trustPath(env), `${JSON.stringify({ ...readJson(trustPath(env)), [path]: hash }, null, 2)}\n`);
}
