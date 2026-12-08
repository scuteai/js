import { ScuteBaseHttp } from "./lib/ScuteBaseHttp";
import { accessTokenHeader, isBrowser, refreshTokenHeaders } from "./lib/helpers";
import { SCUTE_CLIENT_IP_HEADER, requireClientIp } from "./lib/clientIp";

import type {
  ListErasuresRequestParams,
  ListUsersRequestParams,
  ScuteAppData,
  ScuteConsentRecordParams,
  ScuteConsentState,
  ScuteDataErasure,
  ScuteDataExport,
  ScuteIdentifier,
  ScuteImpersonateParams,
  ScuteImpersonationHandoff,
  ScuteImpersonationRecord,
  ScuteImpersonationTokens,
  ScutePaginationMeta,
  ScuteSsoDiscovery,
  ScuteUser,
  ScuteUserData,
  ScuteUserSession,
  UserMeta,
} from "./lib/types/scute";
import type { ScuteAdminApiConfig } from "./lib/types/config";
import type { UniqueIdentifier } from "./lib/types/general";
import type {
  AuthzAccessRequest,
  AuthzAccessRequestInput,
  AuthzCheck,
  AuthzDecision,
  AuthzPermissions,
} from "./ScuteAuthzApi";
import type { AuthzFilter } from "./lib/authzFilter";
import { verifySnapshotToken, type SnapshotClaims } from "./lib/localAuthz";

type SnapshotJwks = { keys: (JsonWebKey & { kid?: string })[] };
import type {
  AuthzDecisionsPage,
  AuthzDecisionsParams,
  AuthzPermissionChanges,
  AuthzPermissionInput,
  AuthzPolicyPermission,
  AuthzPolicyResource,
  AuthzPolicyRole,
  AuthzResourceInput,
  AuthzRoleChanges,
  AuthzRoleGrant,
  AuthzRoleInput,
  AuthzSettings,
  AuthzSettingsChanges,
  AuthzStepUpVerified,
  AuthzUserRoles,
} from "./lib/types/authzPolicy";

/** A conversation on Scute's auth MCP server, as your backend sees it. */
/** One edit to the policy, for a backtest (RB-45). */
export type AuthzPolicyEdit =
  | { op: "grant" | "revoke"; role: string; permission: string }
  | { op: "set"; permission: string; enabled?: boolean; requires_verification?: boolean; requires_approval?: boolean; requester_only?: boolean };

export type AuthzSuggestion = {
  kind: "unused_grant" | "repeated_denies" | "always_approved";
  title: string;
  detail?: string;
  evidence: Record<string, unknown>;
  /** The change to backtest; missing when there's no single obvious change. */
  change?: AuthzPolicyEdit[];
};

export type AuthzBacktest = {
  days: number;
  checked: number;
  changed: number;
  /** e.g. { "allow -> deny": 3 } */
  summary: Record<string, number>;
  people_affected: number;
  examples: { at: string; user_id: string; permission: string; resource?: string; logged: string; before: string; after: string }[];
  allow_sample_rate: number;
  note: string;
};

/** RB-45: something an agent's safety rails caught, for a person to review. */
export type AgentMonitorItem = {
  id: string;
  kind: "first_use" | "loop" | "paused";
  agent: string;
  task_id?: string;
  permission?: string;
  resource?: string;
  detail?: Record<string, unknown>;
  status: "open" | "acknowledged" | "flagged";
  note?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at: string;
};

/** RB-45: the decision log's hash chain, checked. Keep `head` somewhere else. */
export type DecisionLogCheck = {
  ok: boolean;
  chain?: string;
  checked: number;
  head?: { seq: number; row_hash: string; at: string };
  first_break?: { id: string; seq: number; at: string; reason: "changed" | "missing_or_moved" };
};

/** RB-45: what an agent did over a period. */
export type AgentReport = {
  agent: Record<string, unknown>;
  period: { from: string; to: string };
  tasks: { total: number; by_status: Record<string, number>; people: number; autonomous: number };
  decisions: {
    total: number;
    by_decision: Record<string, number>;
    by_permission: ({ permission: string } & Record<string, number | string>)[];
    allow_sample_rate: number;
  };
  human_steps: { verifications: Record<string, number>; approvals: Record<string, number> };
  safety: { caught: Record<string, number>; reviews: Record<string, number>; flagged: AgentMonitorItem[] };
  log: DecisionLogCheck;
};

/** A person's earlier, deleted account in this app. */
export type ScutePreviousAccount = {
  id: string;
  status: string;
  created_at: string;
  deleted_at: string;
  merged_into?: string;
  roles: number;
  passkeys: number;
  mfa_methods: string[];
};

export type AgentConversation = {
  conversation_id: string;
  verified: boolean;
  verified_at?: string;
  person?: { app_user_id: string; email?: string; name?: string };
  ended: boolean;
  task: { id: string; status: string };
};

class ScuteAdminApi extends ScuteBaseHttp {
  protected appId: UniqueIdentifier;
  protected secretKey?: string;
  protected clientIp?: string;

  constructor(config: ScuteAdminApiConfig) {
    const baseUrl = config.baseUrl || "https://api.scute.io";
    const appId = config.appId;
    const secretKey = config.secretKey;
    const errorReporting = config.errorReporting;

    super(errorReporting, baseUrl, {
      credentials: "include",
    });

    this.appId = appId;
    this.clientIp = requireClientIp(config.clientIp);

    if (secretKey) {
      this.setSecretKey(secretKey);
    }

    // set default headers
    this.wretcher = this.wretcher.headers({ ...this._authorizationHeader });
  }

  /**
   * Set secret key for admin (management) API. Ignored in a browser.
   * @param secretKey Secret Key
   */
  async setSecretKey(secretKey: string) {
    // Never use a secret key from a browser: anyone who loads the page can
    // read it. Warn and drop it, so it is not sent on any request.
    if (isBrowser() && secretKey) {
      console.warn(
        "[Scute] DANGER! An API Secret Key was passed in the browser. It is ignored and not sent: keep secret keys on your server."
      );
      return;
    }

    this.secretKey = secretKey;
  }

  /**
   * The same API, sending `ip` as the signing-in person's address
   * (`X-Scute-Client-IP`) on every call it makes with the secret key. Use it
   * per request on your server, so a sign-in your server starts is checked
   * against the workspace's IP rules (without it, it isn't):
   *
   * ```ts
   * await admin.withClientIp(personIp).createUser(email);
   * ```
   *
   * `ip` must be one address (IPv4 or IPv6); a list (like a raw
   * X-Forwarded-For) or a range throws. null or undefined keeps the
   * client's own `clientIp`, if any.
   */
  withClientIp(ip: string | null | undefined): this {
    const clientIp = requireClientIp(ip);
    if (!clientIp) return this;

    const scoped: this = Object.assign(Object.create(Object.getPrototypeOf(this)), this);
    scoped.clientIp = clientIp;
    // Calls that only carry the default headers send it too; the
    // middlewares are kept.
    scoped.wretcher = this.wretcher.headers(scoped._clientIpHeader);
    return scoped;
  }

  /**
   * Get app config data.
   */
  async getAppData() {
    return this.get<ScuteAppData>(`${this._appsPath}`);
  }

  /**
   * Get a list of users.
   */
  async listUsers(params?: ListUsersRequestParams) {
    const { data, error } = await this.get<
      {
        users: ScuteUserData[];
      } & ScutePaginationMeta
    >(
      `${this._v1Path}/users` +
        (params
          ? `?${new URLSearchParams(params as Record<string, any>)}`
          : ""),
      {
        ...this._authorizationHeader,
      }
    );

    if (error) {
      return { data: null, error };
    }

    const { users, ...pagination } = data;

    return {
      data: {
        users,
        pagination,
      },
      error: null,
    };
  }

  /**
   * Get a user's information (including any defined user metadata).
   * @param id User ID
   */
  async getUser(id: UniqueIdentifier) {
    return this.get<{ user: ScuteUserData | null }>(
      `${this._v1Path}/users/${encodeURIComponent(id)}`,
      this._authorizationHeader
    );
  }

  /**
   * Get user's basic information by identifier.
   * * Unauthenticated
   * @param identifier {ScuteIdentifier}
   */
  async getUserByIdentifier(identifier: ScuteIdentifier) {
    return this.get<{ user: ScuteUser | null }>(
      `${this._authPath}/users?identifier=${encodeURIComponent(identifier)}`
    );
  }

  /**
   * Get a user by id. Same as {@link getUser} (secret key): the public route
   * this used to call only takes an identifier, so it always answered 400.
   * @deprecated Use {@link getUser}.
   * @param userId {UniqueIdentifier}
   */
  async getUserByUserId(userId: UniqueIdentifier) {
    return this.getUser(userId);
  }

  /**
   * A person's earlier, deleted accounts in this app. Someone deleted who
   * signs in again gets a fresh account; their old one stays here, and can
   * be merged in with {@link mergeUser}.
   * @param userId The live account's id
   */
  async previousAccounts(userId: UniqueIdentifier) {
    const { data, error } = await this.get<{ previous_accounts: ScutePreviousAccount[] }>(
      `${this._v1Path}/users/${encodeURIComponent(userId)}/previous_accounts`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.previous_accounts, error: null };
  }

  /**
   * Merge a deleted account of the same person into their live one: roles,
   * resource roles, passkeys, MFA factors and data move over (the live
   * account wins where both have a value); history stays on the old one,
   * which can't be merged again.
   * @param userId The live account's id
   * @param fromId The deleted account's id (from {@link previousAccounts})
   */
  async mergeUser(userId: UniqueIdentifier, fromId: UniqueIdentifier) {
    return this.post<{ user_id: string; merged: string; moved: Record<string, number> }>(
      `${this._v1Path}/users/${encodeURIComponent(userId)}/merge`,
      { from: fromId },
      this._authorizationHeader
    );
  }

  /**
   * Home-realm discovery for a SAML SSO email domain. The endpoint is not
   * app-scoped: it resolves the email's domain to its workspace SAML config,
   * so it lives at /v1/auth/saml/discover (not under an app id).
   * * Unauthenticated
   * @param email {string}
   */
  async discoverSSO(email: string) {
    return this.get<ScuteSsoDiscovery>(
      `/v1/auth/saml/discover?email=${encodeURIComponent(email)}`
    );
  }

  /**
   * Create a user (with optional user metadata).
   * @param identifier {ScuteIdentifier}
   * @param meta {UserMeta} - User meta
   */
  async createUser(identifier: ScuteIdentifier, meta?: UserMeta) {
    return this.post<{ user: ScuteUser }>(
      `${this._authPath}/users`,
      {
        identifier,
        user_meta: meta,
      },
      this._authorizationHeader
    );
  }

  /**
   * Update a user's information (email address or phone number).
   * @param id User ID
   * @param data any
   */
  async updateUser(id: UniqueIdentifier, data: any) {
    return this.patch<{ user: ScuteUserData }>(
      `${this._v1Path}/users/${encodeURIComponent(id)}`,
      data,
      this._authorizationHeader
    );
  }

  /**
   * Activate a user.
   * @param id User ID
   */
  async activateUser(id: UniqueIdentifier) {
    return this.post<{ user: ScuteUserData }>(
      `${this._v1Path}/users/${encodeURIComponent(id)}/activate`,
      null,
      this._authorizationHeader
    );
  }

  /**
   * Deactivate a user (a deactivated user will not be able to log in).
   * @param id User ID
   */
  async deactivateUser(id: UniqueIdentifier) {
    return this.post<{ user: ScuteUserData }>(
      `${this._v1Path}/users/${encodeURIComponent(id)}/deactivate`,
      null,
      this._authorizationHeader
    );
  }

  /**
   * Create a user with pending status and send invitation. (a pending user will not be able to log in).
   *
   * @param identifier {ScuteIdentifier}
   * @param meta {UserMeta} - User meta
   */
  async inviteUser(identifier: ScuteIdentifier, meta?: UserMeta) {
    // TODO: user meta errors
    return this.post<{ user: ScuteUserData; user_meta_errors?: any }>(
      `${this._v1Path}/users/invite`,
      {
        identifier,
        user_meta: meta,
      },
      this._authorizationHeader
    );
  }

  /**
   * Delete a user.
   * @param id User ID
   */
  async deleteUser(id: UniqueIdentifier) {
    return this.delete(`${this._v1Path}/users/${encodeURIComponent(id)}`, {
      ...this._authorizationHeader,
    });
  }

  /**
   * Sign out
   * @param accessToken JWT access_token
   */
  async signOut(accessToken: string) {
    return this.delete(`${this._authPath}/current_user`, {
      ...accessTokenHeader(accessToken),
    });
  }

  /**
   * Refresh
   * @param refreshToken JWT refresh_token
   */
  async refresh(refreshToken: string) {
    return this.post<any>(`${this._authPath}/tokens/refresh`, null, {
      ...refreshTokenHeaders(refreshToken),
    });
  }

  /**
   * Refresh with access_token
   * @param accessToken JWT access_token
   */
  async refreshWithAccess(accessToken: string) {
    return this.post<any>(`${this._authPath}/tokens/rotate_access`, null, {
      ...accessTokenHeader(accessToken),
      ...this._authorizationHeader,
    });
  }

  /**
   * Generates new access_token with refresh_token
   * @param refreshToken JWT refresh_token
   */
  async forceRefresh(refreshToken: string) {
    return this.post<any>(`${this._authPath}/tokens/force_refresh`, null, {
      ...refreshTokenHeaders(refreshToken),
      ...this._authorizationHeader,
    });
  }

  /**
   * List all sessions for a user. Server side, with the app's secret key
   * alone: no user session is needed (the key manages every user of its
   * app). A signed-in user lists their own with `ScuteClient.listUserSessions`.
   * @param id User ID
   */
  async listUserSessions(id: UniqueIdentifier) {
    return this.get<ScuteUserSession[]>(
      `${this._v1Path}/users/${encodeURIComponent(id)}/sessions`,
      {
        ...this._authorizationHeader,
      }
    );
  }

  /**
   * Revoke one of a user's sessions: its tokens stop working at once.
   * Server side, with the app's secret key alone (no user session needed).
   * @param userId User ID
   * @param sessionId Session ID
   */
    async revokeUserSession(
    userId: UniqueIdentifier,
    sessionId: UniqueIdentifier
  ) {
    return this.delete(
      `${this._v1Path}/users/${encodeURIComponent(
        userId
      )}/sessions/${encodeURIComponent(sessionId)}`,
      {
        ...this._authorizationHeader,
      }
    );
  }

  // ── Consents and data rights ──
  //
  // Server side, with the app's secret key. Receipts are append-only and
  // outlive an erase; erasure certificates hold no email or phone.

  /**
   * A user's consents: the terms, each purpose and its answer, and the
   * receipts (newest first, up to 100).
   * @param userId User ID
   */
  async getUserConsents(userId: UniqueIdentifier) {
    return this.get<ScuteConsentState>(
      `${this._v1Path}/users/${encodeURIComponent(userId)}/consents`,
      this._authorizationHeader
    );
  }

  /**
   * Record consent collected elsewhere (your own form, a call, a contract).
   * Answers the user's consent state.
   * @param userId User ID
   * @param params.acceptTerms - The user accepted the terms
   * @param params.version - The `legal_version` accepted. Default: the current one
   * @param params.purposes - Answers by key, e.g. `{ marketing_email: true }`
   * @param params.source - "api" (default) or "dashboard"
   */
  async recordUserConsents(userId: UniqueIdentifier, params: ScuteConsentRecordParams) {
    return this.post<ScuteConsentState>(
      `${this._v1Path}/users/${encodeURIComponent(userId)}/consents`,
      {
        ...(params.acceptTerms !== undefined ? { accept_terms: params.acceptTerms } : null),
        ...(params.version !== undefined ? { version: params.version } : null),
        ...(params.purposes ? { purposes: params.purposes } : null),
        source: params.source ?? "api",
      },
      this._authorizationHeader
    );
  }

  /**
   * A user's data in this app, as JSON (profile, passkeys, MFA factors,
   * sessions, trusted devices, roles, consents, recent activity). No secrets.
   * @param userId User ID
   */
  async exportUser(userId: UniqueIdentifier) {
    return this.get<ScuteDataExport>(
      `${this._v1Path}/users/${encodeURIComponent(userId)}/export`,
      this._authorizationHeader
    );
  }

  /**
   * Erase a user from this app: the user, their sessions, passkeys, MFA
   * factors, trusted devices and roles; their identity too when no other
   * app in the workspace uses it. Consent receipts and the audit log are
   * kept. Answers `{ certificate }`.
   * @param userId User ID
   */
  async eraseUser(userId: UniqueIdentifier) {
    return this.post<{ certificate: ScuteDataErasure }>(
      `${this._v1Path}/users/${encodeURIComponent(userId)}/erase`,
      { confirm: "ERASE" },
      this._authorizationHeader
    );
  }

  /**
   * The app's erasure certificates, newest first, 50 per page.
   * @param params.page Page number (from 1)
   */
  async listErasures(params?: ListErasuresRequestParams) {
    const query = params?.page !== undefined ? `?${new URLSearchParams({ page: String(params.page) })}` : "";
    const { data, error } = await this.get<
      ScuteDataErasure[] | ({ erasures?: ScuteDataErasure[]; certificates?: ScuteDataErasure[] } & Partial<ScutePaginationMeta>)
    >(`${this._v1Path}/erasures${query}`, this._authorizationHeader);

    if (error) {
      return { data: null, error };
    }

    if (Array.isArray(data)) {
      return { data: { erasures: data, pagination: null }, error: null };
    }

    const { erasures, certificates, ...pagination } = data ?? {};
    return {
      data: {
        erasures: erasures ?? certificates ?? [],
        pagination: Object.keys(pagination).length ? (pagination as Partial<ScutePaginationMeta>) : null,
      },
      error: null,
    };
  }

  /**
   * One erasure certificate.
   * @param id Erasure ID
   */
  async getErasure(id: UniqueIdentifier) {
    const { data, error } = await this.get<ScuteDataErasure | { certificate?: ScuteDataErasure; erasure?: ScuteDataErasure }>(
      `${this._v1Path}/erasures/${encodeURIComponent(id)}`,
      this._authorizationHeader
    );

    if (error) {
      return { data: null, error };
    }

    const wrapped = data as { certificate?: ScuteDataErasure; erasure?: ScuteDataErasure } | null;
    return { data: (wrapped?.certificate ?? wrapped?.erasure ?? data) as ScuteDataErasure, error: null };
  }

  // ── Signing in as a user (support access) ──
  //
  // Off until the app turns it on. The session is short and never
  // refreshed; its token names who is really acting (act claim).

  /**
   * Start a session as this user. Hand the tokens to the browser with
   * scute.beginImpersonation(tokens).
   */
  async impersonateUser(userId: UniqueIdentifier, params: ScuteImpersonateParams) {
    const { actorUserId, ...rest } = params;
    return this.post<ScuteImpersonationTokens>(
      `${this._appsPath}/users/${encodeURIComponent(userId)}/impersonate`,
      { ...rest, actor_user_id: actorUserId },
      this._authorizationHeader
    );
  }

  /**
   * Start a session as this user and hand it to your app instead of taking
   * the token: answers a one-time link into the app (`handoff.url`, your
   * sign-in page with `?sct_imp=<code>`). The SDK on that page swaps the code
   * for the session and shows your impersonation banner. The code works once,
   * for a couple of minutes; no token is ever put in a URL.
   */
  async createImpersonationHandoff(userId: UniqueIdentifier, params: ScuteImpersonateParams) {
    const { actorUserId, ...rest } = params;
    return this.post<ScuteImpersonationHandoff>(
      `${this._appsPath}/users/${encodeURIComponent(userId)}/impersonate`,
      { ...rest, actor_user_id: actorUserId, handoff: true },
      this._authorizationHeader
    );
  }

  /** Sessions as this user that haven't ended. */
  async listImpersonations(userId: UniqueIdentifier) {
    const { data, error } = await this.get<{ impersonations: ScuteImpersonationRecord[] }>(
      `${this._appsPath}/users/${encodeURIComponent(userId)}/impersonations`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.impersonations, error: null };
  }

  /** End sessions as this user: one, or all of them. */
  async stopImpersonating(userId: UniqueIdentifier, sessionId?: UniqueIdentifier) {
    const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
    return this.delete(
      `${this._appsPath}/users/${encodeURIComponent(userId)}/impersonate${query}`,
      this._authorizationHeader
    );
  }

  // ── Agents that talk to people (auth MCP) ──
  //
  // A voice or chat agent connects to Scute's auth MCP server with an agent
  // key and finds out who it's talking to in the conversation. Your backend
  // then asks about that conversation by the platform's own id (for
  // ElevenLabs, {{system__conversation_id}}); no token passes through the
  // model.

  /** A key the platform connects with (scak_...). The key is in the answer once. */
  async createAgentKey(agentSlug: string, name?: string) {
    return this.post<{ id: string; name?: string; hint: string; key: string }>(
      `${this._appsPath}/authz/agents/${encodeURIComponent(agentSlug)}/keys`,
      name ? { name } : {},
      this._authorizationHeader
    );
  }

  /** Who got verified in this conversation (by the platform's conversation id). */
  async agentConversation(agentSlug: string, conversationId: string) {
    return this.get<AgentConversation>(
      `${this._appsPath}/authz/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}`,
      this._authorizationHeader
    );
  }

  /**
   * May the agent do this for the person verified in this conversation?
   * Refused with `not_verified` when nobody is. The answer has a `say` line.
   */
  async agentConversationCheck(
    agentSlug: string,
    conversationId: string,
    check: { action: string; resource?: AuthzCheck["resource"]; context?: Record<string, unknown> }
  ) {
    return this.post<AuthzDecision & { say?: string }>(
      `${this._appsPath}/authz/agents/${encodeURIComponent(agentSlug)}/conversations/${encodeURIComponent(conversationId)}/check`,
      check,
      this._authorizationHeader
    );
  }

  // ── Agent monitoring (RB-45) ──
  //
  // What the safety rails caught (first use of a permission, a loop, a pause
  // over budget) waits in a review inbox. The decision log is a hash chain
  // you can check, and each agent has an evidence report per period.

  /** The review inbox. Open items by default; `status: "all"` for everything. */
  async agentMonitor(
    params: { status?: AgentMonitorItem["status"] | "all"; kind?: AgentMonitorItem["kind"]; agent?: string; limit?: number; before?: string } = {}
  ) {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => value !== undefined && query.set(key, String(value)));
    const qs = query.toString() ? `?${query}` : "";
    return this.get<{ items: AgentMonitorItem[]; counts: Record<AgentMonitorItem["status"], number>; next?: string }>(
      `${this._appsPath}/authz/agents/monitor${qs}`,
      this._authorizationHeader
    );
  }

  /** Acknowledge or flag an item. It never changes the agent: resume a paused one separately. */
  async reviewAgentMonitorItem(id: string, review: { status: "acknowledged" | "flagged"; note?: string }) {
    return this.post<AgentMonitorItem>(
      `${this._appsPath}/authz/agents/monitor/${encodeURIComponent(id)}/review`,
      review,
      this._authorizationHeader
    );
  }

  /** The evidence report for one agent (last 30 days unless you say; at most 400). */
  async agentReport(agentSlug: string, period: { from?: string | Date; to?: string | Date } = {}) {
    const query = new URLSearchParams();
    if (period.from) query.set("from", new Date(period.from).toISOString());
    if (period.to) query.set("to", new Date(period.to).toISOString());
    const qs = query.toString() ? `?${query}` : "";
    return this.get<AgentReport>(`${this._appsPath}/authz/agents/${encodeURIComponent(agentSlug)}/report${qs}`, this._authorizationHeader);
  }

  /** Check that the app's decision log hasn't been changed, cut or reordered. */
  async verifyDecisionLog(period: { from?: string | Date; to?: string | Date } = {}) {
    const query = new URLSearchParams();
    if (period.from) query.set("from", new Date(period.from).toISOString());
    if (period.to) query.set("to", new Date(period.to).toISOString());
    const qs = query.toString() ? `?${query}` : "";
    return this.get<DecisionLogCheck>(`${this._appsPath}/authz/decisions/verify${qs}`, this._authorizationHeader);
  }

  /** The kill switch for every agent of the app: suspends them all and ends their open tasks. */
  async suspendAllAgents(reason?: string) {
    return this.post<{ suspended: string[]; tasks_revoked: number }>(
      `${this._appsPath}/authz/agents/suspend_all`,
      reason ? { reason } : {},
      this._authorizationHeader
    );
  }

  // ── Authorization (server side) ──
  //
  // "May this user do this?" from your backend. The browser can ask about
  // itself (scute.authz.can); the decision that guards a real action belongs
  // here, and this is where a step-up verification is redeemed.

  /**
   * Check one permission. Pass `challenge` (a completed step-up challenge's
   * token) to satisfy `allow_with_step_up`, and `approval` (an approved
   * request's id) to satisfy `allow_with_approval`. An approval is spent
   * when the answer is `allow`.
   */
  async authzCheck(params: AuthzCheck & { userId: UniqueIdentifier; challenge?: string; approval?: UniqueIdentifier }) {
    const { userId, ...rest } = params;
    return this.post<AuthzDecision>(
      `${this._authPath}/authz/check`,
      { user_id: userId, ...rest },
      this._authorizationHeader
    );
  }

  /** Up to 100 checks, for any users of the app, in one call. */
  async authzCheckBatch(
    checks: (AuthzCheck & { userId: UniqueIdentifier; challenge?: string; approval?: UniqueIdentifier })[]
  ) {
    const { data, error } = await this.post<{ results: AuthzDecision[] }>(
      `${this._authPath}/authz/check-batch`,
      { checks: checks.map(({ userId, ...rest }) => ({ user_id: userId, ...rest })) },
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.results, error: null };
  }

  /** Roles and permissions a user holds, app-wide or on one object ("document:42"). */
  async authzUserPermissions(userId: UniqueIdentifier, options: { resource?: string } = {}) {
    const query = options.resource ? `?resource=${encodeURIComponent(options.resource)}` : "";
    return this.get<AuthzPermissions>(
      `${this._authPath}/authz/users/${encodeURIComponent(userId)}/permissions${query}`,
      this._authorizationHeader
    );
  }

  /** Who may do this (paged). `everyone` is true when a default role grants it. */
  async authzAuthorizedUsers(params: { action: string; resource?: string; limit?: number; offset?: number }) {
    const query = new URLSearchParams({ action: params.action });
    if (params.resource) query.set("resource", params.resource);
    if (params.limit) query.set("limit", String(params.limit));
    if (params.offset) query.set("offset", String(params.offset));
    return this.get<{
      permission: string;
      everyone: boolean;
      total: number;
      users: { id: UniqueIdentifier; email?: string; phone?: string }[];
      resource?: string;
      conditions?: { role: string; when: string }[];
    }>(`${this._authPath}/authz/authorized-users?${query}`, this._authorizationHeader);
  }

  /**
   * A data filter for lists: "all", "none" or a condition over your own
   * fields. Turn it into a query with toPrismaWhere or toSqlWhere.
   */
  async authzFilter(params: {
    userId: UniqueIdentifier;
    action: string;
    resourceType: string;
    context?: Record<string, unknown>;
  }) {
    return this.post<{ permission: string; filter: AuthzFilter; step_up?: boolean; truncated?: boolean }>(
      `${this._authPath}/authz/filter`,
      { user_id: params.userId, action: params.action, resource_type: params.resourceType, context: params.context },
      this._authorizationHeader
    );
  }

  /**
   * Start the verification a step-up permission asks for: a challenge for
   * the user, bound to the permission. When the user has completed it, call
   * authzCheck again with `challenge: <token>`.
   *
   * `method` defaults to the one the decision asks for; pass one when the
   * decision allows any (e.g. "entra_push", "email_otp", "sms_otp").
   */
  async authzStartStepUp(params: {
    userId: UniqueIdentifier;
    decision?: AuthzDecision;
    permission?: string;
    method?: string;
  }) {
    const permission = params.permission ?? params.decision?.step_up?.authorizes_action ?? params.decision?.permission;
    const asked = params.decision?.step_up?.method;
    const method = params.method ?? (asked && asked !== "any" ? asked : undefined);
    if (!permission || !method) {
      throw new Error("authzStartStepUp needs a permission (or decision) and a method");
    }
    return this.post<{ challenge: { token: string; status: string; method: string; expires_at: string } }>(
      `${this._authPath}/challenges`,
      { purpose: "step_up", method, app_user_id: params.userId, metadata: { authorizes_action: permission } },
      this._authorizationHeader
    );
  }

  /**
   * The app's policy as a signed snapshot (RS256 JWS; keys at
   * /v1/auth/:app_id/jwks) for local decisions. See ScuteLocalAuthz.
   */
  async authzSnapshot() {
    return this.get<{ version: number; token: string; expires_at: string; jwks: string }>(
      `${this._appsPath}/authz/snapshot`,
      this._authorizationHeader
    );
  }

  /** The app's public signing keys (GET /v1/auth/:app_id/jwks). */
  async authzJwks() {
    return this.get<SnapshotJwks>(`${this._authPath}/jwks`);
  }

  private _snapshotJwks: SnapshotJwks | null = null;

  /**
   * The policy snapshot with its signature, audience and expiry checked
   * against the app's JWKS. Returns an error (and no claims) when any check
   * fails, so callers never act on an unverified policy. The JWKS is cached
   * and fetched again once when the key isn't found (key rotation).
   */
  async verifiedAuthzSnapshot(): Promise<{ data: SnapshotClaims; error: null } | { data: null; error: Error }> {
    const { data, error } = await this.authzSnapshot();
    if (error || !data?.token) return { data: null, error: error ?? new Error("No snapshot") };
    const attempt = async (fresh: boolean) => {
      if (fresh || !this._snapshotJwks) {
        const jwks = await this.authzJwks();
        if (jwks.error || !Array.isArray(jwks.data?.keys)) throw jwks.error ?? new Error("No JWKS");
        this._snapshotJwks = jwks.data;
      }
      return verifySnapshotToken(data.token, this._snapshotJwks!, String(this.appId));
    };
    try {
      try {
        return { data: await attempt(false), error: null };
      } catch (e) {
        if (!this._snapshotJwks || !/No matching key|Bad signature/.test((e as Error)?.message ?? "")) throw e;
        return { data: await attempt(true), error: null };
      }
    } catch (e) {
      return { data: null, error: e instanceof Error ? e : new Error(String(e)) };
    }
  }

  // ── Policy suggestions and backtests (RB-45) ──
  //
  // Scute proposes changes from the decision log, and a backtest shows what
  // a change would have done to recent decisions. Nothing is ever applied.

  /** Proposed changes from the last `days` of decisions (unused grants, repeated refusals, approvals always granted). */
  async authzSuggestions(days = 30) {
    const { data, error } = await this.get<{ suggestions: AuthzSuggestion[] }>(
      `${this._appsPath}/authz/policy/suggestions?days=${encodeURIComponent(String(days))}`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.suggestions, error: null };
  }

  /** What a change would have done to recent decisions, replayed in memory. Nothing is applied. */
  async authzBacktest(change: AuthzPolicyEdit[], options: { days?: number; limit?: number } = {}) {
    return this.post<AuthzBacktest>(`${this._appsPath}/authz/policy/backtest`, { change, ...options }, this._authorizationHeader);
  }

  /** Access requests: list (optionally by status or user). */
  async authzRequests(params: { status?: AuthzAccessRequest["status"]; userId?: UniqueIdentifier } = {}) {
    const query = new URLSearchParams();
    if (params.status) query.set("status", params.status);
    if (params.userId) query.set("user_id", String(params.userId));
    const qs = query.toString() ? `?${query}` : "";
    const { data, error } = await this.get<{ requests: AuthzAccessRequest[] }>(
      `${this._appsPath}/authz/requests${qs}`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.requests, error: null };
  }

  /** File a request for a user (a role, or approval for one operation). */
  async authzCreateRequest(userId: UniqueIdentifier, input: AuthzAccessRequestInput) {
    return this.post<AuthzAccessRequest>(
      `${this._appsPath}/authz/requests`,
      { user_id: userId, ...input },
      this._authorizationHeader
    );
  }

  /**
   * Approve or deny a request. Pass `reviewerId` when a user decides through
   * your UI (they must be a reviewer, and never the requester); without it
   * the decision is your backend's.
   */
  async authzDecideRequest(
    id: UniqueIdentifier,
    verdict: "approve" | "deny",
    options: { reviewerId?: UniqueIdentifier; note?: string } = {}
  ) {
    return this.post<AuthzAccessRequest>(
      `${this._appsPath}/authz/requests/${encodeURIComponent(id)}/${verdict}`,
      { reviewer_id: options.reviewerId, note: options.note },
      this._authorizationHeader
    );
  }

  /**
   * Check the code a user typed against a step-up challenge (the `token`
   * `authzStartStepUp` returned). Needs the secret key, so it runs on your
   * server. When the code is right the answer is `{ status: "completed" }`;
   * then call `authzCheck` again with `challenge: token`. A wrong code is an
   * error (422) whose `json` says how many attempts are left
   * (`remaining_attempts`).
   */
  async authzVerifyStepUp(token: string, code: string) {
    return this.post<AuthzStepUpVerified>(
      `${this._authPath}/challenges/${encodeURIComponent(token)}/verify`,
      { code },
      this._authorizationHeader
    );
  }

  // ── Decision log ──

  /**
   * The decision log, newest first. Filter by user, agent, task, decision,
   * permission, resource, reason and time. When `next` is in the answer, pass
   * it as `before` to read the older page. Scute writes an entry a moment
   * after the check, and keeps only a share of the "allow" answers (the
   * `log_allow_rate` setting).
   */
  async authzDecisions(params: AuthzDecisionsParams = {}) {
    const query = new URLSearchParams();
    if (params.userId) query.set("user_id", String(params.userId));
    if (params.agentId) query.set("agent_id", String(params.agentId));
    if (params.taskId) query.set("task_id", String(params.taskId));
    if (params.decision) query.set("decision", params.decision);
    if (params.permission) query.set("permission", params.permission);
    if (params.resource) query.set("resource", params.resource);
    if (params.reason) query.set("reason", params.reason);
    if (params.since) query.set("since", new Date(params.since).toISOString());
    if (params.until) query.set("until", new Date(params.until).toISOString());
    if (params.limit) query.set("limit", String(params.limit));
    if (params.before) query.set("before", String(params.before));
    const qs = query.toString() ? `?${query}` : "";
    return this.get<AuthzDecisionsPage>(`${this._appsPath}/authz/decisions${qs}`, this._authorizationHeader);
  }

  // ── Policy: resources, permissions, roles (secret key) ──
  //
  // Set up what your app guards and who may do what. Slugs are lowercase.
  // Each action of a resource is a permission ("project" + "edit" is
  // "project:edit"); roles bundle permissions; users hold roles. Changes take
  // effect on the next check. Needs a secret key of an owner or admin.

  /** The resources, with their actions. */
  async authzResources() {
    const { data, error } = await this.get<{ resources: AuthzPolicyResource[] }>(
      `${this._appsPath}/authz/resources`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.resources, error: null };
  }

  /** Add a resource. Its `actions` become permissions ("project:view"). */
  async authzCreateResource(input: AuthzResourceInput) {
    return this.post<AuthzPolicyResource>(`${this._appsPath}/authz/resources`, input, this._authorizationHeader);
  }

  /**
   * Change a resource. `actions` replaces the list; dropping an action
   * deletes its permission, and when a role grants it you must pass
   * `force: true` (the grants go with it).
   */
  async authzUpdateResource(
    slug: string,
    changes: { name?: string; description?: string; actions?: string[]; force?: boolean }
  ) {
    return this.patch<AuthzPolicyResource>(
      `${this._appsPath}/authz/resources/${encodeURIComponent(slug)}`,
      changes,
      this._authorizationHeader
    );
  }

  /** Delete a resource. When roles grant its permissions or objects exist, pass `force: true` to remove them too. */
  async authzDeleteResource(slug: string, options: { force?: boolean } = {}) {
    return this.delete(
      `${this._appsPath}/authz/resources/${encodeURIComponent(slug)}${options.force ? "?force=true" : ""}`,
      this._authorizationHeader
    );
  }

  /** All permissions: the resources' actions and your custom ones. */
  async authzPermissions() {
    const { data, error } = await this.get<{ permissions: AuthzPolicyPermission[] }>(
      `${this._appsPath}/authz/permissions`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.permissions, error: null };
  }

  /** Add a custom permission, not tied to a resource ("export_reports"). Resource permissions come from a resource's actions. */
  async authzCreatePermission(input: AuthzPermissionInput) {
    return this.post<AuthzPolicyPermission>(`${this._appsPath}/authz/permissions`, input, this._authorizationHeader);
  }

  /**
   * Change a permission: turn it off, or make it ask for a fresh
   * verification (`requires_verification`, `verification_method`,
   * `verification_ttl` in seconds) or an approval (`requires_approval`).
   */
  async authzUpdatePermission(slug: string, changes: AuthzPermissionChanges) {
    return this.patch<AuthzPolicyPermission>(
      `${this._appsPath}/authz/permissions/${encodeURIComponent(slug)}`,
      changes,
      this._authorizationHeader
    );
  }

  /** Delete a custom permission. When roles grant it, pass `force: true` to remove it from them too. */
  async authzDeletePermission(slug: string, options: { force?: boolean } = {}) {
    return this.delete(
      `${this._appsPath}/authz/permissions/${encodeURIComponent(slug)}${options.force ? "?force=true" : ""}`,
      this._authorizationHeader
    );
  }

  /** The roles, with their permissions and how many users hold each. */
  async authzRoles() {
    const { data, error } = await this.get<{ roles: AuthzPolicyRole[] }>(
      `${this._appsPath}/authz/roles`,
      this._authorizationHeader
    );
    return error ? { data: null, error } : { data: data.roles, error: null };
  }

  /**
   * Add a role. `permissions` lists slugs; an entry can carry a condition:
   * `{ permission: "invoice:approve", when: { lt: [{ var: "resource.amount" }, 5000] } }`.
   * A default role (`is_default`) is held by everyone who signs in.
   */
  async authzCreateRole(input: AuthzRoleInput) {
    return this.post<AuthzPolicyRole>(`${this._appsPath}/authz/roles`, input, this._authorizationHeader);
  }

  /** Change a role. `permissions` replaces the role's whole set. */
  async authzUpdateRole(slug: string, changes: AuthzRoleChanges) {
    return this.patch<AuthzPolicyRole>(
      `${this._appsPath}/authz/roles/${encodeURIComponent(slug)}`,
      changes,
      this._authorizationHeader
    );
  }

  /** Delete a role. When people hold it, name the role they move to with `reassignTo`. */
  async authzDeleteRole(slug: string, options: { reassignTo?: string } = {}) {
    const qs = options.reassignTo ? `?reassign_to=${encodeURIComponent(options.reassignTo)}` : "";
    return this.delete(`${this._appsPath}/authz/roles/${encodeURIComponent(slug)}${qs}`, this._authorizationHeader);
  }

  /** The roles a user holds (and the default roles everyone holds). */
  async authzUserRoles(userId: UniqueIdentifier) {
    return this.get<AuthzUserRoles>(
      `${this._appsPath}/authz/users/${encodeURIComponent(userId)}/roles`,
      this._authorizationHeader
    );
  }

  /** Give a user a role, for good or until `expiresAt`. Giving it again changes the expiry. */
  async authzAssignRole(userId: UniqueIdentifier, role: string, options: { expiresAt?: string | Date } = {}) {
    return this.post<AuthzRoleGrant>(
      `${this._appsPath}/authz/users/${encodeURIComponent(userId)}/roles`,
      { role, expires_at: options.expiresAt ? new Date(options.expiresAt).toISOString() : undefined },
      this._authorizationHeader
    );
  }

  /** Take a role from a user. A role an identity provider manages can't be removed here. */
  async authzRevokeRole(userId: UniqueIdentifier, role: string) {
    return this.delete(
      `${this._appsPath}/authz/users/${encodeURIComponent(userId)}/roles/${encodeURIComponent(role)}`,
      this._authorizationHeader
    );
  }

  /** The app's authorization settings (client checks, decision log, requests, impersonation). */
  async authzSettings() {
    return this.get<AuthzSettings>(`${this._appsPath}/authz/settings`, this._authorizationHeader);
  }

  /** Change settings; only the fields you pass change. */
  async authzUpdateSettings(changes: AuthzSettingsChanges) {
    return this.patch<AuthzSettings>(`${this._appsPath}/authz/settings`, changes, this._authorizationHeader);
  }

  /**
   * Get authorization header for admin (management) API.
   * @private
   */
  private get _authorizationHeader(): HeadersInit {
    if (!this.secretKey) return {};

    return {
      Authorization: `Bearer ${this.secretKey}`,
      ...this._clientIpHeader,
    };
  }

  /**
   * The person's address, sent only with the secret key: Scute reads it only
   * on calls from your server.
   * @private
   */
  private get _clientIpHeader(): Record<string, string> {
    if (!this.secretKey || !this.clientIp) return {};

    return { [SCUTE_CLIENT_IP_HEADER]: this.clientIp };
  }

  private get _v1Path() {
    return `/v1/${this.appId}` as const;
  }

  private get _appsPath() {
    return `/v1/apps/${this.appId}` as const;
  }

  private get _authPath() {
    return `/v1/auth/${this.appId}` as const;
  }
}

export default ScuteAdminApi;
