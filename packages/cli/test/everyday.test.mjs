// scute use, --copy, vault generate, tab completion and env --all, with the
// real command against a small API stand-in.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { placeFor } from "../src/envfile.mjs";
import { password } from "../src/password.mjs";

const BIN = fileURLToPath(new URL("../src/index.mjs", import.meta.url));
const EVIL = "x$(touch pwned)`touch pwned`";
let server, api, home, dir, bin, items, calls;
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)));

before(async () => {
  server = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : undefined;
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace("/v1/cli", "");
    calls.push({ path, method: req.method, workspace: url.searchParams.get("workspace"), body });
    const send = (status, json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(status === 204 ? undefined : JSON.stringify(json)); };
    if (path === "/whoami") return send(200, { person: "a@b.co", workspace: { slug: "msp", name: "MSP" }, token: "mini", scopes: ["vault"], expires_at: "2027-03-01T00:00:00Z" });
    if (path === "/workspaces") return send(200, { own: "msp", workspaces: [{ slug: "contoso", name: "Contoso Ltd" }, { slug: "msp", name: "MSP" }, { slug: "contoso-2", name: "Twin" }, { slug: "twin", name: "Other" }, { slug: "t3", name: "Twin" }] });
    if (path === "/token") return send(204);
    if (path === "/vault/items" && req.method === "GET") return send(200, { workspace: "msp", items: Object.values(items).map(({ secret, ...i }) => i) });
    if (path === "/vault/items") {
      const key = body.name.toLowerCase();
      if (items[key] && !body.replace) return send(409, { error: "is already in the vault.", error_code: "vault_item_exists" });
      items[key] = { ...items[key], ...body };
      return send(201, { name: items[key].name });
    }
    const item = items[body.item.toLowerCase()];
    return item ? send(200, item) : send(404, { error: "none", error_code: "vault_item_not_found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

beforeEach(() => {
  calls = [];
  items = { github: { kind: "token", name: "GitHub", secret: "ghp_1" }, "office wi-fi": { kind: "login", name: "Office Wi-Fi", secret: "w" }, evil: { kind: "token", name: EVIL, secret: "e" } };
  home = tmp("scute-home-");
  dir = tmp("scute-dir-");
  bin = tmp("scute-bin-");
  // A clipboard that is a file, so a test never touches the real one.
  for (const [cmd, script] of [["pbcopy", 'cat > "$CLIP"'], ["pbpaste", 'cat "$CLIP"'], ["wl-copy", 'cat > "$CLIP"'], ["wl-paste", 'cat "$CLIP"'], ["scute", `exec "${process.execPath}" "${BIN}" "$@"`]]) {
    writeFileSync(join(bin, cmd), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, cmd), 0o755);
  }
});
const envFor = (more) => ({ PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: home, CLIP: join(home, "clip"), SCUTE_CONFIG_DIR: join(home, "config"), SCUTE_BASE_URL: api, SCUTE_CLEAR_MS: "700", ...more });
function run(cmd, args, { input = "", cwd = dir, env = {} } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env: envFor(env) });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => done({ code, out, err }));
    child.stdin.end(input);
  });
}
const scute = (args, opts) => run(process.execPath, [BIN, ...args], opts);
const login = () => scute(["login", "--token"], { input: "scli_test" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("use: the client goes on every call, until -w, --clear or another sign-in", async () => {
  await login();
  assert.match((await scute(["use"])).out, /\*\s+msp/);
  assert.equal((await scute(["use", "contoso", "ltd"])).out, "Working in Contoso Ltd (contoso).\n");
  assert.match((await scute(["use"])).out, /\*\s+contoso /);
  await scute(["vault", "ls"]);
  assert.equal(calls.at(-1).workspace, "contoso");
  await scute(["vault", "ls", "-w", "twin"]);
  assert.equal(calls.at(-1).workspace, "twin");
  assert.match((await scute(["whoami"])).out, /Working in contoso/);
  await scute(["init", "T=GitHub"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "scute.json"), "utf-8")).workspace, "contoso");

  // CI's token never picks it up, and can't set it.
  await scute(["vault", "ls"], { env: { SCUTE_TOKEN: "scli_ci" } });
  assert.equal(calls.at(-1).workspace, null);
  assert.equal((await scute(["use", "twin"], { env: { SCUTE_TOKEN: "scli_ci" } })).code, 2);

  assert.match((await scute(["use", "nobody"])).err, /No client/);
  // A slug wins over a name; a name two clients share is refused.
  assert.match((await scute(["use", "twin"])).out, /Other \(twin\)/);
  rmSync(join(dir, "scute.json"));
  await scute(["use", "--clear"]);
  await scute(["vault", "ls"]);
  assert.equal(calls.at(-1).workspace, null);
  await scute(["use", "contoso"]);
  await login();
  assert.doesNotMatch((await scute(["whoami"])).out, /Working in/);
});

test("--copy puts it on the clipboard, prints nothing, and takes it off again", async () => {
  await login();
  const clip = () => readFileSync(join(home, "clip"), "utf-8");
  const r = await scute(["vault", "get", "GitHub", "--copy"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(clip(), "ghp_1");
  assert.equal(r.out, "");
  assert.ok(!r.err.includes("ghp_1"));
  assert.ok(!spawnSync("ps", ["-axo", "command"], { encoding: "utf-8" }).stdout.includes("ghp_1"));
  await sleep(1500);
  assert.equal(clip(), "");
  // Something copied since stays.
  await scute(["vault", "get", "GitHub", "--copy"]);
  writeFileSync(join(home, "clip"), "mine");
  await sleep(1500);
  assert.equal(clip(), "mine");
});

test("generate saves a password without showing it, and doesn't replace one unasked", async () => {
  await login();
  const r = await scute(["vault", "generate", "npm", "--username", "me", "--copy"]);
  assert.equal(r.code, 0, r.err);
  const made = items.npm.secret;
  assert.equal(made.length, 24);
  assert.equal(readFileSync(join(home, "clip"), "utf-8"), made);
  assert.ok(!(r.out + r.err).includes(made));
  assert.deepEqual([items.npm.kind, items.npm.username], ["login", "me"]);
  assert.equal((await scute(["vault", "generate", "npm"])).code, 1);
  assert.equal(items.npm.secret, made);
  await scute(["vault", "generate", "npm", "--replace", "--length", "40", "--no-symbols"]);
  assert.match(items.npm.secret, /^[A-Za-z2-9]{40}$/);
  assert.equal((await scute(["vault", "generate", "x", "--length", "6"])).code, 2);
  for (let i = 0; i < 200; i++) assert.match(password(12), /(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9])/);
});

test("completion offers commands, clients and items", async () => {
  const offers = async (...words) => (await scute(["__complete", "--", ...words])).out.trim().split("\n");
  assert.deepEqual(await offers("vault", "get", ""), [""]);
  await login();
  assert.deepEqual(await offers("va"), ["vault"]);
  assert.deepEqual(await offers("vault", "ge"), ["get", "generate"]);
  assert.deepEqual(await offers("vault", "get", "off"), ["Office Wi-Fi"]);
  assert.deepEqual(await offers("use", "cont"), ["contoso", "contoso-2"]);
  assert.deepEqual(await offers("vault", "ls", "-w", "ms"), ["msp"]);
  assert.deepEqual(await offers("-w", "contoso", "vault", "get", "git"), ["GitHub"]);
  assert.equal(calls.at(-1).workspace, "contoso");
  assert.deepEqual(await offers("vault", "get", "--c"), ["--copy"]);
  assert.deepEqual(await offers("vault", "add", "x", "--kind", "ss"), ["ssh_key"]);
  assert.deepEqual(await offers("vault", "run", "GitHub", "--", "g"), [""]);
  // Remembered for a minute, and names only.
  const before = calls.length;
  await offers("vault", "get", "g");
  assert.equal(calls.length, before);
  assert.ok(!readFileSync(join(home, "config", "names.json"), "utf-8").includes("ghp_1"));
});

test("a name can't run anything in bash, and one with a space comes back quoted", async () => {
  await login();
  const reply = async (word) => (await run("bash", ["-c", `eval "$(scute completion bash)"; COMP_WORDS=(scute vault get '${word}'); COMP_CWORD=3; _scute; printf '%s\\n' "\${COMPREPLY[@]}"; eval "set -- \${COMPREPLY[0]}"; printf 'as:%s\\n' "$1"`])).out;
  assert.match(await reply("off"), /^Office\\ Wi-Fi\nas:Office Wi-Fi\n$/);
  assert.ok((await reply("x")).endsWith(`as:${EVIL}\n`));
  assert.equal(existsSync(join(dir, "pwned")), false);
});

test("the zsh script loads and offers names as they are", { skip: spawnSync("zsh", ["--version"]).status !== 0 }, async () => {
  await login();
  const r = await run("zsh", ["-f", "-c", `compdef() { :; }; eval "$(scute completion zsh)"; compadd() { shift 2; print -rl -- "$@"; }; words=(scute vault get x); CURRENT=4; _scute; words=(scute vault get off); _scute`]);
  assert.equal(r.out, `${EVIL}\nOffice Wi-Fi\n`, r.err);
  assert.equal(existsSync(join(dir, "pwned")), false);
});

function repo() {
  const at = tmp("scute-repo-");
  spawnSync("git", ["init", "-q"], { cwd: at });
  spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/store.git"], { cwd: at });
  for (const d of ["apps/web", "apps/api"]) mkdirSync(join(at, d), { recursive: true });
  return at;
}

test("env push --all and pull --all move every file to its own folder", async () => {
  await login();
  const one = repo();
  const two = repo();
  const put = (path, text) => { mkdirSync(join(one, path, ".."), { recursive: true }); writeFileSync(join(one, path), text); };
  put(".env", "A=1\n");
  put("apps/web/.env.local", "B=2\n");
  put("apps/api/.env", "C=3\n");
  put("apps/api/.env.example", "C=\n");
  put("node_modules/x/.env", "NO=1\n");
  put("other/.git/config", "");
  put("other/.env", "NO=1\n");
  put("apps/api/.env.test", "T=1\n");
  spawnSync("git", ["add", "-f", "apps/api/.env.test"], { cwd: one });

  // From a folder inside it, the whole repository still goes.
  const up = await scute(["env", "push", "--all"], { cwd: join(one, "apps") });
  assert.equal(up.code, 0, up.err);
  assert.match(up.err, /Left out apps\/api\/\.env\.test: it's committed/);
  assert.deepEqual(Object.values(items).filter((i) => i.kind === "env").map((i) => i.name).sort(), ["store/.env", "store/apps/api/.env", "store/apps/web/.env.local"]);

  // Names a teammate could type to reach outside the repository.
  const outside = join(two, "..", "escaped");
  for (const name of ["store/../escaped/.env", "store/.git/.env", "store/.bashrc", "store/gone/.env", "store/link/.env"]) items[name] = { kind: "env", name, secret: "X=1\n" };
  symlinkSync(home, join(two, "link"));
  const down = await scute(["env", "pull", "--all"], { cwd: two });
  assert.equal(down.code, 0, down.err);
  assert.equal(readFileSync(join(two, "apps/web/.env.local"), "utf-8"), "B=2\n");
  assert.equal(readFileSync(join(two, ".env"), "utf-8"), "A=1\n");
  assert.equal(down.err.match(/no such folder/g).length, 5);
  for (const p of [join(home, ".env"), join(two, ".git/.env"), join(two, ".bashrc"), outside]) assert.equal(existsSync(p), false, p);

  // One question for all of it, and a no changes nothing.
  put(".env", "A=9\n");
  put("apps/api/.env", "C=9\n");
  const ask = await scute(["env", "push", "--all"], { cwd: one });
  assert.equal(ask.code, 2);
  assert.match(ask.err, /Replace these 2\?/);
  assert.equal(items["store/.env"].secret, "A=1\n");
  assert.equal((await scute(["env", "push", "--all", "-y"], { cwd: one })).code, 0);
  assert.equal(items["store/apps/api/.env"].secret, "C=9\n");
});

test("placeFor", () => {
  const root = tmp("scute-root-");
  mkdirSync(join(root, "a"));
  assert.equal(placeFor(root, "a/.env"), join(root, "a/.env"));
  for (const bad of ["../.env", "a/../../.env", "/etc/.env", "a//.env", "a\\..\\.env", "a/.envrc", "a/env", ".git/.env", ""]) assert.equal(placeFor(root, bad), null, bad);
});
