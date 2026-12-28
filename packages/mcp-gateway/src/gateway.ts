import { createHarness, HUMAN_TOOLS, modelMessage, type Guard, type GuardResult, type Harness, type Mode, type Run, type Store, type ToolsConfig } from "@scute/harness";
import { Jwks, verifyAccessToken, type AccessTokenClaims } from "./jwt";
import { toolHash, type McpTool } from "./pins";
import { formatSse, parseSse, type SseEvent } from "./sse";

export type GatewayConfig = {
  /** Your Scute app (id or public id). Default: SCUTE_APP_ID. */
  appId?: string;
  /** Your app's secret key: trades user tokens for task tokens and reports tools. Default: SCUTE_SECRET. */
  secret?: string;
  /** Default: SCUTE_BASE_URL, then https://api.scute.io. */
  baseUrl?: string;
  /**
   * This gateway's public MCP URL, exactly as registered in Scute under
   * MCP sign-in > MCP servers (the token audience), e.g. https://mcp.acme.io/mcp.
   */
  resource: string;
  /** The MCP server you put behind the gateway (Streamable HTTP), and how the gateway authenticates to it. */
  upstream: { url: string; headers?: Record<string, string> };
  /** Harness guards run on every tool call. Default: [guards.permissions()]. */
  guards?: Guard[];
  tools?: ToolsConfig;
  mode?: Mode;
  store?: Store;
  /** Hold new or changed tool definitions for review in Scute. Default true. */
  pinning?: boolean;
  /** tools/list shows only tools the task could ever use. Default true. */
  hideUnavailable?: boolean;
  /** Shown to MCP clients in the protected resource metadata. */
  resourceName?: string;
  /**
   * The gateway's own tools for bringing the person in, next to the
   * upstream's: scute_verify_person, scute_submit_code,
   * scute_check_verification, scute_approval_status and scute_whoami. The
   * model is told to use them when a call needs verification. Default true.
   * (Signing in is the MCP connection's own OAuth flow, so it isn't a tool.)
   */
  humanTools?: boolean;
  /** Verification methods scute_verify_person offers. Default: email_otp, sms_otp, totp, entra_push. */
  verificationMethods?: string[];
  /**
   * DNS rebinding protection (MCP 2025-11-25): requests must come to one of
   * these hosts, and an Origin header, when sent, must be one of these
   * origins. Default: the resource's own host and origin. "*" turns a check off.
   */
  allowedHosts?: string[] | "*";
  allowedOrigins?: string[] | "*";
  fetch?: typeof fetch;
};

type RpcMessage = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown> & { name?: unknown; arguments?: unknown; _meta?: Record<string, unknown> };
  result?: unknown;
  error?: unknown;
};

type AsMetadata = { issuer: string; jwks_uri: string; scopes_supported?: string[] };

type Session = {
  harness: Harness;
  run: Run;
  scopes: string[];
  scopeActions?: Record<string, string[]>;
  expiresAt: number;
};

type Caller = { claims: AccessTokenClaims; token: string };

const env = (name: string): string | undefined =>
  typeof process !== "undefined" && process.env ? process.env[name] || undefined : undefined;

const MAX_BODY = 5_000_000;
const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";
const FORWARD_HEADERS = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id", "traceparent", "tracestate"];

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });

/** Requests whose answers go through the after-guards, next to tools/call. */
const GUARDED_READS: unknown[] = ["resources/read", "prompts/get"];

/** An after-guard withheld an answer. */
class Withheld extends Error {}

/** The words of the enforced after-guard that withheld a result (guide, redirect, deny, or a guard that failed), if one did. */
function withheld(results: GuardResult[]): string | undefined {
  const stopped = results.find((r) => r.mode === "enforce" && ["guide", "redirect", "deny"].includes(r.decision.kind));
  return stopped ? stopped.decision.message ?? "Scute withheld this result." : undefined;
}

const isBinaryPart = (v: Record<string, unknown>) => (v.type === "image" || v.type === "audio") && typeof v.data === "string";

/**
 * Base64 payloads (image and audio data, resource blobs) set aside while
 * guards look at an answer: they're bytes, not text, and no pattern should
 * read or rewrite them. `restore` puts them back into what the guards return.
 */
function detachBinary(value: unknown): { value: unknown; restore: (after: unknown) => unknown } {
  const kept: string[] = [];
  const mark = `scute-binary-${Math.random().toString(36).slice(2, 10)}-`;
  const hold = (data: string) => `${mark}${kept.push(data) - 1}`;
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== "object") return v;
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, inner] of Object.entries(o)) {
      if (k === "data" && isBinaryPart(o)) out[k] = hold(inner as string);
      else if (k === "blob" && typeof inner === "string") out[k] = hold(inner);
      else out[k] = strip(inner);
    }
    return out;
  };
  const stripped = strip(value);
  if (!kept.length) return { value, restore: (after) => after };
  const restore = (v: unknown): unknown => {
    if (typeof v === "string") return v.startsWith(mark) && kept[Number(v.slice(mark.length))] !== undefined ? kept[Number(v.slice(mark.length))] : v;
    if (Array.isArray(v)) return v.map(restore);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, inner]) => [k, restore(inner)]));
  };
  return { value: stripped, restore };
}

/** The resource URL as Scute stores it: lowercase host, no default port, no bare "/". */
export function canonicalResource(raw: string): string {
  const u = new URL(raw);
  const path = u.pathname === "/" ? "" : u.pathname;
  return `${u.protocol}//${u.host}${path}${u.search}`;
}

/**
 * An MCP gateway: users of your app sign in to it through Scute (OAuth 2.1),
 * every tool call runs through your harness guards with the user's task,
 * and tool definitions are pinned. A standard fetch handler:
 * `(request: Request) => Promise<Response>`.
 */
export class McpGateway {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly appId: string;
  private readonly secret?: string;
  private readonly resourceUrl: URL;
  private readonly resource: string;
  private readonly expiries = new Map<string, number>();
  private meta?: AsMetadata;
  private metaAt = 0;
  private jwks?: Jwks;
  private readonly sessions = new Map<string, Promise<Session>>();
  private readonly harnesses = new Map<string, Harness>();
  private quarantined = new Set<string>();
  private resourceId?: string;
  private lastReport = "";
  private pinCheck?: Promise<boolean>;

  constructor(readonly config: GatewayConfig) {
    const appId = config.appId ?? env("SCUTE_APP_ID");
    if (!appId) throw new Error("The MCP gateway needs an app id: pass `appId` or set SCUTE_APP_ID");
    if (!config.resource) throw new Error("The MCP gateway needs `resource`: its public MCP URL");
    if (!config.upstream?.url) throw new Error("The MCP gateway needs `upstream.url`: the MCP server behind it");
    const fetchImpl = config.fetch ?? (typeof fetch !== "undefined" ? fetch : undefined);
    if (!fetchImpl) throw new Error("No fetch available; pass `fetch` (Node 18+ has one built in)");
    this.fetchImpl = fetchImpl;
    this.appId = appId;
    this.secret = config.secret ?? env("SCUTE_SECRET");
    this.baseUrl = (config.baseUrl ?? env("SCUTE_BASE_URL") ?? "https://api.scute.io").replace(/\/+$/, "");
    this.resource = canonicalResource(config.resource);
    this.resourceUrl = new URL(this.resource);
  }

  /** The fetch handler. */
  handle = async (req: Request): Promise<Response> => {
    try {
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && this.isMetadataPath(path)) return json(await this.resourceMetadata());
      if (path !== this.resourceUrl.pathname) return new Response("Not found", { status: 404 });
      if (!this.trustedOrigin(req)) return json({ error: "forbidden", error_description: "Unexpected Host or Origin" }, 403);

      const caller = await this.authenticate(req);
      if (caller instanceof Response) return caller;
      if (req.method === "POST") return await this.post(req, caller);
      if (req.method === "GET" || req.method === "DELETE") return await this.forward(req, undefined);
      return new Response(null, { status: 405, headers: { allow: "GET, POST, DELETE" } });
    } catch (e) {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: `Gateway error: ${(e as Error).message}` } }, 502);
    }
  };

  private trustedOrigin(req: Request): boolean {
    const hosts = this.config.allowedHosts ?? [this.resourceUrl.host];
    const origins = this.config.allowedOrigins ?? [this.resourceUrl.origin];
    const host = req.headers.get("host") ?? new URL(req.url).host;
    if (hosts !== "*" && !hosts.includes(host)) return false;
    const origin = req.headers.get("origin");
    if (origin && origins !== "*" && !origins.includes(origin)) return false;
    return true;
  }

  // ── Discovery and sign-in ─────────────────────────────────────────────────

  private metadataUrl(): string {
    const path = this.resourceUrl.pathname === "/" ? "" : this.resourceUrl.pathname;
    return `${this.resourceUrl.origin}/.well-known/oauth-protected-resource${path}`;
  }

  private isMetadataPath(path: string): boolean {
    const suffix = this.resourceUrl.pathname === "/" ? "" : this.resourceUrl.pathname;
    return path === `/.well-known/oauth-protected-resource${suffix}` || path === "/.well-known/oauth-protected-resource";
  }

  /** RFC 9728: where MCP clients learn which authorization server to use. */
  private async resourceMetadata() {
    const meta = await this.asMetadata();
    return {
      resource: this.resource,
      authorization_servers: [meta.issuer],
      scopes_supported: meta.scopes_supported,
      bearer_methods_supported: ["header"],
      resource_name: this.config.resourceName,
    };
  }

  private async asMetadata(): Promise<AsMetadata> {
    if (this.meta && Date.now() - this.metaAt < 3_600_000) return this.meta;
    const res = await this.fetchImpl(`${this.baseUrl}/v1/oauth/${encodeURIComponent(this.appId)}/.well-known/oauth-authorization-server`);
    if (!res.ok) throw new Error(`Scute's OAuth server isn't available for this app (${res.status}); turn it on under MCP sign-in`);
    const meta = (await res.json()) as AsMetadata;
    if (!this.jwks || this.meta?.jwks_uri !== meta.jwks_uri) this.jwks = new Jwks(meta.jwks_uri, this.fetchImpl);
    this.meta = meta;
    this.metaAt = Date.now();
    return meta;
  }

  private unauthorized(error?: string, description?: string): Response {
    const params = [`resource_metadata="${this.metadataUrl()}"`];
    if (error) params.unshift(`error="${error}"`);
    if (description) params.push(`error_description="${description.replace(/"/g, "'")}"`);
    return json({ error: error ?? "unauthorized", error_description: description ?? "Sign in to use this MCP server" }, 401,
      { "www-authenticate": `Bearer ${params.join(", ")}` });
  }

  private async authenticate(req: Request): Promise<Caller | Response> {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
    if (!match) return this.unauthorized();
    const meta = await this.asMetadata();
    const claims = await verifyAccessToken(match[1], { jwks: this.jwks!, issuer: meta.issuer, audience: this.resource });
    if (!claims) return this.unauthorized("invalid_token", "The access token is invalid, expired or for another server");
    return { claims, token: match[1] };
  }

  // ── The user's task ───────────────────────────────────────────────────────

  private session(caller: Caller): Promise<Session> {
    const key = caller.claims.jti ?? caller.token;
    const cachedUntil = this.expiries.get(key);
    if (cachedUntil !== undefined && cachedUntil <= Date.now()) {
      // The task token behind this session has expired: start a new task.
      this.expiries.delete(key);
      this.sessions.delete(key);
    }
    if (this.sessions.size > 500) {
      // Drop sessions whose token has expired, so the map doesn't grow.
      const now = Date.now();
      for (const [k, at] of this.expiries) if (at < now) { this.expiries.delete(k); this.sessions.delete(k); }
    }
    let session = this.sessions.get(key);
    if (!session) {
      session = this.startSession(caller);
      this.sessions.set(key, session);
      session.then((v) => this.expiries.set(key, v.expiresAt), () => this.sessions.delete(key));
    }
    return session;
  }

  /** RFC 8693: trade the user's access token for a task token of the client's agent. */
  private async startSession(caller: Caller): Promise<Session> {
    if (!this.secret) throw new Error("The gateway needs the app's secret key (SCUTE_SECRET) to start tasks");
    const res = await this.fetchImpl(`${this.baseUrl}/v1/oauth/${encodeURIComponent(this.appId)}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Bearer ${this.secret}` },
      body: new URLSearchParams({ grant_type: TOKEN_EXCHANGE, subject_token: caller.token, subject_token_type: ACCESS_TOKEN_TYPE,
        resource: this.resource }).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string; agent?: string; expires_in?: number; scope?: string; scope_actions?: Record<string, string[]>;
      error?: string; error_description?: string;
    };
    if (!res.ok || !body.access_token || !body.agent) {
      throw new Error(body.error_description ?? body.error ?? `token exchange failed (${res.status})`);
    }
    const harness = this.harnessFor(body.agent);
    const run = harness.run({ id: `mcp:${caller.claims.jti ?? caller.claims.sub}`, token: body.access_token, actsFor: caller.claims.sub });
    return {
      harness, run,
      scopes: (body.scope ?? caller.claims.scope ?? "").split(" ").filter(Boolean),
      scopeActions: body.scope_actions,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
  }

  private harnessFor(agent: string): Harness {
    let h = this.harnesses.get(agent);
    if (!h) {
      h = createHarness({ agent, appId: this.appId, baseUrl: this.baseUrl, guards: this.config.guards, tools: this.config.tools,
        mode: this.config.mode, store: this.config.store, fetch: this.fetchImpl });
      this.harnesses.set(agent, h);
    }
    return h;
  }

  // ── JSON-RPC ──────────────────────────────────────────────────────────────

  private async post(req: Request, caller: Caller): Promise<Response> {
    const text = await req.text();
    if (text.length > MAX_BODY) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (Array.isArray(body)) {
      if (body.some((m) => typeof m?.method === "string" && m.method.startsWith("tools/"))) {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send tools/* requests one at a time" } }, 400);
      }
      // With after-guards, what a resource or prompt returns is checked too, one answer at a time.
      if (this.hasAfter && body.some((m) => GUARDED_READS.includes(m?.method))) {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send resources/read and prompts/get requests one at a time" } }, 400);
      }
      return this.forward(req, text);
    }
    const msg = body as RpcMessage;
    if (msg.method === "tools/call" && this.humanOn && HUMAN_TOOLS.includes(String(msg.params?.name))) return this.humanCall(msg, caller);
    if (msg.method === "tools/call") return this.toolsCall(req, msg, caller);
    if (msg.method === "tools/list") return this.toolsList(req, msg, text, caller);
    if (this.hasAfter && typeof msg.method === "string" && GUARDED_READS.includes(msg.method)) return this.guardedRead(req, msg, text, caller);
    return this.forward(req, text);
  }

  // ── After-guards on what comes back ───────────────────────────────────────

  /** Some configured guard looks at results (guards.content, or your own with `after`). */
  private get hasAfter(): boolean {
    return (this.config.guards ?? []).some((g) => typeof g.after === "function");
  }

  /**
   * A tool result through the after-guards, as a valid CallToolResult
   * either way: redacted in place (content text, structuredContent, embedded
   * resource text), or, when a guard withholds it, an error result with the
   * guard's words for the model.
   */
  private async guardResult(session: Session, tool: string, args: Record<string, unknown>, result: unknown): Promise<unknown> {
    const binary = detachBinary(result);
    const out = await session.run.after(tool, args, binary.value);
    const stopped = withheld(out.results);
    if (stopped) return toolError(stopped);
    return binary.restore(out.result);
  }

  /** An upstream JSON-RPC error through the after-guards: its message and data can carry the same things a result can. */
  private async guardError(session: Session, tool: string, args: Record<string, unknown>, error: unknown): Promise<unknown> {
    if (!error || typeof error !== "object") return error;
    const { message, data } = error as { message?: unknown; data?: unknown };
    const out = await session.run.after(tool, args, { message, data });
    const stopped = withheld(out.results);
    if (stopped) return { code: (error as { code?: unknown }).code ?? -32603, message: stopped };
    const cleaned = (out.result ?? {}) as { message?: unknown; data?: unknown };
    const next: Record<string, unknown> = { ...(error as object), message: cleaned.message };
    if (data !== undefined) next.data = cleaned.data;
    return next;
  }

  /**
   * resources/read and prompts/get: the upstream's answer goes through the
   * after-guards (as "resources/read" or "prompts/get", with the request's
   * params as arguments) before the client sees it. A withheld answer becomes
   * a JSON-RPC error, since neither result has a place for one.
   */
  private async guardedRead(req: Request, msg: RpcMessage, text: string, caller: Caller): Promise<Response> {
    let session: Session;
    try {
      session = await this.session(caller);
    } catch (e) {
      return json({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32603, message: `Scute couldn't start a task for this client: ${(e as Error).message}` } });
    }
    const method = msg.method as string;
    const args = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
    const upstream = await this.forward(req, text);
    return this.rewrite(
      upstream,
      msg.id,
      async (result) => {
        const binary = detachBinary(result);
        const out = await session.run.after(method, args, binary.value);
        const stopped = withheld(out.results);
        if (stopped) throw new Withheld(stopped);
        return binary.restore(out.result);
      },
      (error) => this.guardError(session, method, args, error)
    );
  }

  private async toolsCall(req: Request, msg: RpcMessage, caller: Caller): Promise<Response> {
    const name = msg.params?.name;
    if (typeof name !== "string") return json({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32602, message: "tools/call needs a tool name" } });
    const args = (msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {}) as Record<string, unknown>;

    if (this.config.pinning !== false) {
      // Quarantine is learned from tools/list. A client may call a tool without
      // listing first (or the gateway may have restarted), so learn it now.
      if (!(await this.ensurePinsKnown(req))) {
        return this.rpcResult(msg, toolError("Scute couldn't confirm this server's tools are reviewed, so tool calls are paused. Try again shortly."));
      }
      if (this.quarantined.has(name)) {
        return this.rpcResult(msg, toolError(`${name} is new or changed and is held for review in Scute. Don't retry it; tell the person.`));
      }
    }

    let session: Session;
    try {
      session = await this.session(caller);
    } catch (e) {
      return this.rpcResult(msg, toolError(`Scute couldn't start a task for this client: ${(e as Error).message}`));
    }

    const verdict = await session.run.check(name, args);
    if (verdict.kind !== "proceed" && verdict.kind !== "transform") {
      const needed = verdict.kind === "deny" && verdict.decision.reason === "outside_task" ? this.missingScope(session, name) : undefined;
      if (needed) return this.insufficientScope([...session.scopes, needed]);
      return this.rpcResult(msg, toolError(modelMessage(verdict, { humanTools: this.humanOn })));
    }

    const trace = req.headers.get("traceparent");
    const params = { ...msg.params, arguments: verdict.args, _meta: { ...(msg.params?._meta ?? {}), ...(trace ? { traceparent: trace } : {}) } };
    const upstream = await this.forward(req, JSON.stringify({ ...msg, params }));
    if (!this.hasAfter) return this.rewrite(upstream, msg.id, async (result) => (await session.run.after(name, verdict.args, result)).result);
    return this.rewrite(
      upstream,
      msg.id,
      (result) => this.guardResult(session, name, verdict.args, result),
      (error) => this.guardError(session, name, verdict.args, error)
    );
  }

  private async toolsList(req: Request, msg: RpcMessage, text: string, caller: Caller): Promise<Response> {
    const upstream = await this.forward(req, text);
    return this.rewrite(upstream, msg.id, async (result) => {
      const r = result as { tools?: McpTool[] } | undefined;
      if (!r || !Array.isArray(r.tools)) return result;
      let tools = r.tools;
      if (this.config.pinning !== false) {
        await this.reportTools(tools);
        tools = tools.filter((t) => !this.quarantined.has(t.name));
      }
      // The gateway's own tools win over an upstream tool of the same name.
      if (this.humanOn) tools = tools.filter((t) => !HUMAN_TOOLS.includes(t.name));
      const session = this.config.hideUnavailable !== false || this.humanOn ? await this.session(caller).catch(() => undefined) : undefined;
      if (this.config.hideUnavailable !== false) {
        const ceiling = session ? await session.run.whoami().then((w) => new Set(w.ceiling), () => undefined) : undefined;
        if (session && ceiling) {
          tools = tools.filter((t) => {
            const permission = session.harness.spec(t.name).permission;
            return permission === null || ceiling.has(permission);
          });
        }
      }
      if (this.humanOn && session) {
        const own = this.humanToolsFor(session);
        tools = [...tools, ...Object.entries(own).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema }))];
      }
      return { ...r, tools };
    });
  }

  // ── The gateway's own tools (RB-43 part D) ────────────────────────────────

  private get humanOn(): boolean {
    return this.config.humanTools !== false;
  }

  private humanToolsFor(session: Session) {
    return session.run.humanTools((schema) => schema, { methods: this.config.verificationMethods });
  }

  /** Verify the person, pass on a code, check a push or an approval, whoami: answered here, never upstream. */
  private async humanCall(msg: RpcMessage, caller: Caller): Promise<Response> {
    let session: Session;
    try {
      session = await this.session(caller);
    } catch (e) {
      return this.rpcResult(msg, toolError(`Scute couldn't start a task for this client: ${(e as Error).message}`));
    }
    const tool = (this.humanToolsFor(session) as Record<string, { execute: (input: any) => Promise<Record<string, unknown>> }>)[
      String(msg.params?.name)
    ];
    const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};
    const out = await tool.execute(args);
    const result = {
      content: [{ type: "text", text: typeof out.say === "string" ? `${out.say}\n\n${JSON.stringify(out)}` : JSON.stringify(out) }],
      structuredContent: out,
      isError: "error" in out,
    };
    // The gateway's own answers go through the after-guards like an upstream tool's.
    if (!this.hasAfter) return this.rpcResult(msg, result);
    return this.rpcResult(msg, await this.guardResult(session, String(msg.params?.name), args as Record<string, unknown>, result));
  }

  /** The scope that would let this task use the tool, when the token lacks it. */
  private missingScope(session: Session, tool: string): string | undefined {
    const permission = session.harness.spec(tool).permission;
    if (!permission || !session.scopeActions) return undefined;
    return Object.entries(session.scopeActions).find(([scope, actions]) => !session.scopes.includes(scope) && actions.includes(permission))?.[0];
  }

  private insufficientScope(scopes: string[]): Response {
    const scope = [...new Set(scopes)].join(" ");
    return json({ error: "insufficient_scope", error_description: "This tool needs more access; sign in again to allow it", scope }, 403, {
      "www-authenticate": `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${this.metadataUrl()}"`,
    });
  }

  private rpcResult(msg: RpcMessage, result: unknown): Response {
    return json({ jsonrpc: "2.0", id: msg.id ?? null, result });
  }

  // ── Upstream ──────────────────────────────────────────────────────────────

  /** Forward to the upstream MCP server with the gateway's own credentials (never the user's token). */
  private async forward(req: Request, body: string | undefined): Promise<Response> {
    const headers = new Headers(this.config.upstream.headers ?? {});
    for (const name of FORWARD_HEADERS) {
      const v = req.headers.get(name);
      if (v && !headers.has(name)) headers.set(name, v);
    }
    const res = await this.fetchImpl(this.config.upstream.url, { method: req.method, headers, body: req.method === "POST" ? body : undefined });
    const out = new Headers();
    for (const name of ["content-type", "mcp-session-id", "cache-control"]) {
      const v = res.headers.get(name);
      if (v) out.set(name, v);
    }
    return new Response(res.body, { status: res.status, headers: out });
  }

  /**
   * Replace the result of the response to `id`. SSE streams pass through
   * event by event (the upstream may ask the client something, like sampling
   * or elicitation, before it answers), and only the event carrying the
   * response is changed. JSON bodies are complete, so they're read whole.
   */
  private async rewrite(
    res: Response,
    id: RpcMessage["id"],
    change: (result: unknown) => Promise<unknown>,
    changeError?: (error: unknown) => Promise<unknown>
  ): Promise<Response> {
    const type = res.headers.get("content-type") ?? "";
    const headers = new Headers(res.headers);
    const isAnswer = (m: unknown): m is RpcMessage =>
      !!m && typeof m === "object" && (m as RpcMessage).id === id && ("result" in (m as object) || (!!changeError && "error" in (m as object)));
    // Only the parse is allowed to fail open (a body that isn't JSON-RPC passes
    // on unchanged). A failure in `change` (pinning, guards, the after hooks)
    // must never let the upstream's unchecked answer through.
    const fix = async (m: RpcMessage): Promise<{ msg: RpcMessage; failed: boolean }> => {
      try {
        if (!("result" in m)) return { msg: { ...m, error: await changeError!(m.error) }, failed: false };
        return { msg: { ...m, result: await change(m.result) }, failed: false };
      } catch (e) {
        // A guard withheld an answer that has no place for a notice: the client gets the guard's words as the error.
        if (e instanceof Withheld) return { msg: { jsonrpc: "2.0", id: id ?? null, error: { code: -32001, message: e.message } }, failed: false };
        const error = { code: -32603, message: "Gateway error: the upstream's answer couldn't be checked" };
        return { msg: { jsonrpc: "2.0", id: id ?? null, error }, failed: true };
      }
    };

    if (type.includes("text/event-stream") && res.body) {
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let buffer = "";
      const emit = async (raw: string, controller: TransformStreamDefaultController<Uint8Array>) => {
        const [ev] = parseSse(raw);
        if (!ev) return;
        let msg: unknown;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          msg = undefined; // not a JSON-RPC message: pass it on unchanged
        }
        const out = isAnswer(msg) ? formatSse([{ ...ev, data: JSON.stringify((await fix(msg)).msg) }]) : `${raw}\n\n`;
        controller.enqueue(encoder.encode(out));
      };
      const stream = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        async transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true });
          // SSE lines end in \r\n, \n or a lone \r. Hold a trailing \r: its \n may be in the next chunk.
          const held = buffer.endsWith("\r") ? "\r" : "";
          buffer = buffer.slice(0, buffer.length - held.length).replace(/\r\n?/g, "\n") + held;
          let end: number;
          while ((end = buffer.indexOf("\n\n")) !== -1) {
            const raw = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            await emit(raw, controller);
          }
        },
        async flush(controller) {
          buffer = buffer.replace(/\r\n?/g, "\n");
          if (buffer.trim()) await emit(buffer, controller);
        },
      }));
      return new Response(stream, { status: res.status, headers });
    }

    const text = await res.text();
    if (type.includes("json") && text) {
      let msg: unknown;
      try {
        msg = JSON.parse(text);
      } catch {
        msg = undefined; // not JSON after all: pass it on as it came
      }
      if (isAnswer(msg)) {
        const fixed = await fix(msg);
        return new Response(JSON.stringify(fixed.msg), { status: fixed.failed ? 502 : res.status, headers });
      }
    }
    return new Response(text, { status: res.status, headers });
  }

  // ── Tool pinning ──────────────────────────────────────────────────────────

  /**
   * Make sure the quarantine list is known before a tool call: when no
   * tools/list has been reported yet, list the upstream's tools with the
   * gateway's own credentials and report them. False when that fails, so
   * the call is refused rather than run unchecked.
   */
  private async ensurePinsKnown(req: Request): Promise<boolean> {
    if (!this.secret || this.lastReport) return true;
    this.pinCheck ??= this.fetchAndReportTools(req).finally(() => { this.pinCheck = undefined; });
    return this.pinCheck;
  }

  private async fetchAndReportTools(req: Request): Promise<boolean> {
    try {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const id = `scute-gateway-pins-${page}`;
        const res = await this.forward(req, JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", ...(cursor ? { params: { cursor } } : {}) }));
        if (!res.ok) return false;
        const text = await res.text();
        const messages = (res.headers.get("content-type") ?? "").includes("text/event-stream")
          ? parseSse(text).map((e) => { try { return JSON.parse(e.data) as RpcMessage; } catch { return undefined; } })
          : [JSON.parse(text) as RpcMessage];
        const result = messages.find((m) => m?.id === id && "result" in m)?.result as { tools?: McpTool[]; nextCursor?: string } | undefined;
        if (!result || !Array.isArray(result.tools)) return false;
        tools.push(...result.tools);
        cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
        if (!cursor) break;
      }
      await this.reportTools(tools);
      return this.lastReport !== "";
    } catch {
      return false;
    }
  }

  /** Report the listed tools to Scute; new or changed ones come back quarantined. */
  private async reportTools(tools: McpTool[]) {
    if (!this.secret) return;
    const hashed = await Promise.all(tools.map(async (t) => ({ name: t.name, hash: await toolHash(t) })));
    const report = JSON.stringify(hashed);
    if (report === this.lastReport) return;
    const id = await this.findResourceId();
    if (!id) return;
    const res = await this.fetchImpl(`${this.baseUrl}/v1/apps/${encodeURIComponent(this.appId)}/oauth/resources/${id}/tools/observe`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.secret}` },
      body: JSON.stringify({ tools: hashed }),
    });
    if (!res.ok) return; // fail open for listing only; calls to held tools are still refused below
    const body = (await res.json()) as { quarantined?: string[] };
    this.quarantined = new Set(body.quarantined ?? []);
    this.lastReport = report;
  }

  private async findResourceId(): Promise<string | undefined> {
    if (this.resourceId) return this.resourceId;
    const res = await this.fetchImpl(`${this.baseUrl}/v1/apps/${encodeURIComponent(this.appId)}/oauth/resources`, {
      headers: { authorization: `Bearer ${this.secret}` },
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { resources?: { id: string; url: string }[] };
    this.resourceId = body.resources?.find((r) => r.url === this.resource)?.id;
    return this.resourceId;
  }
}

export function createGateway(config: GatewayConfig): McpGateway {
  return new McpGateway(config);
}
