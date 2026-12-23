// The real command against a small API stand-in.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, parseBinding } from "../src/args.mjs";
import { apiUrl } from "../src/config.mjs";

const BIN = fileURLToPath(new URL("../src/index.mjs", import.meta.url));
const TOKEN = "scvt_test";
const ITEMS = {
  github: { id: "1", kind: "token", name: "GitHub", env_name: "GITHUB_TOKEN", secret: "ghp_1" },
  deploy: { id: "2", kind: "login", name: "Deploy", username: "root", secret: "p w\n" },
};
let server, api, dir, calls;

before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    calls.push({ url: req.url, auth: req.headers.authorization, body: body && JSON.parse(body) });
    const send = (status, json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "That access token isn't valid", error_code: "vault_token_invalid" });
    if (req.url.endsWith("/whoami")) return send(200, { person: "a@b.co", workspace: { slug: "acme", name: "Acme" }, token: "Laptop", expires_at: "2027-03-01T00:00:00Z" });
    if (req.method === "GET") return send(200, { workspace: "acme", items: Object.values(ITEMS).map(({ secret, ...i }) => i) });
    const item = ITEMS[JSON.parse(body).item.toLowerCase()];
    if (item === undefined) return send(404, { error: "No item is switched on for the CLI", error_code: "vault_item_not_found" });
    return send(200, item);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => { calls = []; dir = mkdtempSync(join(tmpdir(), "scute-cli-")); });

function scute(args, { input = "", env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH, SCUTE_CONFIG_DIR: dir, SCUTE_BASE_URL: api, ...env } });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}
const signedIn = { SCUTE_VAULT_TOKEN: TOKEN };
const PRINT_ENV = ["--", process.execPath, "-e", "console.log(JSON.stringify([process.env.GITHUB_TOKEN, process.env.DB, process.env.SCUTE_VAULT_TOKEN ?? null]))"];

test("login checks the token, saves it readable by you only, and later calls use it", async () => {
  const r = await scute(["login"], { input: `${TOKEN}\n` });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /a@b\.co in Acme, until 2027-03-01/);
  assert.ok(!(r.out + r.err).includes(TOKEN));
  const file = join(dir, "credentials.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf-8")), { token: TOKEN, api });
  // The saved address wins over a changed environment: the token goes nowhere new.
  const who = await scute(["whoami"], { env: { SCUTE_BASE_URL: "https://elsewhere.example" } });
  assert.match(who.out, /Laptop/);
  assert.equal((await scute(["logout"])).code, 0);
  assert.match((await scute(["whoami"])).err, /Not signed in/);
});

test("login refuses a wrong token and saves nothing", async () => {
  assert.equal((await scute(["login"], { input: "scapp_x" })).code, 2);
  assert.equal((await scute(["login"], { input: "scvt_nope" })).code, 1);
  assert.match((await scute(["vault", "ls"])).err, /Not signed in/);
});

test("run puts secrets in the command's environment, and not the vault token", async () => {
  const r = await scute(["vault", "run", "GitHub", "DB=Deploy", ...PRINT_ENV], { env: signedIn });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), ["ghp_1", "p w\n", null]);
  assert.deepEqual(calls.map((c) => c.body), [{ item: "GitHub", command: "node" }, { item: "Deploy", command: "node" }]);
});

test("run passes the command's own flags and exit code through", async () => {
  const r = await scute(["vault", "run", "github", "--", process.execPath, "-e", "process.exit(process.argv.includes('--json') ? 7 : 1)", "--", "--json"], { env: signedIn });
  assert.equal(r.code, 7);
});

test("run stops before the command when an item can't be used", async () => {
  for (const words of [["Deploy"], ["nothing"], ["GitHub", "GITHUB_TOKEN=Deploy"], ["1X=GitHub"], []]) {
    const r = await scute(["vault", "run", ...words, ...PRINT_ENV], { env: signedIn });
    assert.notEqual(r.code, 0, words.join(" "));
    assert.equal(r.out, "");
    assert.ok(!r.err.includes("ghp_1"));
  }
  assert.match((await scute(["vault", "run", "GitHub", "--", "no-such-command-x"], { env: signedIn })).err, /Command not found/);
});

test("get prints exactly the secret, or a field", async () => {
  assert.equal((await scute(["vault", "get", "deploy"], { env: signedIn })).out, "p w\n");
  assert.equal((await scute(["vault", "get", "github"], { env: signedIn })).out, "ghp_1");
  assert.equal((await scute(["vault", "get", "deploy", "--field", "username"], { env: signedIn })).out, "root");
});

test("ls shows names, never secrets, and picks a client", async () => {
  const r = await scute(["vault", "ls", "-w", "north shore"], { env: signedIn });
  assert.match(r.out, /GitHub\s+token\s+GITHUB_TOKEN/);
  assert.ok(!r.out.includes("ghp_1"));
  assert.match(calls[0].url, /\?workspace=north%20shore$/);
});

test("parsing", () => {
  assert.deepEqual(parseArgs(["vault", "run", "A", "--workspace=x", "--", "c", "--json"]), { words: ["vault", "run", "A"], flags: { workspace: "x" }, command: ["c", "--json"] });
  assert.throws(() => parseArgs(["--nope"]));
  assert.throws(() => parseArgs(["-w"]));
  assert.deepEqual(parseBinding("A=b=c"), { env: "A", item: "b=c" });
  assert.throws(() => apiUrl("http://api.scute.io"));
  assert.equal(apiUrl("https://api.scute.io/"), "https://api.scute.io");
});
