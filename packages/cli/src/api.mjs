// The API calls (V1::CliController, V1::CliSignInsController).
import { UsageError } from "./args.mjs";
import { ask, clean, interactive, note } from "./io.mjs";

export class ApiError extends Error {
  constructor(message, status, code, body = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

// Two shapes: { error: "code", detail } from an action's own checks, and
// { error: "sentence", error_code } from the rest.
function problem(status, body) {
  const code = body.error_code ?? (typeof body.error === "string" && /^[a-z0-9_]+$/.test(body.error) ? body.error : undefined);
  const said = body.detail ?? (typeof body.error === "string" && body.error !== code ? body.error : undefined);
  const make = (message) => new ApiError(message, status, code, body);
  if (status === 401) return make("Not signed in any more: the access expired or was revoked. Run: scute login");
  if (code === "scope_missing") return make(`This computer isn't allowed to do that. Run: scute login --allow ${body.scope}`);
  if (status === 429) return make("Too many requests. Try again in a minute.");
  if (code === "verification_required" && body.verification) return make("This workspace asks approvers to verify themselves first. Approve it in the dashboard.");
  return make(said ?? `Scute answered ${status}`);
}

async function request(api, method, path, { token, body, query } = {}) {
  const search = new URLSearchParams(Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
  let res;
  try {
    res = await fetch(`${api}/v1/cli${path}${search ? `?${search}` : ""}`, {
      method,
      // A redirect would carry the token somewhere else.
      redirect: "error",
      headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError(`Couldn't reach ${api}`, 0, "unreachable");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw problem(res.status, json);
  return { status: res.status, json };
}

export const startSignIn = async (api, body) => (await request(api, "POST", "/sign-in", { body })).json;
// null while nobody has answered yet.
export async function pollSignIn(api, device_code) {
  const { status, json } = await request(api, "POST", "/sign-in/poll", { body: { device_code } });
  return status === 202 ? null : json.token;
}

// A reason rule covers the call (422 reason_required naming the rule): the
// workspace wants a typed reason before it runs. Nobody approves.
const asksForReason = (e) => e instanceof ApiError && e.code === "reason_required" && Boolean(e.body?.reason_rule);
export const REASON_MIN = 4;

// Where a call carries its reason: a helpdesk action in its arguments, a
// read in the query, anything else in the body.
function withReason(method, path, { body, query }, reason) {
  if (reason === undefined) return { body, query };
  // The helpdesk_* helpers run no action (and an approval request has a reason of its own).
  if (path === "/helpdesk") return String(body?.tool).startsWith("helpdesk_") ? { body, query } : { body: { ...body, arguments: { ...body?.arguments, reason } }, query };
  if (method === "GET") return { body, query: { ...query, reason } };
  return { body: { ...body, reason }, query };
}

// The reason from --reason, else asked for in the terminal. Without a
// terminal it says how to give one.
async function reasonFor(rule, flag) {
  if (flag) return flag;
  const name = clean(rule?.rule ?? "A rule");
  if (!interactive()) throw new UsageError(`The rule "${name}" asks for a reason before this runs. Give one: --reason "<why>" (${REASON_MIN} characters or more)`);
  note(`The rule "${name}" asks for a reason before this runs. Nobody has to approve it; the reason goes in the audit log.`);
  const typed = await ask("Reason: ");
  if (!typed) throw new UsageError("No reason was given, so nothing was done");
  return typed;
}

// workspace: a client under the token's own workspace, for every call.
// reason: --reason. ask: how a reason is asked for (the terminal, unless a
// test brings its own).
export function client({ token, api }, workspace, { reason, ask: askReason = reasonFor } = {}) {
  // The reason the API asked for, kept for the command's later calls (a run
  // reads several items), so it is asked for once.
  let given;
  const send = async (method, path, opts) => {
    const { body, query } = withReason(method, path, opts, given);
    return (await request(api, method, path, { token, body, query: { ...query, workspace } })).json;
  };
  const call = async (method, path, opts = {}) => {
    try {
      return await send(method, path, opts);
    } catch (e) {
      // Once: a reason that was sent and still refused is the answer (too short).
      if (!asksForReason(e) || given !== undefined) throw e;
      given = await askReason(e.body.reason_rule, reason);
      return send(method, path, opts);
    }
  };
  return {
    workspace,
    whoami: () => call("GET", "/whoami"),
    workspaces: async () => (await request(api, "GET", "/workspaces", { token })).json,
    signOut: () => call("DELETE", "/token"),
    items: () => call("GET", "/vault/items"),
    read: (item, command) => call("POST", "/vault/items/read", { body: { item, command } }),
    save: (item) => call("POST", "/vault/items", { body: item }),
    approvals: () => call("GET", "/approvals"),
    decide: (id, decision, body) => call("POST", `/approvals/${encodeURIComponent(id)}/${decision}`, { body }),
    helpdesk: (tool, args = {}) => call("POST", "/helpdesk", { body: { tool, arguments: args } }),
    logs: (query) => call("GET", "/logs", { query }),
  };
}
