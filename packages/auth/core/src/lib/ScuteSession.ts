import type ScuteClient from "../ScuteClient";
import { AUTH_CHANGE_EVENTS } from "./constants";
import {
  scopedKey,
  legacyKey,
  type StorageKeyKind,
} from "./storage-keys";
import type { CookieAttributes } from "./types/general";
import { BaseHttpError, InvalidAuthTokenError, ScuteError } from "./errors";
import {
  decodeAccessToken,
  decodeRefreshToken,
  Deferred,
  getLocalStorage,
  isBrowser,
  isTokenForAnotherApp,
  jwtDecode,
} from "./helpers";
import { UniqueIdentifier } from "./types/general";
import { ScuteIdentifier, ScuteTokenPayload } from "./types/scute";
import { AuthenticatedSession, Session } from "./types/session";

/** session will be checked for refresh at this interval */
const AUTO_REFRESH_TICK_DURATION = 30 * 1000;

// in seconds
const EXPIRY_MARGIN = 10;

/** Legacy (unsuffixed) slots that hold a session token. */
const TOKEN_KINDS: StorageKeyKind[] = ["access", "refresh", "impersonator"];

/**
 * Whether a legacy unsuffixed value can be attributed to `appId`. The
 * legacy slots are shared by every Scute app on the origin, so a session
 * token is only taken (migrated, or deleted on sign-out) when its claims
 * name this app (`aud`, `app_id` or `appId`). Other kinds (remembered
 * identifier, credential ids) hold no session and keep the old behaviour.
 */
const legacyBelongsTo = (kind: StorageKeyKind, value: string, appId: unknown) => {
  if (!TOKEN_KINDS.includes(kind)) return true;
  try {
    const raw = kind === "impersonator" ? (JSON.parse(value)?.access as string) : value;
    const claims = jwtDecode<Record<string, unknown>>(raw);
    const named = [claims.aud, claims.app_id, claims.appId].flat();
    return named.some((v) => v !== undefined && v !== null && String(v) === String(appId));
  } catch {
    return false;
  }
};

/** The access token expires within `marginSeconds` (or has no valid expiry). */
const expiresWithinMargin = (session: Session, marginSeconds = EXPIRY_MARGIN) => {
  const at = session.accessExpiresAt?.getTime?.();
  return typeof at !== "number" || Number.isNaN(at) || at < Date.now() + marginSeconds * 1000;
};

/** ticks before the current session expires */
const AUTO_REFRESH_TICK_THRESHOLD = 3;

export abstract class ScuteSession {
  /** @internal */
  protected abstract config: ScuteClient["config"];
  /** @internal */
  protected abstract scuteStorage: ScuteClient["scuteStorage"];
  /** @internal */
  protected abstract admin: ScuteClient["admin"];
  /** @internal — needed for per-app storage key namespacing. */
  protected abstract appId: ScuteClient["appId"];

  // ───────────────────────────────────────────────────────────
  // Per-app storage helpers
  //
  // Every session-relevant key is suffixed with `:<appId>` so two Scute apps
  // on the same browser origin don't overwrite each other's session. v0.7
  // still falls back to the legacy unsuffixed key on read and forward-
  // migrates the value into the namespaced slot, so live users don't get
  // signed out across the upgrade. v0.8 will drop the fallback.
  //
  // See tickets/25-sdk-change-multi-app-session-isolation.md.
  // ───────────────────────────────────────────────────────────

  /** @internal */
  protected _scopedKey(kind: StorageKeyKind): string {
    return scopedKey(kind, this.appId);
  }

  /**
   * Read a session-relevant key with legacy-fallback semantics.
   * Returns the namespaced value if present; otherwise reads the legacy
   * unsuffixed key and forward-migrates into the namespaced slot (best
   * effort — failures are swallowed so a read can never block sign-in).
   * @internal
   */
  protected async _readNamespaced(
    kind: StorageKeyKind,
    cookieOptions?: CookieAttributes,
  ): Promise<string | null> {
    const namespaced = await this.scuteStorage.getItem(this._scopedKey(kind));
    if (namespaced) return namespaced;

    const legacy = await this.scuteStorage.getItem(legacyKey(kind));
    if (!legacy) return null;
    // Another app's (or an unattributable) session token is not ours to take.
    if (!legacyBelongsTo(kind, legacy, this.appId)) return null;

    // Forward-migrate to the namespaced slot. Best-effort: any error here is
    // logged via the storage adapter but does not break the read.
    try {
      await this.scuteStorage.setItem(
        this._scopedKey(kind),
        legacy,
        cookieOptions as any,
      );
    } catch {
      /* swallow — migration is opportunistic */
    }
    return legacy;
  }

  /** @internal */
  protected async _writeNamespaced(
    kind: StorageKeyKind,
    value: string,
    cookieOptions?: CookieAttributes,
  ): Promise<void> {
    await this.scuteStorage.setItem(
      this._scopedKey(kind),
      value,
      cookieOptions as any,
    );
  }

  /**
   * Remove both the namespaced key and the legacy unsuffixed key for the
   * given kind. Removes the legacy entry so a sign-out actually signs the
   * user out — otherwise a stale legacy value could resurrect a session on
   * the next legacy-fallback read.
   * @internal
   */
  protected async _removeNamespaced(
    kind: StorageKeyKind,
    cookieOptions?: CookieAttributes,
  ): Promise<void> {
    await this.scuteStorage.removeItem(
      this._scopedKey(kind),
      cookieOptions as any,
    );
    // The legacy slot is shared by every app on the origin: only clear it
    // when its value is this app's.
    let ownsLegacy = false;
    try {
      const legacy = await this.scuteStorage.getItem(legacyKey(kind));
      ownsLegacy = !!legacy && legacyBelongsTo(kind, legacy, this.appId);
      if (ownsLegacy) {
        await this.scuteStorage.removeItem(legacyKey(kind), cookieOptions as any);
      }
    } catch {
      /* legacy key may not exist; harmless */
    }
    const localStorage = getLocalStorage();
    if (localStorage) {
      try {
        localStorage.removeItem(this._scopedKey(kind));
        const legacy = localStorage.getItem(legacyKey(kind));
        if (legacy && legacyBelongsTo(kind, legacy, this.appId)) {
          localStorage.removeItem(legacyKey(kind));
        }
      } catch {
        /* private-mode quirks */
      }
    }
  }

  /** @internal */
  protected abstract getCurrentUser(
    ...params: Parameters<ScuteClient["getCurrentUser"]>
  ): ReturnType<ScuteClient["getCurrentUser"]>;

  /** @internal */
  protected abstract _refreshRequest(
    ...params: Parameters<ScuteClient["_refreshRequest"]>
  ): ReturnType<ScuteClient["_refreshRequest"]>;

  /** @internal */
  protected abstract emitAuthChangeEvent(
    ...params: Parameters<ScuteClient["emitAuthChangeEvent"]>
  ): ReturnType<ScuteClient["emitAuthChangeEvent"]>;

  /** @internal */
  protected abstract _initialize(
    ...params: Parameters<ScuteClient["_initialize"]>
  ): ReturnType<ScuteClient["_initialize"]>;

  /** @internal */
  protected abstract debug(
    ...params: Parameters<ScuteClient["debug"]>
  ): ReturnType<ScuteClient["debug"]>;

  protected refreshProxyCallback:
    | (() => Promise<Partial<ScuteTokenPayload> | void>)
    | null = null;

  /** Why the last session ended on its own, until a new one starts. */
  protected _sessionEndReason: SessionEndReason | null = null;

  /**
   * Why the last session ended on its own (SESSION_EXPIRED), until a new one
   * starts: "session_idle" when the app signed it out after being inactive
   * (its idle timeout), else null.
   */
  get sessionEndReason(): SessionEndReason | null {
    return this._sessionEndReason;
  }

  /** @internal */
  protected _refreshDeferred: Deferred<
    Awaited<ReturnType<ScuteSession["__refresh"]>>
  > | null = null;

  /** @internal */
  protected _getSessionDeferred: Deferred<
    Awaited<ReturnType<ScuteSession["__getSession"]>>
  > | null = null;

  /** @internal */
  protected _expireSessionDeferred: Deferred<
    Awaited<ReturnType<ScuteSession["_expireSession"]>>
  > | null = null;

  protected autoRefreshTicker: ReturnType<typeof setInterval> | null = null;
  protected visibilityChangedCallback: (() => Promise<any>) | null = null;

  /**
   * Get current session.
   */
  async getSession() {
    return this._getSession(true);
  }

  /**
   * @internal
   * @see {@link __getSession}
   */
  protected async _getSession(...params: Parameters<typeof this.__getSession>) {
    // getSession is already in progress
    if (this._getSessionDeferred) {
      return this._getSessionDeferred.promise;
    }

    const deferred = (this._getSessionDeferred = new Deferred());
    return settleSingleFlight(
      deferred,
      () => this.__getSession(...params),
      () => {
        this._getSessionDeferred = null;
      }
    );
  }

  /**
   * * `fresh` needs to be set to `true` to get the latest data from the server.
   * @param fresh - Fetch new data from the server
   * @param emitRefetchEvent - Emit refetch event when getting fresh data
   * @internal
   * @see {@link getSession}
   */
  private async __getSession(fresh?: boolean, emitRefetchEvent = true) {
    const { error: initializeError } = await this._initialize();
    if (initializeError) {
      return { data: { session: null, user: null }, error: initializeError };
    }

    const now = new Date();
    let session = await this.initialSessionState();

    if (session.access || session.refresh || this.refreshProxyCallback) {
      const expiresWithMargin = session.access
        ? session.accessExpiresAt.getTime() <
          now.getTime() + EXPIRY_MARGIN * 1000
        : true;

      if (expiresWithMargin) {
        if (this.config.autoRefreshToken) {
          this.debug(
            "#_getSession",
            "session expires with margin",
            "trying refresh"
          );
          const { data: refreshedSession, error: refreshError } =
            await this._refresh(session);

          if (refreshError) {
            this.debug("#_getSession", "refreshError");
            await this._handleRefreshError(refreshError);

            if (!isSessionRejected(refreshError)) {
              // Transient failure (network, 5xx): the stored session is kept
              // for a later refresh, but it cannot be confirmed right now.
              return {
                data: { session: unAuthenticatedState(), user: null },
                error: refreshError,
              };
            }

            session = unAuthenticatedState();
          } else {
            if (!refreshedSession.access) {
              // The refresh ended the session (no refresh token to use).
              session = unAuthenticatedState();
            } else {
              this.debug("#_getSession", "refreshed");
              session = {
                access: refreshedSession.access,
                accessExpiresAt: refreshedSession.accessExpiresAt,
                refresh: refreshedSession.refresh ?? session.refresh,
                refreshExpiresAt:
                  refreshedSession.refreshExpiresAt ?? session.refreshExpiresAt,
                status: "authenticated",
              } as AuthenticatedSession;
            }
          }
        } else {
          this.debug(
            "#_getSession",
            "autoRefresh disabled",
            "expiring session"
          );

          // The expired token is gone from storage and is not checked or
          // reported as a live session either.
          session = await this._expireSession();
        }
      }
    }

    if (fresh) {
      return this._refetchSession(session, emitRefetchEvent);
    }

    return {
      data: { session, user: null },
      error: null,
    };
  }

  /**
   * Get session state from the storage.
   * @internal
   */
  protected async initialSessionState(): Promise<Session> {
    const storedAccess = await this._readNamespaced("access", {
      sameSite: "lax",
      httpOnly: false,
      path: "/",
    });
    const storedRefresh =
      (await this._readNamespaced("refresh", {
        sameSite: "lax",
        httpOnly: !isBrowser() ? true : false,
        path: "/",
      })) ?? undefined;

    // SEC-123: a token another app issued is no session of this app (a
    // cookie store shared by sibling apps on one domain): signed out.
    const access = isTokenForAnotherApp(storedAccess, this.appId) ? null : storedAccess;
    const refresh = isTokenForAnotherApp(storedRefresh, this.appId) ? undefined : storedRefresh;

    const decodedAccess = access ? decodeAccessToken(access) : undefined;
    const decodedRefresh = refresh ? decodeRefreshToken(refresh) : undefined;

    const isAuthenticated = !!access && !!decodedAccess;

    if (!isAuthenticated) {
      return {
        access: null,
        accessExpiresAt: null,
        refresh,
        refreshExpiresAt: decodedRefresh?.expiresAt,
        status: "unauthenticated",
      };
    }

    return {
      access,
      accessExpiresAt: decodedAccess.expiresAt,
      refresh,
      refreshExpiresAt: decodedRefresh?.expiresAt,
      status: "authenticated",
    };
  }

  /**
   * Refetch session.
   */
  async refetchSession() {
    let session: Session | null = null;

    if (this._refreshDeferred?.promise) {
      session = (await this._refreshDeferred.promise).data;
    }

    if (!session) {
      session = await this.initialSessionState();
    }

    return this._refetchSession(session);
  }

  /**
   * @param session {Session}
   * @internal
   * @see {@link refetchSession}
   */
  private async _refetchSession(session: Session, emitEvent = true) {
    const { data: authData, error: getAuthTokenError } =
      await this._getAuthToken(session);

    if (getAuthTokenError) {
      return { data: { session, user: null }, error: getAuthTokenError };
    }

    const { data, error: getUserError } = await this.getCurrentUser(
      authData.access
    );

    if (getUserError) {
      return this._handleGetCurrentUserError(getUserError);
    }

    if (emitEvent) {
      this.emitAuthChangeEvent(
        AUTH_CHANGE_EVENTS.SESSION_REFETCH,
        session,
        data.user
      );
    }

    return {
      data: { session, user: data.user },
      error: null,
    };
  }

  /**
   * Refresh and save new auth token with current session.
   */
  async refreshSession() {
    const session = await this.initialSessionState();

    const { data: refreshedSession, error: refreshError } = await this._refresh(
      session
    );

    if (refreshError) {
      return this._handleRefreshError(refreshError);
    }

    return { data: refreshedSession, error: null };
  }

  /**
   * Set session to the storage. If persistence is not disabled
   * session will remain between hard refreshes.
   * @param payload - {ScuteTokenPayload}
   */
  protected async setSession(payload: Partial<ScuteTokenPayload>) {
    const decodedAccess = payload.access
      ? decodeAccessToken(payload.access)
      : null;

    if (
      !payload ||
      !payload.access ||
      !decodedAccess ||
      // SEC-123: a session of another app is not kept as this app's.
      isTokenForAnotherApp(payload.access, this.appId)
    ) {
      await this.removeSession();

      return unAuthenticatedState();
    }

    this._sessionEndReason = null;

    if (this.refreshProxyCallback) {
      // server must not send this in proxy mode
      // for maximum security
      payload.refresh = undefined;
    }

    const decodedRefresh = payload.refresh
      ? decodeRefreshToken(payload.refresh)
      : undefined;

    const session: Session = {
      access: payload.access,
      accessExpiresAt: decodedAccess.expiresAt,
      refresh: payload.refresh ?? undefined,
      refreshExpiresAt: decodedRefresh?.expiresAt,
      status: "authenticated",
    };

    await this._saveSession(session);

    return session;
  }

  /**
   * Save session to the storage.
   * @param state {AuthenticatedSession}
   * @internal
   * @see {@link setSession}
   */
  private async _saveSession(state: AuthenticatedSession): Promise<void> {
    const browser = isBrowser();

    const { access, accessExpiresAt, refresh, refreshExpiresAt } = state;

    if (access) {
      await this._writeNamespaced("access", access, {
        expires: accessExpiresAt,
        sameSite: "lax",
        httpOnly: false,
        path: "/",
      });
    }

    if (refresh) {
      await this._writeNamespaced("refresh", refresh, {
        expires: refreshExpiresAt,
        sameSite: "lax",
        httpOnly: !browser ? true : false,
        path: "/",
      });
    }
  }

  /**
   * Remove session from the storage.
   */
  protected async removeSession(): Promise<void> {
    const browser = isBrowser();

    await this._removeNamespaced("access", {
      httpOnly: false,
      sameSite: "lax",
      path: "/",
    });

    await this._removeNamespaced("refresh", {
      httpOnly: !browser ? true : false,
      sameSite: "lax",
      path: "/",
    });
  }

  /**
   * SEC-97: drop the support person's own session that was kept aside while
   * signed in as a user (`sct_impersonator__<appId>`), and end it on the
   * server. For a sign-out or an ended session; stopImpersonating() is the
   * only path that brings it back. Never throws.
   * @internal
   */
  protected async _discardImpersonator(): Promise<void> {
    const key = this._scopedKey("impersonator");
    let raw: string | null = null;
    try {
      raw = await this.scuteStorage.getItem(key);
      if (!raw) return;
      await this.scuteStorage.removeItem(key, {
        sameSite: "lax",
        httpOnly: !isBrowser(),
        path: "/",
      } as any);
    } catch {
      return;
    }

    try {
      const kept = JSON.parse(raw) as { access?: string | null; refresh?: string | null } | null;
      let access = kept?.access ?? null;
      const decoded = access ? decodeAccessToken(access) : null;
      if ((!decoded || decoded.expiresAt.getTime() <= Date.now()) && kept?.refresh) {
        // The kept access token ran out: a fresh one to end the session with.
        const { data } = isBrowser()
          ? await this._refreshRequest(kept.refresh)
          : await this.admin.refresh(kept.refresh);
        access = data?.access ?? null;
      } else if (!decoded) {
        access = null;
      }
      if (access) {
        await this.admin.signOut(access);
      }
    } catch {
      /* the key is gone; ending it on the server is best effort */
    }
  }

  /**
   * Expire the current sesion.
   * @internal
   */
  private async _expireSession(): Promise<Session> {
    if (this._expireSessionDeferred) {
      return this._expireSessionDeferred.promise;
    }

    const deferred = (this._expireSessionDeferred = new Deferred());
    return settleSingleFlight(
      deferred,
      async () => {
        const unauthenticatedSession = unAuthenticatedState();
        this.emitAuthChangeEvent(
          AUTH_CHANGE_EVENTS.SESSION_EXPIRED,
          unauthenticatedSession
        );

        await this.removeSession();
        await this._discardImpersonator();

        return unauthenticatedSession;
      },
      () => {
        this._expireSessionDeferred = null;
      }
    );
  }

  /**
   * Sign out.
   * @internal
   * @see {@link ScuteClient.signOut}
   */
  protected async _signOut(accessToken?: string | null): Promise<boolean> {
    await this.removeSession();

    if (accessToken) {
      const { error: signOutError } = await this.admin.signOut(accessToken);

      if (signOutError) {
        return false;
      }
    }

    return true;
  }

  /**
   * Set refresh proxy callback. This is useful when you do not want
   * to pass the refresh token to the client.
   *
   * Send request to your backend server to refresh session with secret key
   * in callback function.
   *
   * * Needs backend server
   * @param callback - Callback function to
   */
  async setRefreshProxyCallback(
    callback: NonNullable<ScuteSession["refreshProxyCallback"]>
  ): Promise<void> {
    this.refreshProxyCallback = async () => {
      try {
        return await callback();
      } catch {
        return;
      }
    };
  }

  /**
   * Get access token from the current session.
   *
   * @param session {Session}
   * @internal
   *
   * @see {@link ScuteClient.getAuthToken}
   */
  protected async _getAuthToken(session: Session) {
    if (!session.access || expiresWithinMargin(session, 0)) {
      return { data: null, error: new InvalidAuthTokenError() };
    }

    return { data: { access: session.access }, error: null };
  }

  /**
   * The stored access token, refreshed first (like getSession) when it
   * expires within the margin. Never returns an expired token.
   * @internal
   */
  protected async _currentAuthToken() {
    let session = await this.initialSessionState();
    if (session.access && expiresWithinMargin(session)) {
      const { data } = await this._getSession();
      session = data.session ?? unAuthenticatedState();
    }
    return this._getAuthToken(session);
  }

  /**
   * Start auto refresh interval in the background. The session is checked
   * every few seconds.
   */
  async startAutoRefresh(): Promise<void> {
    this._removeVisibilityChangedCallback();
    await this._startAutoRefresh();
  }

  /**
   * Stop auto refresh interval in the background (if any).
   */
  async stopAutoRefresh(): Promise<void> {
    this._removeVisibilityChangedCallback();
    await this._stopAutoRefresh();
  }

  /**
   * @internal
   * @see {@link startAutoRefresh}
   */
  private async _startAutoRefresh(): Promise<void> {
    if (this.autoRefreshTicker) {
      await this._stopAutoRefresh();
    }

    this.autoRefreshTicker = setInterval(
      () => this._autoRefreshTokenTick(),
      AUTO_REFRESH_TICK_DURATION
    );

    // running next tick to prevent recursive
    setTimeout(async () => {
      await this._initialize();
      await this._autoRefreshTokenTick();
    }, 0);

    this.debug("#_startAutoRefresh", "start", "auto refresh");
  }

  /**
   * @internal
   * @see {@link stopAutoRefresh}
   */
  private async _stopAutoRefresh(): Promise<void> {
    const ticker = this.autoRefreshTicker;
    this.autoRefreshTicker = null;

    if (ticker) {
      clearInterval(ticker);
    }

    this.debug("#_stopAutoRefresh", "stop", "auto refresh");
  }

  /**
   * Runs the auto refresh token tick.
   */
  private async _autoRefreshTokenTick(): Promise<void> {
    this.debug("#_autoRefreshTokenTick", "start");

    const now = new Date();
    const session = await this.initialSessionState();

    if (session.access || session.refresh || this.refreshProxyCallback) {
      // session will expire in this many ticks (or has already expired if <= 0)
      const expiresInTicks = session.access
        ? Math.floor(
            (session.accessExpiresAt.getTime() - now.getTime()) /
              AUTO_REFRESH_TICK_DURATION
          )
        : 0;

      if (expiresInTicks <= AUTO_REFRESH_TICK_THRESHOLD) {
        const { error: refreshError } = await this._refresh(session);

        this.debug(
          "#_autoRefreshTokenTick",
          "end with",
          !refreshError ? "success" : "refresh error"
        );

        if (refreshError) {
          await this._handleRefreshError(refreshError);
        }
      } else {
        this.debug("#_autoRefreshTokenTick", "end with", "noop");
      }
    } else {
      this.debug("#_autoRefreshTokenTick", "end with", "noop");
    }
  }

  /**
   * @internal
   * @see {@link __refresh}
   */
  private async _refresh(...params: Parameters<typeof this.__refresh>) {
    // refreshing is already in progress
    if (this._refreshDeferred) {
      return this._refreshDeferred.promise;
    }

    const deferred = (this._refreshDeferred = new Deferred());
    return settleSingleFlight(
      deferred,
      () => this.__refresh(...params),
      () => {
        this._refreshDeferred = null;
      }
    );
  }

  /**
   * @param session {Session}
   * @internal
   * @see {@link refreshSession}
   */
  private async __refresh(session: Session) {
    if (!isBrowser()) {
      if (session.access || session.refresh) {
        const { data: tokenPayload, error: refreshError } = session.refresh
          ? await this.admin.refresh(session.refresh)
          : await this.admin.refreshWithAccess(session.access!);

        if (refreshError) {
          return { data: null, error: refreshError };
        }

        // Persist first, so listeners of TOKEN_REFRESHED read the new tokens.
        session = await this.setSession(tokenPayload);
        this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.TOKEN_REFRESHED, session);
      }
    } else {
      if (!session.refresh && this.refreshProxyCallback) {
        this.debug(
          "#__refresh",
          "refreshProxyCallback detected",
          "trying to get data"
        );

        /** @see {@link setRefreshProxyCallback} */
        const payload = await this.refreshProxyCallback();

        if (payload && "access" in payload && payload.access) {
          session = await this.setSession(payload);
          this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.TOKEN_REFRESHED, session);
        }
      } else if (session.refresh) {
        const { data: tokenPayload, error: refreshError } =
          await this._refreshRequest(session.refresh);

        if (refreshError) {
          return { data: null, error: refreshError };
        }

        session = await this.setSession(tokenPayload);
        this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.TOKEN_REFRESHED, session);
      } else {
        // Nothing to refresh with: the session ends here, and listeners
        // hear about it.
        const ended = unAuthenticatedState();
        this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.SIGNED_OUT, ended);
        await this._signOut(session.access);
        // A session as a user ends here too (it has no refresh token): the
        // support person's own session kept aside does not outlive it.
        await this._discardImpersonator();
        session = ended;
      }
    }

    return { data: session, error: null };
  }

  /**
   * Whether `error` means the server rejected the session (vs a transient
   * failure).
   * @internal
   */
  protected _isSessionRejected(error: unknown) {
    return isSessionRejected(error);
  }

  /**
   * Handle refetch session (getCurrentUser) error
   * @internal
   */
  private async _handleGetCurrentUserError(error: ScuteError) {
    // Only a rejected token ends the session; a transient failure keeps the
    // stored tokens and just reports the error.
    const session = isSessionRejected(error)
      ? await this._expireSession()
      : unAuthenticatedState();

    return {
      data: { session, user: null },
      error,
    };
  }

  /**
   * Handle refresh session error
   * @internal
   */
  private async _handleRefreshError(error: ScuteError) {
    // Only a rejected refresh ends the session. Network errors and 5xx keep
    // the stored tokens so the next refresh (or tick) can recover.
    if (isSessionRejected(error)) {
      // D14: the app's idle timeout ended it; say why with the expiry.
      this._sessionEndReason = errorCodeOf(error) === "session_idle" ? "session_idle" : null;
      await this._expireSession();
    }

    return {
      data: null,
      error,
    };
  }

  /**
   * Register callback for `visibilitychange` browser event.
   * * (browser-only)
   */
  protected async registerVisibilityChange(): Promise<void> {
    if (!isBrowser()) {
      return;
    }

    this.visibilityChangedCallback = () => this._onVisibilityChanged(false);

    window?.addEventListener(
      "visibilitychange",
      this.visibilityChangedCallback
    );

    await this._onVisibilityChanged(true); // initial call
  }

  /**
   * Register refetch interval
   * * (browser-only)
   */
  protected async registerRefetchInterval(): Promise<void> {
    if (this.config.refetchInverval) {
      setInterval(async () => {
        const session = await this.initialSessionState();
        if (
          session.access &&
          document.visibilityState === "visible" &&
          window.navigator.onLine
        ) {
          await this.refetchSession();
        }
      }, this.config.refetchInverval * 1000);
    }
  }

  /**
   * Removes any registered visibilitychange callback.
   *
   * @see {@link startAutoRefresh}
   * @see {@link stopAutoRefresh}
   */
  private _removeVisibilityChangedCallback(): void {
    const callback = this.visibilityChangedCallback;
    this.visibilityChangedCallback = null;

    if (callback && isBrowser() && window?.removeEventListener) {
      window.removeEventListener("visibilitychange", callback);
    }
  }

  /**
   * Callback registered with `window.addEventListener('visibilitychange')`.
   */
  private async _onVisibilityChanged(isInitial: boolean): Promise<void> {
    if (!this.config.autoRefreshToken) {
      return;
    }

    if (document.visibilityState === "visible") {
      this.debug("visibility changed to", "visible");

      // in browser environments the refresh token ticker runs only on focused tabs
      // which prevents race conditions
      await this._startAutoRefresh();

      if (!isInitial && this.config.refetchOnWindowFocus) {
        // refetch session on `visibilitychange`
        setTimeout(async () => {
          await this.refetchSession();
        }, 0);
      }
    } else if (document.visibilityState === "hidden") {
      this.debug("visibility changed to", "hidden");
      await this._stopAutoRefresh();
    }
  }

  /**
   * Get remembered (last logged) identifier.
   */
  async getRememberedIdentifier(): Promise<ScuteIdentifier | null> {
    return this._readNamespaced("lastLogin", {
      sameSite: "strict",
      path: "/",
    });
  }

  /**
   * Clear remembered (last logged) identifier.
   */
  async clearRememberedIdentifier(): Promise<void> {
    await this._removeNamespaced("lastLogin", {
      expires: new Date(new Date().getTime() + 400 * 24 * 60 * 60 * 1000), // 400 days (max) from now
      sameSite: "strict",
      path: "/",
    });
  }

  /**
   * @param identifier {ScuteIdentifier}
   * @internal
   */
  protected async setRememberedIdentifier(
    identifier: ScuteIdentifier
  ): Promise<void> {
    await this._writeNamespaced("lastLogin", identifier, {
      expires: new Date(new Date().getTime() + 400 * 24 * 60 * 60 * 1000), // 400 days (max) from now
      sameSite: "strict",
      path: "/",
    });
  }

  /**
   * Get credential store for new device checks.
   * @internal
   */
  private async _getCredentialStore(): Promise<
    Record<UniqueIdentifier, string[]>
  > {
    // Namespaced read first (preferred); legacy read-through via the helper.
    let credData = await this._readNamespaced("cred", {
      sameSite: "strict",
      path: "/",
    });

    const localStorage = getLocalStorage();
    if (!credData && localStorage) {
      // localStorage direct read: try namespaced, then legacy (for cookieless
      // storage adapters that don't see localStorage at all).
      credData =
        localStorage.getItem(this._scopedKey("cred")) ??
        localStorage.getItem(legacyKey("cred"));
    }

    try {
      return credData ? JSON.parse(credData) : {};
    } catch {
      return {};
    }
  }

  /**
   * Save credential store value string
   * @param value Store value string
   * @internal
   */
  private async _saveCredentialStore(value: string): Promise<void> {
    const localStorage = getLocalStorage();
    if (localStorage) {
      // localStorage fallback path — always namespaced.
      localStorage.setItem(this._scopedKey("cred"), value);
    }

    await this._writeNamespaced("cred", value, {
      expires: new Date(new Date().getTime() + 400 * 24 * 60 * 60 * 1000), // 400 days (max) from now
      sameSite: "strict",
      path: "/",
    });
  }

  /**
   * Get all stored credential ids as array.
   * @param userId {UniqueIdentifier}
   * @internal
   */
  protected async getCredentialIds(
    userId: UniqueIdentifier
  ): Promise<string[]> {
    const store = await this._getCredentialStore();

    return this._getCredentialIds(store, userId);
  }

  /**
   *
   * @internal
   * @see {@link getCredentialIds}
   */
  private _getCredentialIds(
    store: Awaited<ReturnType<ScuteClient["_getCredentialStore"]>>,
    userId: UniqueIdentifier
  ) {
    const userIdStore = store[userId];

    if (!userIdStore) {
      return [];
    }

    return Array.isArray(userIdStore) ? userIdStore : [userIdStore];
  }

  /**
   * Store credential id.
   * @param userId {UniqueIdentifier}
   * @param credentialId {UniqueIdentifier}
   * @internal
   */
  protected async storeCredentialId(
    userId: UniqueIdentifier,
    credentialId: UniqueIdentifier
  ): Promise<void> {
    const store = await this._getCredentialStore();

    const value = JSON.stringify({
      ...store,
      [userId]: Array.from(
        new Set(
          [...this._getCredentialIds(store, userId), credentialId].filter(
            Boolean
          )
        )
      ),
    });

    return this._saveCredentialStore(value);
  }

  /**
   * Delete credential id.
   * @param userId {UniqueIdentifier}
   * @param credentialId {UniqueIdentifier}
   * @internal
   */
  protected async deleteCredentialId(
    userId: UniqueIdentifier,
    credentialId: UniqueIdentifier
  ): Promise<void> {
    const store = await this._getCredentialStore();

    const value = JSON.stringify({
      ...store,
      [userId]: Array.from(
        new Set(
          [...this._getCredentialIds(store, userId), credentialId].filter(
            (item) => Boolean(item) && item !== credentialId
          )
        )
      ),
    });

    return this._saveCredentialStore(value);
  }
}

/**
 * Whether the server definitively rejected the session's token: 401 (the
 * token is invalid, expired or revoked; `getCurrentUser` maps it to
 * InvalidAuthTokenError) or 403 (the token is not allowed for this app).
 * Network errors (no status), 5xx and other statuses are treated as
 * transient and never clear the stored session.
 */
const isSessionRejected = (error: unknown) =>
  error instanceof InvalidAuthTokenError ||
  (error instanceof BaseHttpError &&
    (error.code === 401 ||
      (error.code === 403 && !NETWORK_REFUSALS.includes(errorCodeOf(error) ?? ""))));

/**
 * 403s that refuse the network the request came from, not the session
 * (D11: the workspace's IP or country rules, checked on every refresh).
 * The session stays: the same tokens work again from an allowed network.
 */
const NETWORK_REFUSALS: readonly string[] = ["ip_blocked", "country_blocked"];

/** The API's `error_code` on a failed request, if any. */
const errorCodeOf = (error: unknown): string | null => {
  const code = (error as BaseHttpError | null)?.json?.error_code;
  return typeof code === "string" ? code : null;
};

/** Why a session ended on its own (`sessionEndReason`). */
export type SessionEndReason = "session_idle";

/**
 * Runs `task` for a single-flight guard: settles `deferred` with the outcome
 * (so callers that joined the in-flight call get the same result or error)
 * and always runs `release`, so a throw cannot leave the guard set.
 */
const settleSingleFlight = async <T>(
  deferred: Deferred<T>,
  task: () => Promise<T>,
  release: () => void
): Promise<T> => {
  // Joiners observe a rejection through `deferred.promise`; this handler only
  // keeps an unjoined rejection from being reported as unhandled.
  deferred.promise.catch(() => {});
  try {
    const result = await task();
    deferred.resolve(result);
    return result;
  } catch (error) {
    deferred.reject(error as Error);
    throw error;
  } finally {
    release();
  }
};

const unAuthenticatedState = (): Session => {
  return {
    access: null,
    accessExpiresAt: null,
    refresh: null,
    refreshExpiresAt: null,
    status: "unauthenticated",
  };
};

const loadingState = (): Session => {
  return {
    access: null,
    accessExpiresAt: null,
    refresh: null,
    refreshExpiresAt: null,
    status: "loading",
  };
};

export const sessionUnAuthenticatedState = unAuthenticatedState;
export const sessionLoadingState = loadingState;
