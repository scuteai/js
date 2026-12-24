// The real command against a small API stand-in.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, parseBinding } from "../src/args.mjs";
import { apiUrl } from "../src/config.mjs";
import { diffDotenv, parseDotenv } from "../src/dotenv.mjs";
import { clean } from "../src/io.mjs";
import { parseTarget } from "../src/ssh.mjs";

const BIN = fileURLToPath(new URL("../src/index.mjs", import.meta.url));
const TOKEN = "scli_test";
const ENV_FILE = 'DB=postgres://x\nexport KEY="two\\nlines" # note\nNODE_OPTIONS=--require=./evil.js\n';
let server, api, dir, home, calls, items, state;

before(async () => {
  server = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : undefined;
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace("/v1/cli", "");
    calls.push({ method: req.method, path, workspace: url.searchParams.get("workspace"), query: Object.fromEntries(url.searchParams), body });
    const send = (status, json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(status === 204 ? undefined : JSON.stringify(json)); };
    if (path === "/sign-in") return send(201, { device_code: "scld_1", user_code: "BCDF-GHJK", url: "http://dash/vault/cli?connect=1", interval: 1, expires_in: 600 });
    if (path === "/sign-in/poll") return state.polls++ < 1 ? send(202, { status: "pending" }) : state.denied ? send(410, { error: "The sign-in was refused in the dashboard.", error_code: "sign_in_denied" }) : send(201, { token: TOKEN });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "x", error_code: "cli_token_invalid" });
    if (path === "/whoami") return send(200, { person: "a@b.co", workspace: { slug: "acme", name: "Acme" }, token: "mini", scopes: ["vault"], expires_at: "2027-03-01T00:00:00Z" });
    if (path === "/token") return send(204);
    if (path === "/vault/items" && req.method === "GET") return send(200, { workspace: "acme", items: Object.values(items).map(({ secret, ...i }) => i) });
    if (path === "/vault/items") {
      const key = body.name.toLowerCase();
      if (items[key] && !body.replace) return send(409, { error: `"${body.name}" is already in the vault.`, error_code: "vault_item_exists" });
      items[key] = { ...items[key], ...body };
      return send(201, { name: body.name });
    }
    if (path === "/vault/items/read") {
      const item = items[body.item.toLowerCase()];
      return item ? send(200, item) : send(404, { error: "No item is switched on for the CLI", error_code: "vault_item_not_found" });
    }
    if (path === "/logs") return send(200, { events: state.logs.shift() ?? [] });
    if (path === "/approvals") return send(200, { approvals: [
      { id: "abcd1234-1", requester_email: "tech@b.co", label: "delete users", action: "entra.destroy_user", reason: "left\u001b[2Jhidden", can_decide: true, target: { upn: "pat@c.co" } },
      { id: "ffff0000-1", requester_email: "me@b.co", label: "x", reason: "y", can_decide: false, target: {} }] });
    if (path.startsWith("/approvals/")) return send(200, { status: "approved", approvals: 1, required_approvals: 1 });
    if (path === "/helpdesk") return helpdesk(body, send);
    return send(404, {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// Wants an approval, then a verification, then does it.
function helpdesk({ tool, arguments: a }, send) {
  if (tool === "helpdesk_verify_user") return send(200, { challenge_id: "ch1", status: "pending", number: "42" });
  if (tool === "helpdesk_check_verification") return send(200, { status: state.polls++ < 1 ? "pending" : "completed", completed: state.polls > 1 });
  if (tool === "helpdesk_request_approval") return send(200, { approval_id: "ap1", status: "pending" });
  if (tool === "helpdesk_approval_status") return send(200, { status: "approved" });
  if (state.refuse) return send(422, { error: "You can't do that.", error_code: "operator_not_permitted" });
  if (state.approve && a.approval_id !== "ap1") return send(422, { error: "Needs approval", error_code: "approval_required" });
  if (a.challenge_id !== "ch1") return send(422, { error: "Verify first", error_code: "verification_required" });
  return send(200, a.mode === "reset" ? { temporary_password: "Tmp-1" } : {});
}

beforeEach(() => {
  calls = [];
  state = { polls: 0, logs: [] };
  items = {
    github: { id: "1", kind: "token", name: "GitHub", env_name: "GITHUB_TOKEN", secret: "ghp_1" },
    deploy: { id: "2", kind: "login", name: "Deploy", username: "root", secret: "p w\n" },
    "shop/.env": { id: "3", kind: "env", name: "shop/.env", secret: ENV_FILE },
  };
  home = mkdtempSync(join(tmpdir(), "scute-cli-"));
  dir = realpathSync(mkdtempSync(join(tmpdir(), "scute-project-")));
});

function scute(args, { input = "", env = {}, cwd = dir } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, HOME: home, SCUTE_CONFIG_DIR: home, SCUTE_BASE_URL: api, SCUTE_POLL_MS: "10", SCUTE_NO_BROWSER: "1", ...env } });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}
const signedIn = { SCUTE_TOKEN: TOKEN };
const as = (args, opts = {}) => scute(args, { ...opts, env: { ...signedIn, ...opts.env } });
const PRINT_ENV = ["--", process.execPath, "-e", "console.log(JSON.stringify([process.env.GITHUB_TOKEN, process.env.DB, process.env.KEY, process.env.NODE_OPTIONS, process.env.SCUTE_TOKEN].map((v) => v ?? null)))"];

test("login shows a code, waits for the browser, and saves the token readable by you only", async () => {
  const r = await scute(["login", "--allow", "logs", "--name", "mini"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /Your code: BCDF-GHJK/);
  assert.match(r.out, /a@b\.co in Acme, until 2027-03-01/);
  assert.ok(!(r.out + r.err).includes(TOKEN));
  assert.deepEqual(calls[0].body, { device_name: "mini", scopes: ["vault", "logs"] });
  const file = join(home, "credentials.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf-8")), { token: TOKEN, api });
  // The saved address wins over a changed environment: the token goes nowhere new.
  assert.match((await scute(["whoami"], { env: { SCUTE_BASE_URL: "https://elsewhere.example" } })).out, /mini/);
  assert.equal((await scute(["logout"])).code, 0);
  assert.equal(calls.at(-1).method, "DELETE");
  assert.match((await scute(["whoami"])).err, /Not signed in/);
});

test("login says so when refused, and takes a pasted token", async () => {
  state.denied = true;
  const r = await scute(["login"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /refused in the dashboard/);
  assert.equal(existsSync(join(home, "credentials.json")), false);
  assert.equal((await scute(["login", "--allow", "root"])).code, 2);
  assert.equal((await scute(["login", "--token"], { input: "scapp_x" })).code, 2);
  assert.equal((await scute(["login", "--token"], { input: `${TOKEN}\n` })).code, 0);
});

test("vault run puts secrets in the command's environment, and not the CLI's own token", async () => {
  const r = await as(["vault", "run", "GitHub", "DB=Deploy", ...PRINT_ENV]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), ["ghp_1", "p w\n", null, null, null]);
  assert.deepEqual(calls.map((c) => c.body), [{ item: "GitHub", command: "node" }, { item: "Deploy", command: "node" }]);
});

test("a saved .env file gives each of its variables, but none that changes how programs run", async () => {
  const r = await as(["vault", "run", "shop/.env", "DB=GitHub", ...PRINT_ENV]);
  assert.deepEqual(JSON.parse(r.out), [null, "ghp_1", "two\nlines", null, null]);
  assert.match(r.err, /Left out NODE_OPTIONS/);
});

test("vault run passes flags and the exit code through, and stops before the command on a problem", async () => {
  const r = await as(["vault", "run", "github", "--", process.execPath, "-e", "process.exit(process.argv.includes('--json') ? 7 : 1)", "--", "--json"]);
  assert.equal(r.code, 7);
  for (const words of [["Deploy"], ["nothing"], ["GitHub", "GITHUB_TOKEN=Deploy"], ["1X=GitHub"], []]) {
    const bad = await as(["vault", "run", ...words, ...PRINT_ENV]);
    assert.notEqual(bad.code, 0, words.join(" "));
    assert.equal(bad.out, "");
    assert.ok(!bad.err.includes("ghp_1"));
  }
  assert.match((await as(["vault", "run", "GitHub", "--", "no-such-command-x"])).err, /Command not found/);
});

test("vault get prints exactly the secret; ls never does", async () => {
  assert.equal((await as(["vault", "get", "deploy"])).out, "p w\n");
  assert.equal((await as(["vault", "get", "github"])).out, "ghp_1");
  assert.equal((await as(["vault", "get", "deploy", "--field", "username"])).out, "root");
  const ls = await as(["vault", "ls", "-w", "north shore"]);
  assert.match(ls.out, /GitHub\s+token\s+GITHUB_TOKEN/);
  assert.ok(!ls.out.includes("ghp_1"));
  assert.equal(calls.at(-1).workspace, "north shore");
});

test("vault add works out the kind, and set replaces", async () => {
  await as(["vault", "add", "npm", "--env", "NPM_TOKEN", "--expires", "2027-01-31"], { input: "npm_1\n" });
  assert.deepEqual(calls.at(-1).body, { name: "npm", secret: "npm_1", kind: "token", env_name: "NPM_TOKEN", expires_at: "2027-01-31T23:59:59Z", replace: false });
  const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n";
  writeFileSync(join(dir, "id"), key);
  await as(["vault", "add", "web", "--file", "id", "--username", "deploy"]);
  assert.equal(calls.at(-1).body.kind, "ssh_key");
  assert.equal(calls.at(-1).body.secret, key);
  assert.equal((await as(["vault", "add", "npm"], { input: "x" })).code, 1);
  await as(["vault", "set", "npm"], { input: "npm_2" });
  assert.equal(items.npm.secret, "npm_2");
  assert.equal((await as(["vault", "add", "empty"], { input: "\n" })).code, 2);
});

test("a .env file goes up on one computer and comes down on another", async () => {
  const repo = (parent) => {
    const at = join(parent, "checkout");
    mkdirSync(at);
    spawnSync("git", ["init", "-q"], { cwd: at });
    spawnSync("git", ["remote", "add", "origin", "git@github.com:acme/store.git"], { cwd: at });
    return at;
  };
  const one = repo(dir);
  const two = repo(realpathSync(mkdtempSync(join(tmpdir(), "scute-other-"))));
  writeFileSync(join(one, ".env"), "A=1\nB=2\n");
  const up = await as(["env", "push"], { cwd: one });
  assert.match(up.out, /Saved 2 variables as "store\/\.env"/, up.err);

  const down = await as(["env", "pull"], { cwd: two });
  assert.equal(down.code, 0, down.err);
  assert.equal(readFileSync(join(two, ".env"), "utf-8"), "A=1\nB=2\n");
  assert.equal(statSync(join(two, ".env")).mode & 0o777, 0o600);
  assert.match(down.err, /isn't in \.gitignore/);

  // A change isn't written over without a yes, and says names, never values.
  writeFileSync(join(two, ".env"), "A=changed-value\nC=3\n");
  const ask = await as(["env", "push"], { cwd: two });
  assert.equal(ask.code, 2);
  assert.match(ask.err, /\+ C\n\s+~ A\n\s+- B/);
  assert.ok(!ask.err.includes("changed-value"));
  assert.equal(items["store/.env"].secret, "A=1\nB=2\n");
  assert.equal((await as(["env", "push", "--yes"], { cwd: two })).code, 0);
  assert.equal((await as(["env", "pull"], { cwd: one })).code, 2);
  assert.equal(readFileSync(join(one, ".env"), "utf-8"), "A=1\nB=2\n");
  assert.equal((await as(["env", "pull", "-y"], { cwd: one })).code, 0);
  assert.equal(readFileSync(join(one, ".env"), "utf-8"), "A=changed-value\nC=3\n");
});

test("pull doesn't write through a link", async () => {
  writeFileSync(join(dir, "real"), "X=1\n");
  symlinkSync(join(dir, "real"), join(dir, ".env"));
  assert.equal((await as(["env", "pull", "--name", "shop/.env", "-y"])).code, 2);
  assert.equal(readFileSync(join(dir, "real"), "utf-8"), "X=1\n");
});

test("a project's file asks once, and again when it asks for something else", async () => {
  await as(["init", "GITHUB_TOKEN=GitHub", "--env", "shop/.env", "-w", "acme-client"]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "scute.json"), "utf-8")), { workspace: "acme-client", env: "shop/.env", secrets: { GITHUB_TOKEN: "GitHub" } });
  const first = await as(["run", ...PRINT_ENV]);
  assert.equal(first.code, 2);
  assert.match(first.err, /GITHUB_TOKEN from GitHub/);
  assert.equal(calls.length, 0);

  const sub = join(dir, "src");
  mkdirSync(sub);
  const yes = await as(["run", "--yes", ...PRINT_ENV], { cwd: sub });
  assert.deepEqual(JSON.parse(yes.out), ["ghp_1", "postgres://x", "two\nlines", null, null]);
  assert.equal(calls[0].workspace, "acme-client");
  assert.equal((await as(["run", ...PRINT_ENV])).code, 0);
  await as(["init", "OTHER=Deploy"]);
  assert.equal((await as(["run", ...PRINT_ENV])).code, 2);
  writeFileSync(join(dir, "scute.json"), JSON.stringify({ secrets: { LD_PRELOAD: "GitHub" } }));
  assert.match((await as(["run", "--yes", ...PRINT_ENV])).err, /can't be a variable/);
});

test("helpdesk walks through the approval and the verification, then acts once", async () => {
  state.approve = true;
  const r = await as(["helpdesk", "reset-password", "pat@c.co", "--temporary", "--reason", "Ticket 1", "-y"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /shown once: Tmp-1/);
  assert.match(r.err, /number 42/);
  const last = calls.at(-1).body;
  assert.deepEqual(last, { tool: "entra_reset_password", arguments: { user: "pat@c.co", mode: "reset", challenge_id: "ch1", approval_id: "ap1" } });
});

test("helpdesk stops at a refusal, and does nothing without a yes", async () => {
  state.refuse = true;
  const r = await as(["helpdesk", "unlock", "pat@c.co", "-y"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /You can't do that/);
  assert.equal(calls.length, 1);
  assert.equal((await as(["helpdesk", "lock", "pat@c.co"])).code, 2);
  assert.equal(calls.length, 1);
});

test("approvals show what waits for you, with nothing hidden, and decide one", async () => {
  const ls = await as(["approvals"]);
  assert.match(ls.out, /abcd1234\s+tech@b\.co\s+delete users\s+left\[2Jhidden/);
  assert.ok(!ls.out.includes("\u001b") && !ls.out.includes("ffff0000"));
  assert.equal((await as(["approvals", "approve", "abcd"])).code, 2);
  assert.ok(!calls.some((c) => c.method === "POST"));
  const r = await as(["approvals", "approve", "abcd", "-y", "--for-an-hour"]);
  assert.match(r.err, /upn: pat@c\.co/);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).body], ["/approvals/abcd1234-1/approve", { window_minutes: 60 }]);
});

test("logs print oldest first, and following shows each new one once", async () => {
  const e = (id) => ({ id, slug: `event.${id}`, created_at: "2026-12-23T10:00:00Z", metadata: {} });
  state.logs = [[e("b"), e("a")], [e("c"), e("b")], [e("c")]];
  const child = spawn(process.execPath, [BIN, "logs", "-f"], { env: { PATH: process.env.PATH, SCUTE_CONFIG_DIR: home, SCUTE_BASE_URL: api, SCUTE_POLL_MS: "10", ...signedIn } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  for (let i = 0; i < 200 && state.logs.length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  child.kill();
  assert.deepEqual(out.match(/event\.\w/g), ["event.a", "event.b", "event.c"]);
});

test("every command has help and an unknown one says so", async () => {
  for (const c of ["login", "vault", "env", "init", "ssh", "helpdesk", "approvals", "logs"]) assert.match((await scute([c, "--help"])).out, new RegExp(`scute ${c}`));
  assert.equal((await scute(["nope"])).code, 2);
  assert.match((await scute(["vault", "ls"])).err, /scute login/);
});

test("parsing", () => {
  assert.deepEqual(parseArgs(["vault", "run", "A", "--workspace=x", "--", "c", "--json"]), { words: ["vault", "run", "A"], flags: { workspace: "x" }, command: ["c", "--json"] });
  assert.throws(() => parseArgs(["--nope"]));
  assert.throws(() => parseArgs(["-w"]));
  assert.deepEqual(parseBinding("A=b=c"), { env: "A", item: "b=c" });
  assert.throws(() => apiUrl("http://api.scute.io"));
  assert.deepEqual(parseTarget("ssh://deploy@web1:2222/"), { user: "deploy", host: "web1", port: "2222" });
  assert.deepEqual(parseTarget("10.0.0.4"), { user: undefined, host: "10.0.0.4", port: undefined });
  assert.deepEqual(parseTarget("[fe80::1]:22"), { user: undefined, host: "fe80::1", port: "22" });
  for (const bad of ["-oProxyCommand=x", "a b", "-l@host", "$(x)", ""]) assert.throws(() => parseTarget(bad), bad);
  assert.equal(clean("a\u001b]0;x\u0007b‮c"), "a]0;xbc");
});

test("dotenv", () => {
  assert.deepEqual(parseDotenv("# c\nA = 1 # one\nB='x # y'\r\nC=\"m\nn\"\nexport D=\nE=a=b"), { A: "1", B: "x # y", C: "m\nn", D: "", E: "a=b" });
  assert.deepEqual(diffDotenv("A=1\nB=2", "B=3\nC=4"), { added: ["C"], changed: ["B"], removed: ["A"] });
});
