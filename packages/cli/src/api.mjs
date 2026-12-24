// The API calls (V1::CliController, V1::CliSignInsController).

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

// workspace: a client under the token's own workspace, for every call.
export function client({ token, api }, workspace) {
  const call = async (method, path, { body, query } = {}) => (await request(api, method, path, { token, body, query: { ...query, workspace } })).json;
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
