// The API calls (V1::VaultCliController), with the person's access token.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Two shapes: { error: "code", detail } from the action's own checks, and
// { error: "sentence", error_code } from the rest.
function problem(status, body) {
  const code = body.error_code ?? (typeof body.error === "string" && /^[a-z0-9_]+$/.test(body.error) ? body.error : undefined);
  const said = body.detail ?? (typeof body.error === "string" && body.error !== code ? body.error : undefined);
  if (status === 401) return new ApiError(`${said ?? "That access token isn't valid"}. Run: scute login`, status, code);
  if (status === 429) return new ApiError("Too many requests. Try again in a minute.", status, code);
  return new ApiError(said ?? `Scute answered ${status}`, status, code);
}

export function client({ token, api }, fetchImpl = fetch) {
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${api}/v1/vault/cli${path}`, {
        method,
        // A redirect would carry the token somewhere else.
        redirect: "error",
        headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiError(`Couldn't reach ${api}`, 0);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw problem(res.status, json);
    return json;
  }
  const at = (workspace) => (workspace ? `?workspace=${encodeURIComponent(workspace)}` : "");
  return {
    whoami: () => call("GET", "/whoami"),
    items: (workspace) => call("GET", `/items${at(workspace)}`),
    read: (item, { workspace, command } = {}) => call("POST", `/items/read${at(workspace)}`, { item, command }),
  };
}
