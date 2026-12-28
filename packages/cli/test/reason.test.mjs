// A reason rule of the workspace covers a call: the API answers 422
// reason_required naming the rule, and the command sends --reason (or asks
// in the terminal) and goes on, once.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ApiError, client } from "../src/api.mjs";

const BIN = fileURLToPath(new URL("../src/index.mjs", import.meta.url));
const TOKEN = "scli_test";
const RULE = { rule_id: "r1", rule: "Say why", action_key: "vault.use", target: {} };
let server, api, home, dir, calls, state;

// The API's two refusal shapes: a vault call's ({ error: code, detail }) and
// the helpdesk's ({ error: sentence, error_code }).
const vaultRefusal = { ok: false, error: "reason_required", detail: "Use a vault item from the CLI needs a reason here. Type a reason (reason), then retry.", reason_rule: RULE };
const helpdeskRefusal = { error: "Lock accounts needs a reason here. The reason must be at least 4 characters, then retry.", error_code: "reason_required",
  reason_rule: { ...RULE, action_key: "entra.lock" } };
const enough = (reason) => typeof reason === "string" && reason.trim().length >= 4;

before(async () => {
  server = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : undefined;
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace("/v1/cli", "");
    const query = Object.fromEntries(url.searchParams);
    calls.push({ method: req.method, path, query, body });
    const send = (status, json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "x", error_code: "cli_token_invalid" });
    if (path === "/vault/items" && req.method === "GET") {
      return state.rule && !enough(query.reason) ? send(422, vaultRefusal) : send(200, { workspace: "acme", items: [{ id: "1", kind: "token", name: "GitHub", env_name: "GITHUB_TOKEN" }] });
    }
    if (path === "/vault/items") return state.rule && !enough(body.reason) ? send(422, vaultRefusal) : send(201, { name: body.name });
    if (path === "/vault/items/read") {
      if (state.rule && !enough(body.reason)) return send(422, vaultRefusal);
      return send(200, body.item === "npm" ? { id: "2", kind: "token", name: "npm", env_name: "NPM_TOKEN", secret: "npm_1" } : { id: "1", kind: "token", name: "GitHub", env_name: "GITHUB_TOKEN", secret: "ghp_1" });
    }
    if (path === "/helpdesk") {
      const a = body.arguments ?? {};
      if (body.tool === "helpdesk_verify_user") return send(200, { challenge_id: "ch1", status: "pending" });
      if (body.tool === "helpdesk_check_verification") return send(200, { status: "completed", completed: true });
      if (state.rule && !enough(a.reason)) return send(422, helpdeskRefusal);
      if (a.challenge_id !== "ch1") return send(422, { error: "Verify first", error_code: "verification_required" });
      return send(200, {});
    }
    return send(404, {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

beforeEach(() => {
  calls = [];
  state = { rule: true };
  home = mkdtempSync(join(tmpdir(), "scute-cli-"));
  dir = realpathSync(mkdtempSync(join(tmpdir(), "scute-project-")));
});

const env = () => ({ PATH: process.env.PATH, HOME: home, SCUTE_CONFIG_DIR: home, SCUTE_BASE_URL: api, SCUTE_POLL_MS: "10", SCUTE_NO_BROWSER: "1", SCUTE_TOKEN: TOKEN });
function scute(args, { input = "" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: dir, env: env() });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}
const reads = () => calls.filter((c) => c.path === "/vault/items/read").map((c) => c.body);

test("without a terminal and without --reason it names the rule, says how, and does nothing", async () => {
  const r = await scute(["vault", "get", "GitHub"]);
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /The rule "Say why" asks for a reason before this runs\. Give one: --reason "<why>" \(4 characters or more\)/);
  assert.deepEqual(reads(), [{ item: "GitHub", command: "scute vault get" }]);
});

test("--reason is sent once the API asks, and the command goes on", async () => {
  const r = await scute(["vault", "get", "GitHub", "--reason", "Deploying the hotfix, ticket 4821"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "ghp_1");
  assert.deepEqual(reads(), [{ item: "GitHub", command: "scute vault get" }, { item: "GitHub", command: "scute vault get", reason: "Deploying the hotfix, ticket 4821" }]);
});

test("a reason the rule refuses is tried once, and the API's own words are shown", async () => {
  vaultRefusal.detail = "Use a vault item from the CLI needs a reason here. The reason must be at least 4 characters, then retry.";
  const r = await scute(["vault", "get", "GitHub", "--reason", "abc"]);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, /The reason must be at least 4 characters/);
  assert.equal(reads().length, 2);
});

test("where no rule asks, --reason is not sent", async () => {
  state.rule = false;
  const r = await scute(["vault", "get", "GitHub", "--reason", "Deploying the hotfix"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(reads(), [{ item: "GitHub", command: "scute vault get" }]);
});

test("a run that reads several items gives the reason for each, after being asked once", async () => {
  const r = await scute(["vault", "run", "GitHub", "npm", "--reason", "Release 4.2", "--", process.execPath, "-e", "console.log(process.env.GITHUB_TOKEN + process.env.NPM_TOKEN)"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), "ghp_1npm_1");
  assert.deepEqual(reads().map((b) => [b.item, b.reason]), [["GitHub", undefined], ["GitHub", "Release 4.2"], ["npm", "Release 4.2"]]);
});

test("ls sends it in the query, and add in the body next to the secret", async () => {
  const ls = await scute(["vault", "ls", "--reason", "Checking what the CI uses"]);
  assert.equal(ls.code, 0, ls.err);
  assert.match(ls.out, /GitHub/);
  assert.equal(calls.at(-1).query.reason, "Checking what the CI uses");

  const add = await scute(["vault", "add", "Deploy", "--reason", "New deploy key"], { input: "s3cret\n" });
  assert.equal(add.code, 0, add.err);
  assert.deepEqual([calls.at(-1).body.secret, calls.at(-1).body.reason], ["s3cret", "New deploy key"]);
  assert.equal((await scute(["vault", "add", "Deploy"], { input: "s3cret\n" })).code, 2);
});

test("a helpdesk action carries the reason in its arguments, through the verification too", async () => {
  const r = await scute(["helpdesk", "lock", "pat@c.co", "--reason", "Stolen laptop, ticket 4821", "-y"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /pat@c\.co is locked/);
  const sent = calls.map((c) => [c.body.tool, c.body.arguments.reason]);
  assert.deepEqual(sent, [["entra_lock", undefined], ["entra_lock", "Stolen laptop, ticket 4821"], ["helpdesk_verify_user", undefined],
    ["helpdesk_check_verification", undefined], ["entra_lock", "Stolen laptop, ticket 4821"]]);
  assert.equal(calls.at(-1).body.arguments.challenge_id, "ch1");

  calls = [];
  const none = await scute(["helpdesk", "lock", "pat@c.co", "-y"]);
  assert.equal(none.code, 2);
  assert.match(none.err, /The rule "Say why" asks for a reason.*--reason/);
  assert.equal(calls.length, 1);
});

test("the client asks once, with the rule, and keeps the answer for its later calls", async () => {
  const asked = [];
  const c = client({ token: TOKEN, api }, undefined, { ask: async (rule, flag) => { asked.push([rule.rule, flag]); return "Typed in the terminal"; } });
  assert.equal((await c.read("GitHub", "test")).secret, "ghp_1");
  assert.equal((await c.read("npm", "test")).secret, "npm_1");
  assert.deepEqual(asked, [["Say why", undefined]]);
  assert.deepEqual(reads().map((b) => b.reason), [undefined, "Typed in the terminal", "Typed in the terminal"]);

  // Refused again with the reason it was given: the answer, not another question.
  const short = client({ token: TOKEN, api }, undefined, { ask: async () => "abc" });
  await assert.rejects(short.read("GitHub", "test"), (e) => e instanceof ApiError && e.code === "reason_required");
});

// A real terminal (a pty from expect(1), ask-reason.exp): it asks, takes the
// typed reason, and goes on. Skipped where expect isn't installed.
const EXP = fileURLToPath(new URL("./ask-reason.exp", import.meta.url));
test("in a terminal it asks for the reason and goes on", { skip: spawnSync("expect", ["-v"]).status !== 0 }, async () => {
  const child = spawn("expect", [EXP, process.execPath, BIN, "vault", "get", "GitHub"], { cwd: dir, env: env() });
  let seen = "";
  child.stdout.on("data", (d) => (seen += d));
  child.stderr.on("data", (d) => (seen += d));
  child.stdin.end();
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0, seen);
  assert.match(seen, /The rule "Say why" asks for a reason before this runs\. Nobody has to approve it/);
  assert.match(seen, /ghp_1/);
  assert.deepEqual(reads().map((b) => b.reason), [undefined, "Rotating the key, ticket 4821"]);
});
