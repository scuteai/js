import mitt, { type Emitter, type Handler } from "mitt";

import ScuteAdminApi from "./ScuteAdminApi";
import ScuteVerifyApi from "./ScuteVerifyApi";
import ScuteAuthzApi from "./ScuteAuthzApi";
import { ScuteBaseHttp } from "./lib/ScuteBaseHttp";
import { ScuteSession, sessionUnAuthenticatedState } from "./lib/ScuteSession";
import {
  ScuteCookieStorage,
  createMemoryStorage,
  ScuteStorage,
} from "./lib/ScuteStorage";

import {
  type AuthChangeEvent,
  AUTH_CHANGE_EVENTS,
  type InternalEvent,
  INTERNAL_EVENTS,
  SESSION_EVENTS,
  SCUTE_MAGIC_PARAM,
  SCUTE_SKIP_PARAM,
  SCUTE_OAUTH_PKCE_PARAM,
  SCUTE_IMPERSONATION_HANDOFF_PARAM,
} from "./lib/constants";
import { scopedChannel } from "./lib/storage-keys";
import { SCUTE_SETUP_TOKEN_HEADER } from "./lib/constants";

import {
  accessTokenHeader,
  decodeAccessToken,
  decodeImpersonation,
  decodeMagicLinkToken,
  Deferred,
  getLocalStorage,
  getMagicLinkTokenPayloadFromUser,
  httpUrlOrUndefined,
  isBrowser,
  isMaybePhoneNumber,
  isTokenForAnotherApp,
  isWebauthnSupported,
  refreshTokenHeaders,
} from "./lib/helpers";

import Mixin from "./lib/mixin";
import webauthn from "./lib/webauthn";

import {
  IdentifierAlreadyExistsError,
  IdentifierNotRecognizedError,
  identifyAuthenticationError,
  identifyRegistrationError,
  InvalidMagicLinkError,
  MagicLinkWindowClosedError,
  LoginRequiredError,
  InvalidAuthTokenError,
  NewDeviceError,
  ScuteError,
  TechnicalError,
  UnknownSignInError,
  BaseHttpError,
  PasskeysUnavailableError,
  passkeysAvailable,
} from "./lib/errors";

import { version } from "./lib/version";

import type {
  _ScuteAccessPayload,
  _ScuteRefreshPayload,
} from "./lib/types/internal";

import type { AuthenticatedSession, Session } from "./lib/types/session";
import type { UniqueIdentifier } from "./lib/types/general";

import type {
  ScuteClientConfig,
  ScuteClientPreferences,
} from "./lib/types/config";

import type {
  ScuteAppData,
  ScuteUserSession,
  ScuteIdentifier,
  ScuteImpersonation,
  ScuteImpersonationTokens,
  ScuteTrustedDevice,
  ScuteTrustedDevices,
  ScuteMagicLinkIdResponse,
  ScuteSignInOptions,
  ScuteSignInOrUpOptions,
  ScuteSignUpOptions,
  ScuteTokenPayload,
  ScuteUser,
  ScuteUserData,
  UserMeta,
  ScuteOtpResponse,
  ScuteChallengeResponse,
  ScuteMfaRequiredResponse,
  ScuteMfaEntraPushState,
  ScuteSignInVerification,
  ScuteVerificationRequiredResponse,
  ScuteSignInVerificationRequired,
  ScuteSsoDiscovery,
  ScuteContactVerificationRequiredResponse,
  ScuteChallengeLinkCompletedResponse,
  ScuteMfaEnrollment,
  ScuteMfaSetupMethod,
  ScuteSignInStep,
  ScuteMfaEnrollmentSuggestion,
  ScuteMfaStatus,
  ScuteTermsAcceptanceRequiredResponse,
  ScuteConsentPurposeAnswers,
  ScuteConsentState,
  ScuteConsentUpdate,
  ScuteDataExport,
  ScuteDataErasure,
} from "./lib/types/scute";

const DEFAULT_PREFERENCES = {
  persistSession: true,
  autoRefreshToken: true,
  refetchOnWindowFocus: true,
  refetchInverval: 300, // in seconds
  fingerprinting: true,
} as const satisfies ScuteClientPreferences;

class ScuteClient extends Mixin(ScuteBaseHttp, ScuteSession) {
  // Made public so the @scute/nextjs-handlers layer can suffix CSRF cookies
  // with the appId — see csrfCookieKey() in constants.ts. Two Scute apps on
  // the same host used to share a single `X-CSRF-Token` cookie, which is the
  // same cross-app collision the session storage already avoids via scopedKey.
  public readonly appId: ScuteClientConfig["appId"];
  protected appData!: ScuteAppData;

  protected readonly config: {
    persistSession: ScuteClientPreferences["persistSession"];
    autoRefreshToken: boolean;
    refetchOnWindowFocus: ScuteClientPreferences["refetchOnWindowFocus"];
    refetchInverval: ScuteClientPreferences["refetchInverval"];
  };

  protected readonly baseOAuthURL: string;
  protected readonly baseSamlLoginURL: string;
  readonly baseUrl: string;

  readonly admin: ScuteAdminApi;
  readonly verifications: ScuteVerifyApi;
  /** Permission checks for the signed-in user (can, canMany, permissions). */
  readonly authz: ScuteAuthzApi;

  protected readonly scuteStorage: ScuteStorage | ScuteCookieStorage;
  protected readonly emitter: Emitter<InternalEvent>;
  protected readonly channel: BroadcastChannel | null = null;

  // Per-appId instance counting. Two clients with DIFFERENT appIds is the
  // legitimate multi-app coexistence case — no warning. Two clients with the
  // SAME appId is the bug we still want to surface (HMR aside).
  private static instancesPerApp = new Map<string, number>();
  private instanceID = 0;
  protected logDebugMessages = false;

  protected initializeDeferred: Deferred<{ error: ScuteError | null }> | null =
    null;
  /** In-flight /current_user requests, keyed by access token. */
  protected getCurrentUserInFlight = new Map<
    string,
    ReturnType<ScuteClient["_getCurrentUser"]>
  >();

  constructor(config: ScuteClientConfig) {
    const baseUrl = config.baseUrl || "https://api.scute.io";
    const appId = config.appId;
    const errorReporting = config.errorReporting;

    if (!appId) {
      throw new ScuteError({
        message: "Scute appId is required!",
      });
    }

    const browser = isBrowser();

    const endpointPrefix = `/v1/auth/${appId}`;
    super(errorReporting, `${baseUrl}${endpointPrefix}`, {
      credentials: "include",
    });

    this.baseUrl = baseUrl;

    if (browser) {
      // String-keyed so number-typed UniqueIdentifiers coalesce cleanly.
      const appIdKey = String(appId);
      const priorCount = ScuteClient.instancesPerApp.get(appIdKey) ?? 0;
      this.instanceID = priorCount;
      ScuteClient.instancesPerApp.set(appIdKey, priorCount + 1);

      if (this.instanceID > 0) {
        console.warn(
          `Multiple ScuteClient instances detected for appId "${appIdKey}" in the same browser context. This is usually a hot-reload artefact or a duplicated provider; it can produce inconsistent session state and is worth avoiding.`
        );
      }
    }

    this.logDebugMessages = config.debug === true;

    this.appId = appId;

    this.config = {
      persistSession:
        config.preferences?.persistSession ??
        DEFAULT_PREFERENCES.persistSession,
      autoRefreshToken:
        config.preferences?.autoRefreshToken ??
        DEFAULT_PREFERENCES.autoRefreshToken,
      refetchOnWindowFocus: config.preferences?.refetchOnWindowFocus !== false,
      refetchInverval:
        config.preferences?.refetchInverval ??
        DEFAULT_PREFERENCES.refetchInverval,
    };

    const localStorage = browser ? getLocalStorage() : null;

    this.scuteStorage = !this.config.persistSession
      ? // memory (per client)
        createMemoryStorage()
      : config.preferences?.sessionStorageAdapter
      ? // adapter
        config.preferences.sessionStorageAdapter
      : localStorage
      ? // browser (localstorage)
        localStorage
      : // fallback (memory, per client; also used when localStorage is blocked)
        createMemoryStorage();

    this.admin = new ScuteAdminApi({
      appId,
      baseUrl,
      secretKey: config.secretKey,
      clientIp: config.clientIp,
      errorReporting,
    });

    this.verifications = new ScuteVerifyApi({
      appId,
      baseUrl,
      errorReporting,
      getAccessToken: async () => {
        const { data } = await this.getAuthToken();
        return data?.access ?? null;
      },
    });

    this.authz = new ScuteAuthzApi({
      appId,
      baseUrl,
      errorReporting,
      getAccessToken: async () => {
        const { data } = await this.getAuthToken();
        return data?.access ?? null;
      },
    });

    this.baseOAuthURL = `${baseUrl}${endpointPrefix}/oauth/authorize?provider=`;

    // SP-initiated SAML login. Server 302s to the IdP with a signed
    // AuthnRequest; no assertion is ever handled client-side.
    this.baseSamlLoginURL = `${baseUrl}${endpointPrefix}/saml/login`;

    this.emitter = mitt<InternalEvent>();

    if (browser) {
      this.channel = new BroadcastChannel(scopedChannel(appId));
      const fingerprinting =
        config.preferences?.fingerprinting ??
        DEFAULT_PREFERENCES.fingerprinting;

      if (fingerprinting) {
        // The device fingerprint goes on every request that changes
        // something. It loads in the background; a request sent before it is
        // ready waits for it (FINGERPRINT_WAIT_MS at most), so the first one
        // (a sign-in link opened right as the page loads) carries it too.
        let visitorId: string | null = null;
        const loaded = new Promise<void>((resolve) => {
          setTimeout(() => {
            import("@fingerprintjs/fingerprintjs")
              .then(async ({ load }) => {
                const fp = await load();
                visitorId = (await fp.get()).visitorId;
              })
              .catch(() => {})
              .finally(resolve);
          }, 0);
        });
        const ready = Promise.race([
          loaded,
          new Promise<void>((resolve) => setTimeout(resolve, FINGERPRINT_WAIT_MS)),
        ]);

        this.wretcher._middlewares.push((next) => async (url, opts) => {
          const options: RequestInit = opts;

          if (
            !options.method ||
            options.method === "GET" ||
            options.method === "get"
          ) {
            return next(url, opts);
          }

          if (!visitorId) await ready;
          if (visitorId) {
            options.headers = new Headers(options.headers);
            options.headers.set("X-Fingerprint", visitorId);
          }

          return next(url, opts);
        });
      }
    }

    config.onBeforeInitialize?.bind(this)();
    this._initialize();
  }

  /**
   * Initializes the client SDK (making sure it is initialized only once).
   * @internal
   */
  protected async _initialize() {
    if (this.initializeDeferred) {
      return this.initializeDeferred.promise;
    }

    this.debug("#_initialize", "start");
    const deferred = (this.initializeDeferred = new Deferred());

    try {
      const { error: appDataError } = await this._initializeAppData();
      if (!appDataError) {
        if (isBrowser()) {
          if (this.config.persistSession) {
            // only when persisting the session and running in the browser
            this._setupSessionBroadcast();
          }

          // The app can turn auto refresh off, never on against the
          // client's own autoRefreshToken: false.
          this.config.autoRefreshToken =
            this.config.autoRefreshToken !== false && this.appData.auto_refresh !== false;

          await this.registerVisibilityChange();
          await this.registerRefetchInterval();
        }
      }

      deferred.resolve({ error: appDataError });
      // A failed app data load (a transient API error) is not memoized: the
      // next call tries again instead of failing until the client is recreated.
      if (appDataError && this.initializeDeferred === deferred) this.initializeDeferred = null;
    } catch {
      deferred.reject();
      if (this.initializeDeferred === deferred) this.initializeDeferred = null;
    }

    this.debug("#_initialize", "end");
    return deferred.promise;
  }

  protected debug(...args: any[]) {
    const instanceStr =
      isBrowser() && this.instanceID > 0 ? `@${this.instanceID}` : "";

    if (this.logDebugMessages) {
      console.debug(
        `ScuteClient${instanceStr} (${version}) ${new Date().toISOString()}`,
        ...args
      );
    }
  }

  /**
   * Get app config data.
   * `fresh` needs to be set to `true` to get the latest data from the server.
   *
   * @param fresh - fetch new data from the server instead cached
   */
  async getAppData(fresh = false) {
    const { error } = await this._initializeAppData(fresh);

    if (error) {
      return { data: null, error };
    }

    return { data: this.appData, error: null };
  }

  /**
   * Check if the user has mandatory metafields to fill.
   *
   * @param user_id - UniqueIdentifier of the user
   */

  async getUserMetafieldState(user_id: UniqueIdentifier) {
    return await this.get<{ meta: boolean }>(
      `/users/metafields?user_id=${encodeURIComponent(user_id)}`
    );
  }

  /**
   * @param fresh - fetch new data from the server
   * @internal
   * @see {@link getAppData}
   */
  private async _initializeAppData(fresh = false) {
    if (fresh || !this.appData) {
      const { data: appData, error } = await this.admin.getAppData();
      if (error) {
        return { error };
      } else {
        this.appData = appData;
      }
    }

    return { error: null };
  }

  /**
   * Sign in with an OAuth provider.
   * @param provider - OAuth provider name
   */
  signInWithOAuthProvider(provider: string) {
    window.location.href = this.getOAuthUrl(provider);
  }

  /**
   * Get the OAuth URL for a provider.
   * @param provider - OAuth provider name
   */
  getOAuthUrl(provider: string) {
    return `${this.baseOAuthURL}${encodeURIComponent(provider)}`;
  }

  /**
   * Start SP-initiated SAML login by redirecting the browser to the
   * workspace SP-initiate endpoint. Login completes via the existing
   * magic-link status poll (same handoff as signInWithOAuthProvider).
   * @param relayState - Deprecated and ignored by the v2 API; see
   *   {@link getSamlLoginUrl}.
   */
  signInWithSAML(relayState?: string) {
    window.location.href = this.getSamlLoginUrl(relayState);
  }

  /**
   * Build the SP-initiated SAML login URL for this app.
   * @param relayState - Deprecated and ignored by the v2 API: after the IdP,
   *   the user always lands on the app's configured login URL (carried in a
   *   server-signed RelayState). Kept only so existing calls keep compiling.
   */
  getSamlLoginUrl(relayState?: string) {
    const url = new URL(this.baseSamlLoginURL);
    if (relayState) url.searchParams.set("relay_state", relayState);
    return url.toString();
  }

  /**
   * Home-realm discovery for an email domain (SAML SSO). Resolves whether
   * SSO is available/enforced for the email's domain and the app-scoped
   * SP-initiate URL to redirect to. The discovery endpoint is public and
   * returns a uniform miss for unknown, unverified, or disabled domains, so
   * any non-200 resolves to null rather than throwing.
   * @param email - email address to resolve
   */
  async discoverSSO(email: string): Promise<ScuteSsoDiscovery | null> {
    const { data, error } = await this.admin.discoverSSO(email);

    if (error || !data) {
      return null;
    }

    // The login URL is meant to be navigated to; anything but http(s) is
    // treated as a miss.
    if (!httpUrlOrUndefined(data.saml_login_url)) {
      return null;
    }

    return data;
  }

  /**
   * Initializes broadcast channel for other tabs listening.
   * @internal
   */
  private _setupSessionBroadcast() {
    if (!this.channel) return;

    this.emitter.on(
      INTERNAL_EVENTS.AUTH_STATE_CHANGED,
      (payload) =>
        // prevent infinite loop
        !payload._broadcasted &&
        this.channel!.postMessage({
          type: INTERNAL_EVENTS.AUTH_STATE_CHANGED,
          payload,
        })
    );

    this.channel.onmessage = (msg) => {
      if (msg.data?.type === INTERNAL_EVENTS.AUTH_STATE_CHANGED) {
        // Only the event name is trusted from another tab. The session and
        // user are read again here (storage + server check), never taken
        // from the message.
        this.emitter.emit(INTERNAL_EVENTS.AUTH_STATE_CHANGED, {
          event: msg.data.payload?.event,
          // prevent infinite loop
          _broadcasted: true,
        });
      }
    };
  }

  /**
   * Receive a notification every time an auth event happens.
   * @param callback - A callback function to be invoked when an auth event happens.
   */
  onAuthStateChange(
    callback: <T extends Session>(
      event: AuthChangeEvent,
      session: T,
      user: T extends AuthenticatedSession ? ScuteUserData : null
    ) => void
  ) {
    const sessionEvents = SESSION_EVENTS;

    let unsubscribed = false;

    const handler: Handler<
      InternalEvent[typeof INTERNAL_EVENTS.AUTH_STATE_CHANGED]
    > = async ({ event, session, user }) => {
      if (unsubscribed) return;

      if (
        sessionEvents.includes(event) &&
        (!session || (session.access !== null && !user))
      ) {
        // if user is passed, this means server check already happened
        // otherwise in specific events, refetch user
        const force =
          !user &&
          (event === AUTH_CHANGE_EVENTS.INITIAL_SESSION ||
            event === AUTH_CHANGE_EVENTS.TOKEN_REFRESHED ||
            event === AUTH_CHANGE_EVENTS.WEBAUTHN_REGISTER_START ||
            event === AUTH_CHANGE_EVENTS.WEBAUTHN_REGISTER_SUCCESS);

        const emitRefetchEvent = !force;

        ({
          data: { session, user },
        } = await this._getSession(force, emitRefetchEvent));
      }

      if (unsubscribed) return;

      callback(event, session ?? sessionUnAuthenticatedState(), user ?? null);
    };

    this.emitter.on(INTERNAL_EVENTS.AUTH_STATE_CHANGED, handler);
    handler({ event: AUTH_CHANGE_EVENTS.INITIAL_SESSION });

    return () => {
      unsubscribed = true;
      this.emitter.off(INTERNAL_EVENTS.AUTH_STATE_CHANGED, handler);
    };
  }

  /**
   * Log in an existing user with an email adress or phone number.
   * Scute will try to sign in with webauthn if not disabled and supported
   * by the browser, otherwise it will continue with fallback method.
   *
   * @param identifier {ScuteIdentifier}
   * @param options {ScuteSignInOptions}
   * @returns Polling data if webauthn is not available else null.
   */
  async signIn(identifier: ScuteIdentifier, options?: ScuteSignInOptions) {
    // Ensure app data is loaded before checking email_auth_type: right after
    // construction it could still be loading. If it can't load, say so
    // instead of guessing the sign-in method.
    const { error: appDataError } = await this._initializeAppData();
    if (appDataError) {
      return { data: null, error: appDataError };
    }

    const { data, error } = await this._identifierExists(identifier);
    if (error) {
      return { data: null, error };
    }

    const user = data.user;
    if (!user) {
      return {
        data: null,
        error: new IdentifierNotRecognizedError(),
      };
    }

    return this._signIn(identifier, user, options);
  }

  /**
   * Log in or create a new user.
   *
   * @param identifier {ScuteIdentifier}
   * @param options {ScuteSignInOrUpOptions}
   * @returns Polling data if webauthn is not available else null.
   * @see {@link signIn}
   * @see {@link signUp}
   */
  async signInOrUp(
    identifier: ScuteIdentifier,
    options?: ScuteSignInOrUpOptions
  ) {
    // Ensure app data is loaded before checking email_auth_type; if it can't
    // load, say so instead of guessing the sign-in method.
    const { error: appDataError } = await this._initializeAppData();
    if (appDataError) {
      return { data: null, error: appDataError };
    }

    const { data, error } = await this._identifierExists(identifier);
    if (error) {
      return { data: null, error };
    }

    const user = data.user;

    return user
      ? this._signIn(identifier, user, options)
      : this._signUp(identifier, options);
  }

  /**
   * Log in.
   * @internal
   * @see {@link signIn}
   */
  private async _signIn(
    identifier: ScuteIdentifier,
    user: ScuteUser,
    options?: ScuteSignInOptions
  ) {
    if (
      options?.webauthn !== "disabled" &&
      // fail closed: only an explicit `true` from the app data enables passkeys
      this.appData?.passkeys_enabled === true &&
      isWebauthnSupported() &&
      user.webauthn_enabled
    ) {
      const verifyResult = await this._signInWithVerifyDevice(
        identifier,
        user.id
      );

      if (verifyResult.error) {
        const verifyError = verifyResult.error;
        this._reportClientError(verifyError, "webauthn");
        if (verifyError instanceof NewDeviceError) {
          if (
            isMaybePhoneNumber(identifier) ||
            this.appData.email_auth_type === "otp"
          ) {
            this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.OTP_NEW_DEVICE_PENDING);
            return this._sendLoginOtp(identifier);
          }

          this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MAGIC_NEW_DEVICE_PENDING);
          return this._sendLoginMagicLink(identifier);
        }

        return { data: null, error: verifyError };
      }

      // MFA or a contact to confirm after WebAuthn: pass through to caller
      if ("data" in verifyResult && verifyResult.data && isSignInStep(verifyResult.data)) {
        return { data: verifyResult.data, error: null };
      }

      return { data: null, error: null };
    }

    if (
      isMaybePhoneNumber(identifier) ||
      this.appData?.email_auth_type === "otp"
    ) {
      return this.sendLoginOtp(identifier);
    }

    return this.sendLoginMagicLink(identifier);
  }

  /**
   * Creates a new user.
   *
   * @param identifier {ScuteIdentifier}
   * @param options {ScuteSignInOptions}
   * @returns Polling data if magic link is usable.
   */
  async signUp(identifier: ScuteIdentifier, options?: ScuteSignUpOptions) {
    await this._initializeAppData();

    const { data, error } = await this._identifierExists(identifier);

    if (error) {
      return { data: null, error };
    }

    const user = data.user;
    if (user && (user.email_verified || user.phone_verified)) {
      return {
        data: null,
        error: new IdentifierAlreadyExistsError(),
      };
    }

    return this._signUp(identifier, options);
  }

  /**
   * Creates a user.
   * @internal
   * @see {@link signUp}
   */
  private async _signUp(
    identifier: ScuteIdentifier,
    options?: ScuteSignUpOptions
  ) {
    if (
      isMaybePhoneNumber(identifier) ||
      this.appData?.email_auth_type === "otp"
    ) {
      return this.sendRegisterOtp(identifier, options?.userMeta);
    }

    return this.sendRegisterMagicLink(identifier, options?.userMeta);
  }

  /**
   * Log in with magic link token.
   * @param token - Magic link token (sct_magic)
   */
  async signInWithMagicLinkToken(token: string, url?: string | URL) {
    const { data, error: verifyError } = await this.verifyMagicLinkToken(token, url);
    if (verifyError) return { error: verifyError };

    // If MFA, a contact to confirm or a verification code is required, the
    // event was already emitted by verifyMagicLinkToken. A challenge link
    // that signs nobody in (D16) is done.
    if (data && isSignInStep(data)) {
      return { data, error: null };
    }
    if (data && "verificationRequired" in data && data.verificationRequired) {
      return { data, error: null };
    }
    if (data && "challengeCompleted" in data && data.challengeCompleted) {
      return { data, error: null };
    }
    // The sct_sk / sct_oauth path already signed in during verification.
    if (data && "signedIn" in data && data.signedIn === true) {
      return { error: null };
    }

    return this.signInWithTokenPayload((data as { authPayload: ScuteTokenPayload }).authPayload);
  }

  /**
   * Log in with the magic link url.
   * @param url - (Optional) magic link url with sct_magic param. Default `window.location.href`.
   */
  async signInWithMagicLink(url?: string | URL) {
    const token = this.getMagicLinkToken(url);

    if (!token) {
      return { error: new InvalidMagicLinkError() };
    }

    return this.signInWithMagicLinkToken(token, url);
  }

  /**
   * Log in with the magic link status id if it is consumed.
   * @param id {UniqueIdentifier} - Magic link status id
   */
  async signInWithMagicLinkId(id: UniqueIdentifier) {
    const { data: payload, error: magicStatusError } =
      await this.getMagicLinkStatus(id);

    if (magicStatusError) {
      return { data: null, error: magicStatusError };
    }

    return this.signInWithMagicLinkStatus(payload, id);
  }

  /**
   * Finish a sign-in from a magic link status answer
   * ({@link getMagicLinkStatus} once the link was opened): signs in, or asks
   * for MFA (`data.mfaRequired`, MFA_REQUIRED or MFA_ENROLLMENT_REQUIRED) or
   * a contact to confirm (`data.contactVerificationRequired`,
   * CONTACT_VERIFICATION_REQUIRED), or answers MagicLinkWindowClosedError
   * when the link was opened too long ago.
   *
   * Attack protection may want a code on this device first (202): the
   * answer is `{ verificationRequired: true, verification }` with
   * VERIFICATION_REQUIRED, and {@link verifySignInVerification} finishes it
   * by asking status again for `magicLinkId`.
   *
   * @param magicLinkId The magic link status id the payload is for, kept
   *   for the code step.
   */
  async signInWithMagicLinkStatus(
    payload:
      | ScuteTokenPayload
      | ScuteMfaRequiredResponse
      | ScuteContactVerificationRequiredResponse
      | ScuteTermsAcceptanceRequiredResponse
      | ScuteVerificationRequiredResponse
      | { message?: string }
      | null,
    magicLinkId?: UniqueIdentifier
  ): Promise<{ data: ScuteSignInStep | ScuteSignInVerificationRequired | null; error: ScuteError | null }> {
    if (isVerificationRequired(payload)) {
      return {
        data: this._verificationRequired(
          payload,
          magicLinkId !== undefined ? { magicLinkId } : null
        ),
        error: null,
      };
    }

    // The workspace has this device do its own steps too (D2 both_devices):
    // MFA, a factor to set up, or a contact to confirm.
    const step = this._signInStep(payload);
    if (step) {
      return { data: step, error: null };
    }

    // The link was opened too long ago for this device to pick it up.
    if (!payload || !(payload as ScuteTokenPayload).access) {
      return { data: null, error: new MagicLinkWindowClosedError() };
    }

    const { error } = await this.signInWithTokenPayload(payload as ScuteTokenPayload);
    return { data: null, error };
  }

  /**
   * A sign-in stopped for MFA: keeps the challenge for verifyMfaChallenge and
   * switchMfaMethod (or the setup pass for enrollMfaWithSetupToken), says so
   * with MFA_REQUIRED (or MFA_ENROLLMENT_REQUIRED), and answers what the
   * caller shows.
   */
  private _mfaRequired(mfaPayload: ScuteMfaRequiredResponse) {
    this._pendingMfaChallenge = mfaPayload;
    this._pendingContactVerification = null;
    this._pendingTermsAcceptance = null;

    if (mfaPayload.mfa_enrollment_required) {
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MFA_ENROLLMENT_REQUIRED);
    } else {
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MFA_REQUIRED);
    }

    return {
      mfaRequired: true as const,
      mfaEnrollmentRequired: !!mfaPayload.mfa_enrollment_required,
      mfaGracePeriod: !!mfaPayload.mfa_grace_period,
      mfaGraceDaysRemaining: mfaPayload.mfa_grace_days_remaining,
      mfaChallenge: mfaPayload.mfa_challenge,
      availableMethods: mfaPayload.available_methods,
      setupToken: mfaPayload.setup_token ?? null,
      setupExpiresAt: mfaPayload.setup_expires_at ?? null,
      entraPush: mfaPayload.entra_push ?? null,
    };
  }

  /**
   * A sign-in stopped to confirm an email or phone (D15): keeps it for
   * verifyContactVerification and addSignInContact, says so with
   * CONTACT_VERIFICATION_REQUIRED, and answers what the caller shows.
   */
  private _contactVerificationRequired(payload: ScuteContactVerificationRequiredResponse) {
    this._pendingContactVerification = payload;
    this._pendingMfaChallenge = null;
    this._pendingTermsAcceptance = null;
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.CONTACT_VERIFICATION_REQUIRED);

    return {
      contactVerificationRequired: true as const,
      field: payload.field,
      challenge: payload.challenge ?? null,
      setupToken: payload.setup_token ?? null,
      setupExpiresAt: payload.setup_expires_at ?? null,
    };
  }

  /**
   * A sign-in stopped to accept the app's terms: keeps the setup pass for
   * acceptTerms, says so with TERMS_ACCEPTANCE_REQUIRED, and answers what
   * the caller shows.
   */
  private _termsAcceptanceRequired(payload: ScuteTermsAcceptanceRequiredResponse) {
    this._pendingTermsAcceptance = payload;
    this._pendingMfaChallenge = null;
    this._pendingContactVerification = null;
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.TERMS_ACCEPTANCE_REQUIRED);

    const legal = payload.legal ?? ({} as Partial<ScuteTermsAcceptanceRequiredResponse["legal"]>);
    return {
      termsAcceptanceRequired: true as const,
      setupToken: payload.setup_token,
      setupExpiresAt: payload.setup_expires_at ?? null,
      termsUrl: legal.terms_url ?? null,
      privacyUrl: legal.privacy_url ?? null,
      legalVersion: legal.version ?? null,
      purposes: Array.isArray(legal.purposes) ? legal.purposes : [],
    };
  }

  /**
   * The step a sign-in answer asks for instead of a session (the terms to
   * accept, MFA, a factor to set up, a contact to confirm), recorded and
   * announced; null when the answer is a session.
   */
  private _signInStep(payload: unknown): ScuteSignInStep | null {
    const answer = payload as Record<string, unknown> | null;
    if (!answer || typeof answer !== "object") return null;
    if (answer.terms_acceptance_required) {
      return this._termsAcceptanceRequired(answer as unknown as ScuteTermsAcceptanceRequiredResponse);
    }
    if (answer.contact_verification_required) {
      return this._contactVerificationRequired(answer as unknown as ScuteContactVerificationRequiredResponse);
    }
    if (answer.mfa_required) {
      return this._mfaRequired(answer as unknown as ScuteMfaRequiredResponse);
    }
    return null;
  }

  /**
   * A step's answer: the next step (`data`), or the session it carries
   * (signed in, `data` null).
   */
  private async _finishSignIn(payload: unknown): Promise<{ data: ScuteSignInStep | null; error: ScuteError | null }> {
    const step = this._signInStep(payload);
    if (step) {
      return { data: step, error: null };
    }

    this._pendingMfaChallenge = null;
    this._pendingContactVerification = null;
    this._pendingTermsAcceptance = null;
    const { error } = await this.signInWithTokenPayload(payload as ScuteTokenPayload);
    return { data: null, error: error ?? null };
  }

  /**
   * Get if the URL has magic link token.
   * @param url - (Optional) magic link url with sct_magic param. Default `window.location.href`.
   */
  getMagicLinkToken(url?: string | URL) {
    const href = url ?? (isBrowser() ? window.location.href : null);
    if (!href) return null;
    const params = new URL(href).searchParams;
    const token =
      params.get(SCUTE_MAGIC_PARAM) || params.get(SCUTE_OAUTH_PKCE_PARAM);

    return token;
  }

  /**
   * Skip device registration if the url has the skip param.
   * @param url - (Optional) magic link url with sct_magic and sct_sk params. Default `window.location.href`.
   */
  private shouldSkipDeviceRegister(url?: string | URL) {
    const href = url ?? (isBrowser() ? window.location.href : null);
    if (!href) return false;
    const params = new URL(href).searchParams;
    return params.get(SCUTE_SKIP_PARAM) === "true" || !!params.get(SCUTE_OAUTH_PKCE_PARAM);
  }

  /**
   * Verify the magic link url.
   * @param url - (Optional) magic link url with sct_magic param. Default `window.location.href`.
   */
  async verifyMagicLink(url?: string | URL) {
    const token = this.getMagicLinkToken(url);

    if (!token) {
      const error = new InvalidMagicLinkError();
      this._reportClientError(error, "magiclink-verify");
      return { error };
    }

    return this.verifyMagicLinkToken(token, url);
  }

  /**
   * Verify magic link token
   * @param token - Magic link token (sct_magic)
   * @param url - (Optional) the link's url, read for sct_sk / sct_oauth. Default `window.location.href` in a browser.
   */
  async verifyMagicLinkToken(token: string, url?: string | URL) {
    const shouldSkipDeviceRegister = this.shouldSkipDeviceRegister(url);
    const decodedMagicLinkToken = decodeMagicLinkToken(token);
    if (!decodedMagicLinkToken) {
      const error = new InvalidMagicLinkError();
      this._reportClientError(error, "magiclink-verify-token");
      return {
        data: null,
        error,
      };
    }

    const { data: authPayload, error: verifyError } =
      await this._verifyMagicLinkTokenRequest(token);

    if (verifyError) {
      return { data: null, error: verifyError };
    }

    // Attack protection wants a code first (202). Nothing is signed in: the
    // same link signs in once the code is verified
    // (verifySignInVerification).
    if (isVerificationRequired(authPayload)) {
      return {
        data: this._verificationRequired(authPayload, { magicToken: token }),
        error: null,
      };
    }

    // MFA, a factor to set up, or a contact to confirm first.
    const step = this._signInStep(authPayload);
    if (step) {
      return { data: step, error: null };
    }

    // The link of a step-up, custom or identity challenge where such links
    // don't sign in (D16): the challenge is passed, nobody is signed in.
    const completed = authPayload as ScuteChallengeLinkCompletedResponse;
    if (completed && completed.status === "completed" && completed.signed_in === false) {
      return {
        data: {
          challengeCompleted: true as const,
          signedIn: false as const,
          challenge: completed.challenge ?? null,
          intent: completed.intent ?? completed.challenge?.intent ?? null,
          intentFields: completed.intent_fields ?? null,
        },
        error: null,
      };
    }

    if (shouldSkipDeviceRegister) {
      const { error: signInError } = await this.signInWithTokenPayload(authPayload as ScuteTokenPayload);
      if (signInError) {
        return { data: null, error: signInError };
      }
      return {
        data: {
          authPayload: authPayload as ScuteTokenPayload,
          magicPayload: decodedMagicLinkToken,
          signedIn: true as const,
        },
        error: null,
      };
    }

    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MAGIC_VERIFIED);
    return {
      data: { authPayload: authPayload as ScuteTokenPayload, magicPayload: decodedMagicLinkToken },
      error: null,
    };
  }

  /**
   * Verify magic link token
   * @param token - Magic link token (sct_magic)
   * @internal
   * @see {@link verifyMagicLinkToken}
   */
  private async _verifyMagicLinkTokenRequest(token: string) {
    return this.patch<
      | ScuteTokenPayload
      | ScuteMfaRequiredResponse
      | ScuteVerificationRequiredResponse
      | ScuteContactVerificationRequiredResponse
      | ScuteTermsAcceptanceRequiredResponse
      | ScuteChallengeLinkCompletedResponse
    >(
      "/magic_links/authenticate",
      { token }
    );
  }

  /**
   * Verify OTP
   * @param otp - OTP
   * @param identifier - Identifier
   */
  async verifyOtp(otp: string, identifier: ScuteIdentifier) {
    const { data: userData, error } = await this.admin.getUserByIdentifier(
      identifier
    );
    if (error) {
      return { data: null, error };
    }

    const user = userData.user;
    if (!user) {
      return { data: null, error: new IdentifierNotRecognizedError() };
    }

    const { data: authPayload, error: verifyError } =
      await this._verifyOtpRequest(otp, user.id);

    if (verifyError) {
      return { data: null, error: verifyError };
    }

    // MFA, a factor to set up, or a contact to confirm first.
    const step = this._signInStep(authPayload);
    if (step) {
      return { data: step, error: null };
    }

    return {
      data: {
        authPayload: authPayload as ScuteTokenPayload,
        magicPayload: getMagicLinkTokenPayloadFromUser(user),
      },
      error: null,
    };
  }

  /**
   * Verify OTP
   * @param otp - OTP
   * @internal
   * @see {@link verifyOtp}
   */
  private async _verifyOtpRequest(otp: string, user_id: UniqueIdentifier) {
    return this.post<ScuteTokenPayload | ScuteMfaRequiredResponse | ScuteContactVerificationRequiredResponse | ScuteTermsAcceptanceRequiredResponse>(
      "/otps/verify",
      {
        otp,
        user_id,
      }
    );
  }

  // ─── Challenge / MFA Methods ─────────────────────────────────────────

  /** Pending MFA challenge data, set when MFA is triggered during login. */
  private _pendingMfaChallenge: ScuteMfaRequiredResponse | null = null;
  /**
   * Pending MFA enrollment suggestion: the grace period before MFA is
   * required, or optional MFA whose factors the app no longer accepts
   * (`mfa_factor_not_allowed`, D17).
   */
  private _pendingMfaEnrollmentSuggestion: ScuteMfaEnrollmentSuggestion | null = null;

  /**
   * Attack protection's code step for a magic link sign-in, while pending:
   * on the device that opened the link (its token), or on the device that
   * asked for it and polls its status (the status id).
   */
  private _pendingSignInVerification: (
    | { magicToken: string; magicLinkId?: undefined }
    | { magicLinkId: UniqueIdentifier; magicToken?: undefined }
  ) & { verification: ScuteSignInVerification } | null = null;

  /**
   * Attack protection wants a code before the sign-in goes on: keeps it
   * for verifySignInVerification with what to check again once it passes,
   * says so with VERIFICATION_REQUIRED, and answers what the caller shows.
   */
  private _verificationRequired(
    answer: ScuteVerificationRequiredResponse,
    source: { magicToken: string } | { magicLinkId: UniqueIdentifier } | null
  ): ScuteSignInVerificationRequired {
    this._pendingSignInVerification =
      answer.verification && source ? { ...source, verification: answer.verification } : null;
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.VERIFICATION_REQUIRED);
    return {
      verificationRequired: true as const,
      verification: answer.verification ?? null,
      reason: answer.reason,
      threats: answer.threats ?? [],
    };
  }

  /**
   * The code attack protection sent before a magic link sign-in goes on
   * (set when {@link verifyMagicLinkToken} answers `verificationRequired`).
   * The magic link token is kept out of this getter.
   */
  get pendingSignInVerification(): ScuteSignInVerification | null {
    return this._pendingSignInVerification?.verification ?? null;
  }

  /**
   * Finish attack protection's code step for a magic link sign-in: verify
   * the code against its challenge (no app key needed), then check the same
   * link again.
   *
   * On the device that opened the link the link is checked again, which
   * now signs in (or asks for MFA, like {@link verifyMagicLinkToken}). On
   * the device that asked for the link, its status is asked again and the
   * answer goes through {@link signInWithMagicLinkStatus}: signed in (`data`
   * null), this device's own step, or MagicLinkWindowClosedError.
   *
   * @param code - The code that was sent
   * @param pending The challenge token and the magic link token (or the
   *   magic link status id), when not the pending ones from the last
   *   {@link verifyMagicLinkToken} or {@link signInWithMagicLinkStatus} call.
   */
  async verifySignInVerification(
    code: string,
    pending?:
      | { challengeToken: string; magicToken: string }
      | { challengeToken: string; magicLinkId: UniqueIdentifier }
  ) {
    const source = pending ?? this._pendingSignInVerification;
    const challengeToken =
      pending?.challengeToken ?? this._pendingSignInVerification?.verification.token;
    const magicToken = source && "magicToken" in source ? source.magicToken : undefined;
    const magicLinkId = source && "magicLinkId" in source ? source.magicLinkId : undefined;
    if (!challengeToken || (!magicToken && (magicLinkId === undefined || magicLinkId === null))) {
      return { data: null, error: new InvalidMagicLinkError() };
    }

    const { error } = await this.post<{ status: string }>(
      `/challenges/${encodeURIComponent(challengeToken)}/verify`,
      { code }
    );
    if (error) {
      return { data: null, error };
    }

    this._pendingSignInVerification = null;
    if (!magicToken) {
      return this.signInWithMagicLinkId(magicLinkId as UniqueIdentifier);
    }
    return this.verifyMagicLinkToken(magicToken);
  }

  /** Get the pending MFA challenge (if any). */
  get pendingMfaChallenge() {
    return this._pendingMfaChallenge;
  }

  /** Get the pending MFA enrollment suggestion (grace period). */
  get pendingMfaEnrollmentSuggestion() {
    return this._pendingMfaEnrollmentSuggestion;
  }

  /**
   * Verify an MFA challenge.
   * @param token - Challenge token
   * @param code - Verification code (OTP, TOTP, or backup code)
   * @param options.trustDevice - Trust this device ("Trust this device" on
   *   the MFA step), when the app allows it (`appData.device_trust_enabled`).
   *   The answer then says whether it is trusted now (`deviceTrusted`).
   */
  async verifyMfaChallenge(token: string, code: string, options?: { trustDevice?: boolean }) {
    const trust = typeof options?.trustDevice === "boolean";
    const { data, error } = await this.post<ScuteTokenPayload & { device_trusted?: boolean }>(
      `/challenges/${encodeURIComponent(token)}/verify`,
      trust ? { code, trust_device: options!.trustDevice } : { code }
    );

    if (error) {
      return { data: null, error };
    }
    // The sign-in may owe another step: a contact to confirm (D15).
    const nextStep = this._signInStep(data);
    if (nextStep) return { data: nextStep, error: null };

    this._pendingMfaChallenge = null;
    const result = await this.signInWithTokenPayload(data);
    return trust ? { ...result, deviceTrusted: data.device_trusted === true } : result;
  }

  /**
   * Get the status of a challenge.
   * @param token - Challenge token
   */
  async getChallengeStatus(token: string) {
    return this.get<{ challenge: ScuteChallengeResponse }>(
      `/challenges/${encodeURIComponent(token)}`
    );
  }

  /**
   * Resend a challenge delivery (for email_otp, sms_otp, magic_link).
   * @param token - Challenge token
   */
  async resendChallenge(token: string) {
    return this.post<{ challenge: ScuteChallengeResponse }>(
      `/challenges/${encodeURIComponent(token)}/resend`,
      {}
    );
  }

  /**
   * Cancel a challenge.
   * @param token - Challenge token
   */
  async cancelChallenge(token: string) {
    const result = await this._cancelChallengeRequest(token);
    // The sign-in's pending MFA challenge is over once it is cancelled.
    if (!result.error && this._pendingMfaChallenge?.mfa_challenge?.token === token) {
      this._pendingMfaChallenge = null;
    }
    return result;
  }

  /** @internal */
  private async _cancelChallengeRequest(token: string) {
    return this.delete(`/challenges/${encodeURIComponent(token)}`);
  }

  /**
   * Switch MFA method during an MFA flow.
   * Cancels the current MFA challenge and creates a new one with a different method.
   * @param currentToken - Current MFA challenge token
   * @param method - New MFA method (e.g., "totp", "email_otp", "sms_otp", "backup_code")
   */
  async switchMfaMethod(currentToken: string, method: string) {
    // Cancel existing challenge (the pending sign-in stays: a new challenge
    // replaces it below)
    await this._cancelChallengeRequest(currentToken);

    // Create new challenge with the different method
    const appUserId = this._pendingMfaChallenge?.app_user_id;
    const { data, error } = await this.post<{ challenge: ScuteChallengeResponse }>(
      `/challenges`,
      {
        purpose: "mfa",
        method,
        app_user_id: appUserId,
      }
    );

    if (error) {
      return { data: null, error };
    }

    // Update pending MFA challenge
    if (this._pendingMfaChallenge) {
      this._pendingMfaChallenge = {
        ...this._pendingMfaChallenge,
        mfa_challenge: data.challenge,
      };
    }

    return { data: data.challenge, error: null };
  }

  /**
   * The MFA step with Microsoft Authenticator (method "entra_push", offered
   * where the sign-in answer's `available_methods` has it): a number-match
   * push replaces the step's current challenge. Poll it with
   * {@link pollMfaEntraPush}. With the challenge token alone, like
   * verifyMfaChallenge. Errors: 409 entra_push_unavailable (a push is
   * already in flight), 422 method_unavailable.
   * @param currentToken - The MFA step's challenge token (any method, or a
   *   push that was denied or expired, to send a new one)
   */
  async startMfaEntraPush(currentToken: string): Promise<{ data: ScuteMfaEntraPushState | null; error: ScuteError | null }> {
    const { data, error } = await this.post<{ challenge: ScuteChallengeResponse; status: ScuteMfaEntraPushState["status"]; number?: string | null; sent_to?: string }>(
      `/challenges/${encodeURIComponent(currentToken)}/entra_push`,
      {}
    );
    if (error) {
      return { data: null, error };
    }

    if (this._pendingMfaChallenge) {
      this._pendingMfaChallenge = { ...this._pendingMfaChallenge, mfa_challenge: data.challenge };
    }
    return {
      data: { status: data.status ?? "pending", number: data.number ?? null, challenge: data.challenge, sentTo: data.sent_to ?? null },
      error: null,
    };
  }

  /**
   * Where the MFA step's Microsoft Authenticator push is: `number` to enter
   * while "pending"; once approved, signs in exactly as verifyMfaChallenge
   * does (status "completed"). A push that was denied, expired or failed is
   * an error (error_code entra_push_denied, entra_push_expired,
   * entra_push_failed); start a new one with {@link startMfaEntraPush}.
   * @param token - The push's challenge token
   * @param options.trustDevice - As verifyMfaChallenge's
   */
  async pollMfaEntraPush(token: string, options?: { trustDevice?: boolean }): Promise<{
    data: ScuteMfaEntraPushState | ScuteSignInStep | null;
    error: ScuteError | null;
    deviceTrusted?: boolean;
  }> {
    const trust = typeof options?.trustDevice === "boolean";
    const { data, error } = await this.post<(ScuteTokenPayload & { device_trusted?: boolean; challenge?: ScuteChallengeResponse }) | { status: "pending"; number?: string | null; challenge: ScuteChallengeResponse }>(
      `/challenges/${encodeURIComponent(token)}/entra_push/poll`,
      trust ? { trust_device: options!.trustDevice } : {}
    );
    if (error) {
      return { data: null, error };
    }

    if (!(data as ScuteTokenPayload).access) {
      const pending = data as { status: "pending"; number?: string | null; challenge: ScuteChallengeResponse };
      return { data: { status: pending.status ?? "pending", number: pending.number ?? null, challenge: pending.challenge ?? null }, error: null };
    }

    // The sign-in may owe another step: a contact to confirm (D15).
    const nextStep = this._signInStep(data);
    if (nextStep) return { data: nextStep, error: null };

    this._pendingMfaChallenge = null;
    const payload = data as ScuteTokenPayload & { device_trusted?: boolean; challenge?: ScuteChallengeResponse };
    const { error: signInError } = await this.signInWithTokenPayload(payload);
    const done = { data: signInError ? null : { status: "completed" as const, number: null, challenge: payload.challenge ?? null }, error: signInError ?? null };
    return trust ? { ...done, deviceTrusted: payload.device_trusted === true } : done;
  }

  /**
   * Start a "Sign in with Microsoft Authenticator" (Entra push / number-match)
   * login for an already-enabled user.
   *
   * The server sends a push to the user's Microsoft Authenticator app and
   * returns a *pending* challenge. Poll {@link getChallengeStatus} to surface
   * the number-match digits (`challenge.metadata.number`) and watch for
   * completion, then call {@link claimMsAuthenticatorSession} to finish sign-in.
   *
   * Only works for users whose workspace has Microsoft Authenticator enabled and
   * who have the Authenticator registered; otherwise the server responds 400.
   *
   * @param identifier - The user's email (or phone) to look up the Entra link.
   */
  async startMsAuthenticatorLogin(identifier: string) {
    return this.post<{ challenge: ScuteChallengeResponse }>(`/challenges`, {
      purpose: "authenticate",
      method: "entra_push",
      identifier,
    });
  }

  /**
   * Exchange a completed Microsoft Authenticator (entra_push) challenge for a
   * session and sign the user in. Call this once {@link getChallengeStatus}
   * reports `status === "completed"`.
   *
   * Single-use on the server: a second call for the same challenge returns 409.
   *
   * @param token - The challenge token returned by {@link startMsAuthenticatorLogin}.
   */
  async claimMsAuthenticatorSession(token: string) {
    const { data, error } = await this.post<ScuteTokenPayload>(
      `/challenges/${encodeURIComponent(token)}/session`,
      {}
    );

    if (error) {
      return { data: null, error };
    }

    return this._finishSignIn(data);
  }

  // -----------------------------------------------------------------------
  // Confirm an email or phone while signing in (D15)
  //
  // An app that wants the person's email (or phone) confirmed first answers
  // a sign-in with `contact_verification_required` instead of a session.
  // With a challenge, a code went to the one on file; without one (a
  // `setup_token`), the person names it first (addSignInContact). The code
  // is verified with the challenge token alone, no app key.
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // Accept the app's terms while signing in
  //
  // An app with `terms_acceptance_required` answers a sign-in with
  // `terms_acceptance_required` and a setup pass until the person accepts
  // the current `legal_version`. It runs before the contact and MFA steps.
  // -----------------------------------------------------------------------

  /** The pending "accept the terms" step of a sign-in, if any. */
  private _pendingTermsAcceptance: ScuteTermsAcceptanceRequiredResponse | null = null;

  /** The pending "accept the terms" step of a sign-in, if any. */
  get pendingTermsAcceptance() {
    return this._pendingTermsAcceptance;
  }

  /**
   * Accept the app's current terms and finish the sign-in's terms step
   * (`POST /v1/auth/:app_id/sign_in/terms`, no API key). Answers the next
   * step (`data`: a contact to confirm, MFA, a factor to set up), or signs
   * in (`data` null, SIGNED_IN). Errors: 401 setup_expired (sign in again),
   * 422 terms_not_accepted.
   * @param params.setupToken - Default: the pending step's
   * @param params.purposes - Optional consents by key, e.g. `{ marketing_email: true }`
   */
  async acceptTerms(params: { setupToken?: string; purposes?: ScuteConsentPurposeAnswers } = {}) {
    const token = params.setupToken ?? this._pendingTermsAcceptance?.setup_token;
    if (!token) {
      return { data: null, error: new InvalidMagicLinkError() };
    }

    const { data, error } = await this.post<unknown>(
      "/sign_in/terms",
      { accept: true, ...(params.purposes ? { purposes: params.purposes } : null) },
      setupTokenHeader(token)
    );
    if (error) {
      return { data: null, error };
    }

    return this._finishSignIn(data);
  }

  /** The pending "confirm your email or phone" step of a sign-in, if any. */
  private _pendingContactVerification: ScuteContactVerificationRequiredResponse | null = null;

  /** The pending "confirm your email or phone" step of a sign-in, if any (D15). */
  get pendingContactVerification() {
    return this._pendingContactVerification;
  }

  /**
   * Name the email or phone a sign-in has to confirm, when the person has
   * none (the step came with a `setup_token`): a code is sent to it.
   * Errors: 400 invalid_identifier, 409 contact_taken, 401 setup_expired
   * (sign in again), 429 setup_send_limit, 422 sms_unavailable or
   * sms_country_not_allowed.
   * @param identifier - The email or phone
   * @param setupToken - Default: the pending step's
   */
  async addSignInContact(identifier: ScuteIdentifier, setupToken?: string) {
    const token = setupToken ?? this._pendingContactVerification?.setup_token;
    if (!token) {
      return { data: null, error: new InvalidMagicLinkError() };
    }

    const { data, error } = await this.post<{ field: ScuteContactVerificationRequiredResponse["field"]; challenge: ScuteChallengeResponse }>(
      "/sign_in/contact",
      { setup_token: token, identifier }
    );
    if (error) {
      return { data: null, error };
    }

    if (this._pendingContactVerification) {
      this._pendingContactVerification = { ...this._pendingContactVerification, challenge: data.challenge };
    }
    return { data, error: null };
  }

  /**
   * Verify the code of the "confirm your email or phone" step. Answers the
   * next step (`data`: MFA, a factor to set up, another contact), or signs
   * in (`data` null, SIGNED_IN). A wrong code is a 422 with
   * `remaining_attempts`.
   * @param code - The code that was sent
   * @param challengeToken - Default: the pending step's challenge
   */
  async verifyContactVerification(code: string, challengeToken?: string) {
    const token = challengeToken ?? this._pendingContactVerification?.challenge?.token;
    if (!token) {
      return { data: null, error: new InvalidMagicLinkError() };
    }

    const { data, error } = await this.post<unknown>(
      `/challenges/${encodeURIComponent(token)}/verify`,
      { code }
    );
    if (error) {
      return { data: null, error };
    }

    return this._finishSignIn(data);
  }

  /**
   * Send the code of the "confirm your email or phone" step again.
   * @param challengeToken - Default: the pending step's challenge
   */
  async resendContactVerification(challengeToken?: string) {
    const token = challengeToken ?? this._pendingContactVerification?.challenge?.token;
    if (!token) {
      return { data: null, error: new InvalidMagicLinkError() };
    }

    const { data, error } = await this.resendChallenge(token);
    if (error) {
      return { data: null, error };
    }

    if (data?.challenge && this._pendingContactVerification) {
      this._pendingContactVerification = { ...this._pendingContactVerification, challenge: data.challenge };
    }
    return { data, error: null };
  }

  // -----------------------------------------------------------------------
  // MFA enrollment & management
  //
  // These wrap the /mfa/* surface on the API. They exist as first-class
  // client methods (instead of letting consumers reach into `post`/`get`)
  // for two reasons:
  //   1. The HTTP methods are `protected`; consumers can't call them from
  //      outside the class without ts-ignore tricks.
  //   2. Centralising the URLs here means a kitchen-sink page can't drift
  //      out of sync with the API (the original kitchen-sink had three
  //      wrong URLs that 404'd silently).
  // The React hooks in `@scute/auth-react` (useEnrollMfa, useFactorList,
  // useBackupCodes) are thin wrappers around these.
  // -----------------------------------------------------------------------

  /** List the current user's enrolled MFA methods. */
  async listMfaMethods() {
    const { data: tok, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "list_mfa_methods");
      return { data: null, error };
    }
    return this.get<{
      methods: Array<{
        id: string;
        method: string;
        name: string | null;
        verified: boolean;
        is_default: boolean;
        last_used_at: string | null;
        created_at: string;
      }>;
      backup_codes_available: number;
      mfa_enabled: boolean;
    }>("/mfa/methods", accessTokenHeader(tok.access));
  }

  /**
   * Check the MFA status of a user. With `identifier` (email or phone) this
   * works pre-auth; without it the server reads from the current session
   * (auth required in that case).
   */
  async getMfaStatus(identifier?: string) {
    const qs = identifier
      ? `?identifier=${encodeURIComponent(identifier)}`
      : "";
    let headers: HeadersInit | undefined;
    if (!identifier) {
      const { data: tok, error } = await this.getAuthToken();
      if (error) {
        this._reportClientError(error, "get_mfa_status");
        return { data: null, error };
      }
      headers = accessTokenHeader(tok.access);
    }
    return this.get<ScuteMfaStatus>(`/mfa/status${qs}`, headers);
  }

  /**
   * Start enrolling a new MFA method. For `totp`, the response carries the
   * `otpauth://` provisioning URI (for QR rendering) and the base32 secret
   * (for manual entry). Both are one-shot — they aren't returned again.
   */
  async enrollMfa(params: {
    method: "totp" | "sms" | "email";
    secret_data?: string;
    name?: string;
    /**
     * A completed step-up or MFA challenge's token. Adding another method
     * when one is set up needs it unless the user signed in recently (the
     * app's mfa_reverify_minutes). See needsReverification().
     */
    challenge?: string;
  }) {
    const { data: tok, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "enroll_mfa");
      return { data: null, error };
    }
    return this.post<{
      enrollment: {
        id: string;
        method: string;
        name: string | null;
        verified: boolean;
        is_default: boolean;
        last_used_at: string | null;
        created_at: string;
      };
      provisioning_uri?: string;
      secret?: string;
    }>("/mfa/enroll", params, accessTokenHeader(tok.access));
  }

  /** Verify a pending MFA enrollment with the user-supplied code. */
  async verifyMfaEnrollment(enrollmentId: string, code: string) {
    const { data: tok, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "verify_mfa_enrollment");
      return { data: null, error };
    }
    return this.post<{
      enrollment: {
        id: string;
        method: string;
        verified: boolean;
        is_default: boolean;
      };
    }>(
      "/mfa/enroll/verify",
      { enrollment_id: enrollmentId, code },
      accessTokenHeader(tok.access)
    );
  }

  /**
   * Set up a second factor during a sign-in that needs one first (D18): the
   * sign-in answered `mfaEnrollmentRequired` with a `setupToken`. Works
   * without a session. TOTP answers `provisioning_uri` and `secret`; sms and
   * email send a code to `secretData` (the phone or the email). Errors:
   * 401 setup_expired (sign in again), 422 method_not_allowed.
   * @param setupToken - The sign-in's setup token
   * @param method - One of the step's `availableMethods`
   * @param secretData - The phone (sms) or email (email)
   */
  async enrollMfaWithSetupToken(
    setupToken: string,
    method: ScuteMfaSetupMethod,
    secretData?: string,
    name?: string
  ) {
    return this.post<{
      enrollment: ScuteMfaEnrollment;
      provisioning_uri?: string;
      secret?: string;
    }>(
      "/mfa/enroll",
      {
        method,
        ...(secretData ? { secret_data: secretData } : null),
        ...(name ? { name } : null),
      },
      setupTokenHeader(setupToken)
    );
  }

  /**
   * Verify the factor set up with {@link enrollMfaWithSetupToken}: this
   * finishes the sign-in (SIGNED_IN, `data` null), or answers the next step
   * (`data`). The pass works once. Errors: 422 invalid_code (try again),
   * 401 setup_expired (sign in again).
   * @param setupToken - The sign-in's setup token
   * @param enrollmentId - `enrollment.id` from enrollMfaWithSetupToken
   * @param code - The code from the app, the text or the email
   */
  async verifyMfaEnrollmentWithSetupToken(setupToken: string, enrollmentId: string, code: string) {
    const { data, error } = await this.post<ScuteTokenPayload & { enrollment?: ScuteMfaEnrollment }>(
      "/mfa/enroll/verify",
      { enrollment_id: enrollmentId, code },
      setupTokenHeader(setupToken)
    );
    if (error) {
      return { data: null, error };
    }

    return this._finishSignIn(data);
  }

  /** Remove an enrolled MFA method by id. */
  /**
   * Needs a recent sign-in (the app's mfa_reverify_minutes) or `challenge`,
   * a completed step-up or MFA challenge's token. See needsReverification().
   */
  async removeMfaMethod(id: string, options: { challenge?: string } = {}) {
    const { data: tok, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "remove_mfa_method");
      return { data: null, error };
    }
    const query = options.challenge ? `?challenge=${encodeURIComponent(options.challenge)}` : "";
    return this.delete(
      `/mfa/methods/${encodeURIComponent(id)}${query}`,
      accessTokenHeader(tok.access)
    );
  }

  /** Promote a verified MFA method to the user's default factor. */
  async setDefaultMfaMethod(id: string) {
    const { data: tok, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "set_default_mfa_method");
      return { data: null, error };
    }
    return this.patch(
      `/mfa/methods/${encodeURIComponent(id)}/default`,
      {},
      accessTokenHeader(tok.access)
    );
  }

  /**
   * Generate a fresh batch of backup codes. The plaintext codes are returned
   * exactly once — store + display them, then forget. Existing unused codes
   * are invalidated by this call. Needs a recent sign-in or `challenge`
   * (see removeMfaMethod).
   */
  async generateBackupCodes(options: { challenge?: string } = {}) {
    const { data: tok, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "generate_backup_codes");
      return { data: null, error };
    }
    return this.post<{ backup_codes: string[]; message?: string }>(
      "/mfa/backup-codes",
      options.challenge ? { challenge: options.challenge } : {},
      accessTokenHeader(tok.access)
    );
  }

  /**
   * Register device for webauthn. This method will trigger the browser popup.
   * @returns Scute Device
   */
  async addDevice() {
    const { data, error } = await this.getAuthToken();

    if (error) {
      this._reportClientError(error, "invalid-token");
      return { data: null, error };
    }

    return this._addDevice(data.access);
  }

  /**
   * @param accessToken - Auth token
   * @internal
   * @see {@link addDevice}
   */
  private async _addDevice(accessToken: string) {
    const { data, error: initializeError } =
      await this.webauthnInitializeRegister(accessToken);

    if (initializeError) return { data: null, error: initializeError };
    if (!data?.options) {
      // An answer without registration options can't start a ceremony.
      const error = new TechnicalError();
      this._reportClientError(error, "webauthn-register-options");
      return { data: null, error };
    }

    return this.webauthnFinalizeRegister(
      {
        publicKey: data.options,
      },
      accessToken
    );
  }

  /**
   * Log in with registering the current device.
   * @param payload {ScuteTokenPayload} - Scute auth payload
   */
  async signInWithRegisterDevice(payload: ScuteTokenPayload) {
    const { error: registerError } = await this._addDevice(payload.access);

    if (registerError) {
      return { error: registerError };
    }

    return this.signInWithTokenPayload(payload);
  }

  /**
   * Verify the device (assert webauthn credentials) and log in.
   * @param identifier {ScuteIdentifier}
   */
  async signInWithVerifyDevice(identifier: ScuteIdentifier) {
    const { data, error } = await this._identifierExists(identifier);
    if (error) {
      return { error };
    }

    const user = data.user;
    if (!user) {
      return {
        error: new IdentifierNotRecognizedError(),
      };
    }

    return this._signInWithVerifyDevice(identifier, user.id);
  }

  /**
   * @param identifier {ScuteIdentifier}
   * @param userId {UniqueIdentifier}
   * @internal
   * @see {@link signInWithVerifyDevice}
   */
  private async _signInWithVerifyDevice(
    identifier: ScuteIdentifier,
    userId: UniqueIdentifier
  ) {
    const { data, error: initializeError } = await this.webauthnInitializeLogin(
      identifier
    );
    if (initializeError) return { error: initializeError };

    const isNewDevice = await this._webauthnIsNewDevice(userId, data.options);
    if (isNewDevice) {
      const error = new NewDeviceError();
      this._reportClientError(error, "device-verify");
      return {
        error,
      };
    }

    const { data: payload, error: finalizeError } =
      await this.webauthnFinalizeLogin({
        publicKey: data.options,
      });

    if (finalizeError) return { data: null, error: finalizeError };

    // MFA, a factor to set up, or a contact to confirm after WebAuthn.
    const step = this._signInStep(payload);
    if (step) {
      return { data: step, error: null };
    }

    return this.signInWithTokenPayload(payload as ScuteTokenPayload);
  }

  /**
   * Log in with the auth payload.
   * @param payload {ScuteTokenPayload} - Scute auth payload
   */
  async signInWithTokenPayload(payload: ScuteTokenPayload) {
    // Check if server suggested MFA enrollment (grace period) BEFORE sign-in
    // so the event fires before SIGNED_IN
    if ((payload as any).mfa_enrollment_suggested) {
      this._pendingMfaEnrollmentSuggestion = mfaEnrollmentSuggestionOf(payload);
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MFA_ENROLLMENT_SUGGESTED);
    } else {
      // A suggestion belongs to the sign-in that brought it.
      this._pendingMfaEnrollmentSuggestion = null;
    }

    const session = (await this.setSession(payload)) as AuthenticatedSession;
    return await this._signInWithCheck(session);
  }

  /**
   * @internal
   * @param session {AuthenticatedSession} - Session data
   */
  protected async _signInWithCheck(session: AuthenticatedSession) {
    const { data, error: getUserError } = await this.getCurrentUser(
      session.access
    );

    if (getUserError) {
      // something went wrong
      // this could also be a session that was immediately removed
      await this.removeSession();

      return {
        error: new UnknownSignInError(),
      };
    }

    const user = data.user;

    if (user.email) {
      this.setRememberedIdentifier(user.email);
    } else if (user.phone) {
      this.setRememberedIdentifier(user.phone);
    }

    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.SIGNED_IN, session, user);

    return { error: null };
  }

  /**
   * Log out a user by deleting their auth token in the storage and revoking their refresh token.
   * @returns true if the refresh token is revoked successfully.
   */
  async signOut(): Promise<boolean> {
    const stored = await this.initialSessionState();
    const { data, error } = await this._getSession();

    this.emitAuthChangeEvent(
      AUTH_CHANGE_EVENTS.SIGNED_OUT,
      sessionUnAuthenticatedState()
    );

    // A transient failure of the pre-signout refresh (network, 5xx) leaves
    // no confirmed session, but the stored one may still be live: revoke
    // with it, so the result says whether the server really ended it.
    let access = data.session?.access ?? null;
    if (!access && error && stored.access && !this._isSessionRejected(error)) {
      access = stored.access;
    }
    const ended = await this._signOut(access);
    // SEC-97: signing out while signed in as a user also ends the support
    // person's own session kept aside (it held a live refresh token).
    await this._discardImpersonator();
    return ended;
  }

  // ── Signing in as a user (support access, RB-49) ──

  /**
   * Who is really acting, when the current session is someone signed in as
   * the user; null otherwise. For the UI (a banner); decisions use the
   * verified token on your server.
   */
  async getImpersonation(): Promise<ScuteImpersonation | null> {
    const { data } = await this._getSession();
    return decodeImpersonation(data.session?.access);
  }

  /**
   * Switch this browser to a session as the user, from the tokens your
   * backend got with admin.impersonateUser(). The current session (the
   * support person's own) is kept aside and comes back on
   * stopImpersonating().
   */
  async beginImpersonation(tokens: ScuteImpersonationTokens) {
    if (!decodeImpersonation(tokens?.access)) {
      return { error: new TechnicalError() };
    }

    const { data } = await this._getSession();
    const own = data.session;
    const key = this._scopedKey("impersonator");
    const kept = own?.status === "authenticated" && !decodeImpersonation(own.access) ? own : null;
    if (kept) {
      // The support person's refresh token: HttpOnly on the server, like the
      // session's own refresh cookie.
      await this.scuteStorage.setItem(
        key,
        JSON.stringify({ access: kept.access, refresh: kept.refresh ?? null }),
        { sameSite: "lax", httpOnly: !isBrowser(), path: "/", expires: kept.refreshExpiresAt ?? kept.accessExpiresAt } as any
      );
    }

    // Nothing of the own session may stay next to the new one (its refresh
    // token would bring the support person back on the next refresh).
    await this.removeSession();
    const session = (await this.setSession({ access: tokens.access, access_expires_at: tokens.access_expires_at })) as AuthenticatedSession;
    const result = await this._signInWithCheck(session);
    if (result.error && kept) {
      // The session as the user didn't take: put the own session back.
      await this.scuteStorage.removeItem(key, { sameSite: "lax", httpOnly: !isBrowser(), path: "/" } as any);
      await this.setSession({
        access: kept.access,
        refresh: kept.refresh,
        access_expires_at: kept.accessExpiresAt?.toString() ?? "",
        refresh_expires_at: kept.refreshExpiresAt?.toString(),
      } as Partial<ScuteTokenPayload>);
    }
    return result;
  }

  /**
   * End the session as the user (the server records it) and bring back the
   * support person's own session, when one was kept aside. Returns false
   * when there was nothing to stop.
   */
  async stopImpersonating(): Promise<boolean> {
    const { data } = await this._getSession();
    const access = data.session?.access;
    const impersonating = !!decodeImpersonation(access);
    const key = this._scopedKey("impersonator");
    const raw = await this.scuteStorage.getItem(key);
    if (!impersonating && !raw) return false;

    if (impersonating) await this._signOut(access);
    await this.scuteStorage.removeItem(key, { sameSite: "lax", httpOnly: !isBrowser(), path: "/" } as any);

    let own: { access?: string; refresh?: string | null } | null = null;
    try {
      own = raw ? JSON.parse(raw) : null;
    } catch {
      own = null;
    }
    if (own?.access) {
      // Through getSession, so an access token that expired meanwhile is
      // refreshed with the kept refresh token.
      await this.setSession({ access: own.access, refresh: own.refresh, access_expires_at: "" });
      const { data: restored } = await this._getSession();
      if (restored.session?.status === "authenticated") {
        const { error } = await this._signInWithCheck(restored.session as AuthenticatedSession);
        if (!error) return true;
      }
    }

    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.SIGNED_OUT, sessionUnAuthenticatedState());
    return true;
  }

  /**
   * The one-time "sign in as this user" hand-off code in a URL (`sct_imp`),
   * or null.
   * @param url - Default `window.location.href`.
   */
  getImpersonationHandoffCode(url?: string | URL) {
    return new URL(url ?? window.location.href).searchParams.get(SCUTE_IMPERSONATION_HANDOFF_PARAM);
  }

  /**
   * Take a session as the user handed to this app by "Sign in as this user"
   * (the dashboard, or `admin.createImpersonationHandoff`): swaps the
   * one-time code for the session and switches to it like
   * {@link beginImpersonation} (the current session is kept aside until
   * stopImpersonating()). The React `AuthContextProvider` does this on its
   * own when the page opens with `?sct_imp=`.
   * @param code - The code; default: read from `window.location.href`.
   */
  async signInWithImpersonationHandoff(code?: string | null) {
    const handoff = code ?? (isBrowser() ? this.getImpersonationHandoffCode() : null);
    if (!handoff) {
      return { error: new InvalidMagicLinkError() };
    }

    const { data, error } = await this.post<ScuteImpersonationTokens>("/impersonation/exchange", { code: handoff });
    if (error) {
      this._reportClientError(error, "impersonation-handoff");
      return { error };
    }

    return this.beginImpersonation(data);
  }

  // ── Trusted devices ──
  //
  // A trusted device skips the "new device" check for the app's
  // device_trust_days. Trusting takes a session from a sign-in that passed
  // MFA; or tick it on the MFA step (verifyMfaChallenge's trustDevice).

  /**
   * The signed-in person's devices, which are trusted, and whether the one
   * this session is on can be trusted (`current_device.can_trust`, else
   * `reason`).
   */
  async listTrustedDevices() {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    return this.get<ScuteTrustedDevices>("/trusted_devices", accessTokenHeader(auth.access));
  }

  /**
   * Trust the device this session signed in from. Refused with
   * `device_trust_off`, `second_factor_required` (the sign-in didn't pass
   * MFA) or `device_unknown` (no device fingerprint).
   */
  async trustThisDevice() {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    const { data, error: trustError } = await this.post<{ device: ScuteTrustedDevice }>(
      "/trusted_devices",
      {},
      accessTokenHeader(auth.access)
    );
    return trustError ? { data: null, error: trustError } : { data: data.device, error: null };
  }

  /**
   * Stop trusting one of the signed-in person's devices.
   * @param id - The device id from listTrustedDevices().
   */
  async untrustDevice(id: UniqueIdentifier) {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    return this.delete(`/trusted_devices/${encodeURIComponent(id)}`, accessTokenHeader(auth.access));
  }

  // ── Consents and data rights (the signed-in person) ──

  /**
   * The signed-in person's consents: the terms (accepted version, whether
   * it is the current one), each purpose and its answer, and the receipts
   * (newest first, up to 100).
   */
  async getMyConsents() {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    return this.get<ScuteConsentState>("/current_user/consents", accessTokenHeader(auth.access));
  }

  /**
   * Accept the current terms and/or grant or withdraw purposes. Records a
   * receipt (source `self_service`) for each change only; answers the new
   * consent state.
   * @param update.acceptTerms - Accept the app's current `legal_version`
   * @param update.purposes - Answers by key, e.g. `{ marketing_email: false }`
   */
  async updateMyConsents(update: ScuteConsentUpdate) {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    return this.put<ScuteConsentState>(
      "/current_user/consents",
      {
        ...(update.acceptTerms !== undefined ? { accept_terms: update.acceptTerms } : null),
        ...(update.purposes ? { purposes: update.purposes } : null),
      },
      accessTokenHeader(auth.access)
    );
  }

  /**
   * The signed-in person's data in this app, as JSON (profile, passkeys,
   * MFA factors, sessions, trusted devices, roles, consents, recent
   * activity). No secrets.
   */
  async exportMyData() {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    return this.get<ScuteDataExport>("/current_user/export", accessTokenHeader(auth.access));
  }

  /**
   * Erase the signed-in person from this app (sends `confirm: "ERASE"`).
   * Needs a recent sign-in (the app's `mfa_reverify_minutes`) or a completed
   * step-up/MFA challenge token in `challenge`; otherwise 403
   * `verification_required` (see needsReverification()). On success the
   * session is gone: it is removed here too (SIGNED_OUT), and the answer is
   * the erasure certificate.
   * @param options.challenge - A completed step-up or MFA challenge's token
   */
  async eraseMyAccount(options: { challenge?: string } = {}) {
    const { data: auth, error } = await this.getAuthToken();
    if (error) {
      return { data: null, error };
    }

    const { data, error: eraseError } = await this.post<{ certificate: ScuteDataErasure }>(
      "/current_user/erase",
      { confirm: "ERASE", ...(options.challenge ? { challenge: options.challenge } : null) },
      accessTokenHeader(auth.access)
    );
    if (eraseError) {
      return { data: null, error: eraseError };
    }

    // The server ended every session of this person: nothing to revoke.
    await this.removeSession();
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.SIGNED_OUT, sessionUnAuthenticatedState());
    return { data, error: null };
  }

  /**
   * Check for an identifier and return the user if any.
   * @param identifier {ScuteIdentifier}
   * @returns {Promise<ScuteUser | null>}
   * @throws {@link TechnicalError}
   */
  async identifierExists(
    identifier: ScuteIdentifier
  ): Promise<ScuteUser | null> {
    const { data, error } = await this._identifierExists(identifier);

    if (error) {
      throw error;
    }

    return data.user;
  }

  /**
   * @internal
   * @see {@link identifierExists}
   */
  protected async _identifierExists(identifier: ScuteIdentifier) {
    const { data, error } = await this.admin.getUserByIdentifier(identifier);

    if (error) {
      return { data: null, error: new TechnicalError() };
    }

    return { data, error: null };
  }

  /**
   * Get the access token from the current session.
   */
  async getAuthToken() {
    return this._currentAuthToken();
  }

  /**
   * Get the user by current session or by an auth token.
   * @param accessToken Auth token.
   */
  async getUser(accessToken?: string | null) {
    if (!accessToken) {
      const { data: authData, error } = await this.getAuthToken();
      if (error) {
        return { data: { user: null }, error };
      }

      accessToken = authData.access;
    }

    return this.getCurrentUser(accessToken);
  }

  /**
   * @param accessToken - Auth token
   * @internal
   * @see {@link getUser}
   */
  protected async getCurrentUser(
    ...params: Parameters<typeof this._getCurrentUser>
  ) {
    // Concurrent calls share one request only when they ask about the same
    // token; a different token is a different user.
    const [accessToken] = params;
    const inFlight = this.getCurrentUserInFlight.get(accessToken);
    if (inFlight) {
      return inFlight;
    }

    const request = this._getCurrentUser(...params);
    this.getCurrentUserInFlight.set(accessToken, request);
    try {
      return await request;
    } finally {
      if (this.getCurrentUserInFlight.get(accessToken) === request) {
        this.getCurrentUserInFlight.delete(accessToken);
      }
    }
  }

  /**
   * @param accessToken - Auth token
   * @internal
   * @see {@link getCurrentUser}
   */
  private async _getCurrentUser(accessToken: string) {
    // SEC-123: another app's session (sibling apps sharing a cookie store)
    // is not a user of this app; not sent upstream.
    if (isTokenForAnotherApp(accessToken, this.appId)) {
      return { data: { user: null }, error: new InvalidAuthTokenError() };
    }

    const { data, error } = await this._getCurrentUserRequest(accessToken);

    if (error) {
      return {
        data: { user: null },
        error: error.code === 401 ? new InvalidAuthTokenError() : error,
      };
    }

    return { data: { user: data.user as NonNullable<ScuteUserData> }, error };
  }

  /**
   * @param accessToken - Auth token
   * @internal
   * @see {@link getUser}
   */
  private async _getCurrentUserRequest(accessToken: string) {
    return this.get<{ user: ScuteUserData | null }>(
      "/current_user",
      accessTokenHeader(accessToken)
    );
  }

  /**
   * Check if webauthn is supported on this device.
   * @returns true if webauthn is supported on this device, false otherwise.
   */
  isWebauthnSupported(): boolean {
    return isWebauthnSupported();
  }

  /**
   * Check if any webauthn device registered on this device with the current user.
   * @returns true if any webauthn credential is registered on this device with the current user, false otherwise.
   * @throws {@link LoginRequiredError}
   */
  async isAnyDeviceRegistered(): Promise<boolean> {
    const { data, error } = await this.getAuthToken();
    const decodedAccess = data?.access ? decodeAccessToken(data.access) : null;

    if (error || !decodedAccess?.userId) {
      throw new LoginRequiredError();
    }

    const credentialIds = await this.getCredentialIds(decodedAccess.userId);
    return credentialIds.length > 0;
  }

  /**
   * Initializes webauthn register.
   * * Needs access token.
   *
   * @param accessToken - Access token
   */
  async webauthnInitializeRegister(accessToken: string) {
    return this._webauthnDeviceRegisterInitializeRequest(accessToken);
  }

  /**
   * Finalizes webauthn register by attempting popup
   * and sending credential to the server.
   * * Needs access token.
   *
   * @param options - Credential creation options
   * @param accessToken - Auth token
   */
  async webauthnFinalizeRegister(
    options: webauthn.CredentialCreationOptionsJSON,
    accessToken: string
  ) {
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.WEBAUTHN_REGISTER_START);
    const decodedToken = decodeAccessToken(accessToken);

    if (!decodedToken) {
      return { data: null, error: new TechnicalError() };
    }

    // No passkey API here (an insecure context or an older browser): say
    // so rather than let the browser call fail with a TypeError.
    if (!passkeysAvailable()) {
      const e = new PasskeysUnavailableError();
      this._reportClientError(e, "webauthn-register-finalize");
      return { data: null, error: e };
    }

    let credential: webauthn.PublicKeyCredentialWithAttestationJSON;
    try {
      credential = await webauthn.create(options);
    } catch (error: any) {
      const e = identifyRegistrationError({
        error,
        options,
      });

      this._reportClientError(e, "webauthn-register-finalize");

      return {
        data: null,
        error: e,
      };
    }

    const { data, error: finalizeError } =
      await this._webauthnDeviceRegisterFinalizeRequest(
        credential,
        accessToken
      );

    if (finalizeError) {
      return { data: null, error: finalizeError };
    }

    this.storeCredentialId(decodedToken.userId, credential.id);

    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.WEBAUTHN_REGISTER_SUCCESS);

    return { data, error: null };
  }

  /**
   * @param accessToken - Auth token
   * @internal
   * @see {@link webauthnInitializeRegister}
   */
  private async _webauthnDeviceRegisterInitializeRequest(accessToken: string) {
    return this.post<{
      options: webauthn.CredentialCreationOptionsJSON["publicKey"];
    }>("/devices/register", undefined, accessTokenHeader(accessToken));
  }

  /**
   * @param credential - Credential Attestation
   * @param accessToken - Auth token
   * @internal
   * @see {@link webauthnFinalizeRegister}
   */
  private async _webauthnDeviceRegisterFinalizeRequest(
    credential: webauthn.PublicKeyCredentialWithAttestationJSON,
    accessToken: string
  ) {
    return this.post<ScuteUserSession>(
      "/devices/finalize",
      credential,
      accessTokenHeader(accessToken)
    );
  }

  /**
   * Initialize webauthn login.
   * @param identifier {ScuteIdentifier}
   */
  async webauthnInitializeLogin(identifier: ScuteIdentifier) {
    return this._webauthnInitializeLoginRequest(identifier);
  }

  /**
   * Finalizes webauthn login by attempting popup
   * and sending credential to the server.
   *
   * @param options {webauthn.CredentialRequestOptionsJSON} - Credential request options
   */
  async webauthnFinalizeLogin(options: webauthn.CredentialRequestOptionsJSON) {
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.WEBAUTHN_VERIFY_START);

    let credential: webauthn.PublicKeyCredentialWithAssertionJSON;
    try {
      credential = await webauthn.get(options);
    } catch (error: any) {
      return {
        data: null,
        error: identifyAuthenticationError({
          error,
          options,
        }),
      };
    }

    const { data, error: finalizeError } =
      await this._webauthnFinalizeLoginRequest(credential);

    if (finalizeError) {
      return { data: null, error: finalizeError };
    }

    // MFA, a contact to confirm or the terms to accept after WebAuthn: no session yet
    if (data && ("mfa_required" in data || "contact_verification_required" in data || "terms_acceptance_required" in data)) {
      return { data: data as any, error: null };
    }

    const tokenPayload = data as ScuteTokenPayload;
    const decodedAccess = decodeAccessToken(tokenPayload.access);
    if (!decodedAccess) {
      return { data: null, error: new TechnicalError() };
    }

    this.storeCredentialId(decodedAccess.userId, credential.id);
    this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.WEBAUTHN_VERIFY_SUCCESS);

    return { data, error: null };
  }

  /**
   * @param identifier {ScuteIdentifier}
   * @internal
   * @see {@link webauthnInitializeLogin}
   */
  private async _webauthnInitializeLoginRequest(identifier: ScuteIdentifier) {
    return this.post<{
      options: webauthn.CredentialRequestOptionsJSON["publicKey"];
    }>("/webauthn/login/initialize", {
      identifier,
    });
  }

  /**
   * @param credential - Credential Attestation
   * @internal
   * @see {@link webauthnFinalizeLogin}
   */
  private async _webauthnFinalizeLoginRequest(
    credential: webauthn.PublicKeyCredentialWithAssertionJSON
  ) {
    return this.post<ScuteTokenPayload | ScuteMfaRequiredResponse | ScuteContactVerificationRequiredResponse | ScuteTermsAcceptanceRequiredResponse>("/webauthn/login/finalize", credential);
  }

  /**
   *
   * @param userId {UniqueIdentifier}
   * @param options - Webauthn credential request options
   * @returns true if the credential id is not found in the browser and server.
   */
  private async _webauthnIsNewDevice(
    userId: UniqueIdentifier,
    options: webauthn.CredentialRequestOptionsJSON["publicKey"]
  ): Promise<boolean> {
    const credentialIds = await this.getCredentialIds(userId);

    const isNewDevice =
      credentialIds.length === 0 ||
      !options?.allowCredentials?.some((credential) =>
        credentialIds.includes(credential.id)
      );
    return isNewDevice;
  }

  /**
   * Send login magic link and emit the pending event.
   * @param identifier {ScuteIdentifier}
   * @param webauthnEnabled {boolean} - Magic link token includes this in the payload
   * @param emitEvent {boolean} - Emit pending event. Default true.
   */
  async sendLoginMagicLink(
    identifier: ScuteIdentifier,
    webauthnEnabled?: boolean,
    emitEvent: boolean = true
  ) {
    const response = await this._sendLoginMagicLink(
      identifier,
      webauthnEnabled
    );

    if (!response.error && emitEvent) {
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MAGIC_PENDING);
    }

    return response;
  }

  /**
   * Send login magic link.
   * @param identifier {ScuteIdentifier}
   * @param webauthnEnabled {boolean}
   * @internal
   * @see {@link sendLoginMagicLink}
   */
  private async _sendLoginMagicLink(
    identifier: ScuteIdentifier,
    webauthnEnabled?: boolean
  ) {
    return this._sendMagicLinkRequest(
      identifier,
      "login",
      undefined,
      webauthnEnabled
    );
  }

  /**
   * Send register magic link and emit the pending event.
   * @param identifier {ScuteIdentifier}
   * @param webauthnEnabled {boolean}
   * @param emitEvent {boolean} - Emit pending event. Default true.
   */
  async sendRegisterMagicLink(
    identifier: ScuteIdentifier,
    userMeta?: UserMeta,
    webauthnEnabled?: boolean,
    emitEvent: boolean = true
  ) {
    const { data, error } = await this._sendRegisterMagicLink(
      identifier,
      userMeta,
      webauthnEnabled
    );

    if (error) {
      return { data: null, error };
    }

    if (emitEvent) {
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.MAGIC_PENDING);
    }

    return { data, error: null };
  }

  /**
   * Send register magic link.
   * @param identifier {ScuteIdentifier}
   * @param userMeta {UserMeta}
   * @param webauthnEnabled {boolean}
   * @internal
   * @see {@link sendRegisterMagicLink}
   */
  private async _sendRegisterMagicLink(
    identifier: ScuteIdentifier,
    userMeta?: UserMeta,
    webauthnEnabled?: boolean
  ) {
    return this._sendMagicLinkRequest(
      identifier,
      "register",
      userMeta,
      webauthnEnabled
    );
  }

  /**
   * Send magic link request.
   * @internal
   * @see {@link sendLoginMagicLink}
   * @see {@link sendRegisterMagicLink}
   */
  private async _sendMagicLinkRequest(
    identifier: ScuteIdentifier,
    method: "register" | "login" = "login",
    userMeta?: UserMeta,
    webauthnEnabled = isWebauthnSupported()
  ) {
    return this.post<ScuteMagicLinkIdResponse>(`/magic_links/${method}`, {
      identifier,
      ...(method === "register" ? { user_meta: userMeta } : null),
      webauthn_enabled: webauthnEnabled ?? isWebauthnSupported(),
    });
  }

  /**
   * Get access token if the magic link consumed.
   * @param id Magic link status id
   */
  async getMagicLinkStatus(id: UniqueIdentifier) {
    return this.post<
      | ScuteTokenPayload
      | ScuteMfaRequiredResponse
      | ScuteContactVerificationRequiredResponse
      | ScuteTermsAcceptanceRequiredResponse
      | ScuteVerificationRequiredResponse
      | { message?: string }
    >("/magic_links/status", {
      id,
    });
  }

  /**
   * Send login OTP and emit the pending event.
   * @param identifier {ScuteIdentifier}
   * @param webauthnEnabled {boolean}
   * @param emitEvent {boolean} - Emit pending event. Default true.
   */
  async sendLoginOtp(
    identifier: ScuteIdentifier,
    webauthnEnabled?: boolean,
    emitEvent: boolean = true
  ) {
    const response = await this._sendLoginOtp(identifier, webauthnEnabled);

    if (!response.error && emitEvent) {
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.OTP_PENDING);
    }

    return response;
  }

  /**
   * Send login OTP.
   * @param identifier {ScuteIdentifier}
   * @param webauthnEnabled {boolean}
   * @internal
   * @see {@link sendLoginOtp}
   */
  private async _sendLoginOtp(
    identifier: ScuteIdentifier,
    webauthnEnabled?: boolean
  ) {
    return this._sendOtpRequest(
      identifier,
      "login",
      undefined,
      webauthnEnabled
    );
  }

  /**
   * Send register OTP and emit the pending event.
   * @param identifier {ScuteIdentifier}
   * @param userMeta {UserMeta}
   * @param webauthnEnabled {boolean}
   * @param emitEvent {boolean} - Emit pending event. Default true.
   */
  async sendRegisterOtp(
    identifier: ScuteIdentifier,
    userMeta?: UserMeta,
    webauthnEnabled?: boolean,
    emitEvent: boolean = true
  ) {
    const response = await this._sendRegisterOtp(
      identifier,
      userMeta,
      webauthnEnabled
    );

    if (!response.error && emitEvent) {
      this.emitAuthChangeEvent(AUTH_CHANGE_EVENTS.OTP_PENDING);
    }

    return response;
  }

  /**
   * Send register OTP.
   * @param identifier {ScuteIdentifier}
   * @param userMeta {UserMeta}
   * @param webauthnEnabled {boolean}
   * @internal
   * @see {@link sendRegisterOtp}
   */
  private async _sendRegisterOtp(
    identifier: ScuteIdentifier,
    userMeta?: UserMeta,
    webauthnEnabled?: boolean
  ) {
    return this._sendOtpRequest(
      identifier,
      "register",
      userMeta,
      webauthnEnabled
    );
  }

  /**
   * Send OTP request.
   * @param identifier {ScuteIdentifier}
   * @param method {string} - "login" or "register"
   * @param userMeta {UserMeta}
   * @param webauthnEnabled {boolean}
   * @internal
   * @see {@link sendLoginOtp}
   * @see {@link sendRegisterOtp}
   */
  private async _sendOtpRequest(
    identifier: ScuteIdentifier,
    method: "login" | "register",
    userMeta?: UserMeta,
    webauthnEnabled?: boolean
  ) {
    return this.post<ScuteOtpResponse>(`/otps/login`, {
      identifier,
      ...(method === "register" ? { user_meta: userMeta } : null),
      webauthn_enabled: webauthnEnabled ?? isWebauthnSupported(),
    });
  }

  /**
   * Update user meta for the current user.
   * @param meta {UserMeta}
   */
  async updateUserMeta(meta: UserMeta) {
    const { data, error } = await this.getAuthToken();

    if (error) {
      this._reportClientError(error, "update_user_meta");
      return { data: null, error };
    }

    return this._updateUserMeta(meta, data.access);
  }

  /**
   * List the current user's verified alternate phone numbers.
   */
  async listAlternatePhones() {
    const { data, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "list_alternate_phones");
      return { data: null, error };
    }
    return this.get<{
      alternate_phones: Array<{
        phone: string;
        label?: string | null;
        verified_at?: string | null;
        usable_for_login?: boolean;
      }>;
    }>("/current_user/alternate_phones", accessTokenHeader(data.access));
  }

  /**
   * Start registering an alternate phone. Server sends an SMS OTP to the
   * supplied phone; the phone only lands on the user row after verify with
   * the returned challenge token.
   * @param phone - phone number (E.164 preferred; 10-digit US accepted)
   * @param label - optional friendly label ("work", "family", ...)
   */
  async addAlternatePhone(phone: string, label?: string) {
    const { data, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "add_alternate_phone");
      return { data: null, error };
    }
    return this.post<{ challenge_token: string; phone: string; label?: string }>(
      "/current_user/alternate_phones",
      { phone, label },
      accessTokenHeader(data.access)
    );
  }

  /**
   * Verify the SMS OTP challenge returned by addAlternatePhone. On success
   * the phone is appended to the user's alternate_phones list.
   *
   * Uses the current-user-scoped verify endpoint rather than the generic
   * /challenges/:token/verify (which requires an API key). The end user's
   * access token is sufficient here — the server checks the challenge
   * belongs to the caller AND was created with the register_alternate_phone
   * intent before accepting the code.
   */
  async verifyAlternatePhoneChallenge(challengeToken: string, code: string) {
    const { data, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "verify_alternate_phone");
      return { data: null, error };
    }
    return this.post(
      "/current_user/alternate_phones/verify",
      { challenge_token: challengeToken, code },
      accessTokenHeader(data.access)
    );
  }

  /**
   * Remove an alternate phone (no re-verification required).
   * @param phone - E.164 phone string
   */
  async removeAlternatePhone(phone: string) {
    const { data, error } = await this.getAuthToken();
    if (error) {
      this._reportClientError(error, "remove_alternate_phone");
      return { data: null, error };
    }
    return this.delete(
      `/current_user/alternate_phones/${encodeURIComponent(phone)}`,
      accessTokenHeader(data.access)
    );
  }

  /**
   * Update user meta.
   * @param meta {UserMeta} - Meta fields
   * @param accessToken - Access Token
   * @see {@link updateUserMeta}
   */
  protected async _updateUserMeta(meta: UserMeta, accessToken: string) {
    return this.patch<{ user: ScuteUserData }>(
      "/current_user/meta",
      {
        user_meta: meta,
      },
      accessTokenHeader(accessToken)
    );
  }

  /**
   * Confirm invite.
   * @param token Magic link token
   * @param userMeta {UserMeta} Meta fields
   */
  async confirmInvite(token: string, userMeta: UserMeta) {
    return this._confirmInvite(token, userMeta);
  }

  /**
   * Confirm invite.
   * @param token Magic link token
   * @param userMeta {UserMeta} Meta fields
   * @see {@link confirmInvite}
   */
  protected async _confirmInvite(token: string, userMeta?: UserMeta) {
    return this.post<ScuteTokenPayload>("/magic_links/confirm_invite", {
      token,
      user_meta: userMeta,
    });
  }

  /**
   * Revoke the specific session of the current user.
   * @param id Session ID
   * @param credentialId (Optional) credentialId
   */
  async revokeSession(
    id: UniqueIdentifier,
    credentialId?: UniqueIdentifier | null
  ) {
    const { data: authData, error } = await this.getAuthToken();

    if (error) {
      this._reportClientError(error, "revoke-session");
      return { data: null, error };
    }

    if (!credentialId) {
      const { data } = await this.listUserSessions();
      if (data) {
        const session = data.find((session) => session.id === id);
        if (session?.credential_id) {
          credentialId = session.credential_id;
        }
      }
    }

    if (credentialId) {
      const decodedAccess = decodeAccessToken(authData.access);
      if (decodedAccess?.userId) {
        await this.deleteCredentialId(decodedAccess.userId, credentialId);
      }
    }

    return this._revokeSession(id, authData.access);
  }

  /**
   * Revoke session.
   * @param id Session ID
   * @param accessToken Access Token
   * @see {@link revokeSession}
   */
  protected async _revokeSession(id: UniqueIdentifier, accessToken: string) {
    return this.delete(
      `/sessions/${encodeURIComponent(id)}`,
      accessTokenHeader(accessToken)
    );
  }

  /**
   * Remove the specific device credential for the current user
   * @param id Device Credential ID
   */
  async removeDeviceCredential(id: UniqueIdentifier) {
    const { data: authData, error } = await this.getAuthToken();

    if (error) {
      this._reportClientError(error, "magiclink-verify");
      return { data: null, error };
    }

    return this._removeDeviceCredential(id, authData.access);
  }

  /**
   * Remove Device credential.
   * @param id Device Credential ID
   * @param accessToken Access Token
   * @see {@link removeDeviceCredential}
   */
  protected async _removeDeviceCredential(
    id: UniqueIdentifier,
    accessToken: string
  ) {
    return this.delete(
      `/devices/${encodeURIComponent(id)}`,
      accessTokenHeader(accessToken)
    );
  }

  /**
   * Get all sessions for the authenticated user.
   */
  async listUserSessions() {
    const { data, error } = await this.getAuthToken();

    if (error) {
      return { data: null, error };
    }

    return this._userSessionsRequest(data.access);
  }

  /**
   * Get all user sessions.
   * @param accessToken Access Token
   */
  protected async _userSessionsRequest(accessToken: string) {
    return this.get<ScuteUserSession[]>(
      "/sessions",
      accessTokenHeader(accessToken)
    );
  }

  /**
   * @internal
   * @see {@link refreshSession}
   */
  protected async _refreshRequest(jwt: string) {    
    return this.post<ScuteTokenPayload>(
      "/tokens/refresh",
      null,
      refreshTokenHeaders(jwt)
    );
  }

  /**
   * Emit an auth event so it can be listened to with onAuthStateChange.
   * @param event {AuthChangeEvent}
   * @param session {Session}
   * @param user {ScuteUserData}
   * @internal
   * @see {@link onAuthStateChange}
   */
  protected emitAuthChangeEvent(
    event: AuthChangeEvent,
    session?: Session | null,
    user?: ScuteUserData | null
  ) {
    // The refresh token never leaves the session layer: listeners and the
    // cross-tab channel get the session without it.
    const shared = session && "refresh" in session && session.refresh
      ? ({ ...session, refresh: undefined } as Session)
      : session;
    this.emitter.emit(INTERNAL_EVENTS.AUTH_STATE_CHANGED, {
      event,
      session: shared,
      user,
    });
  }

  /**
   * Error reporting.
   * @param error {Error}
   * @param label {string} label for the error report
   * @internal
   * @see {@link _reportError}
   */
  private async _reportClientError(error: Error, label?: string) {
    if (error instanceof BaseHttpError) {
      return;
    }

    // Decide before touching the session: getSession() below can hit the
    // network, and nothing is sent when reporting is off or outside a browser.
    if (!this.reportErrors || !isBrowser()) {
      return;
    }

    try {
      const session = await this.getSession();
      const userId = session?.data.user?.id;
      await this._reportError(error, userId, undefined, label);
    } catch (error) {
      console.warn("Error reporting failed", error);
    }
  }
}

/**
 * Create a new ScuteClient.
 * @returns {ScuteClient}
 */
/** How long a request waits for the device fingerprint before going without it. */
const FINGERPRINT_WAIT_MS = 2000;

/**
 * The suggestion a sign-in brought with its session: the grace period, or
 * optional MFA whose factors the app no longer accepts (D17).
 */
export const mfaEnrollmentSuggestionOf = (payload: unknown): ScuteMfaEnrollmentSuggestion => {
  const answer = (payload ?? {}) as Record<string, any>;
  return {
    mfa_grace_days_remaining: typeof answer.mfa_grace_days_remaining === "number" ? answer.mfa_grace_days_remaining : undefined,
    available_methods: Array.isArray(answer.available_methods) ? answer.available_methods : [],
    mfa_factor_not_allowed: answer.mfa_factor_not_allowed === true,
    mfa_setup_prompt: answer.mfa_setup_prompt === true,
  };
};

/** A sign-in's setup-only pass, as a header (D18). */
const setupTokenHeader = (setupToken: string) => ({ [SCUTE_SETUP_TOKEN_HEADER]: setupToken });

/** Whether an API answer is attack protection asking for a code first (202). */
const isVerificationRequired = (payload: unknown): payload is ScuteVerificationRequiredResponse =>
  !!payload && typeof payload === "object" &&
  (payload as { verification_required?: unknown }).verification_required === true;

/** Whether a sign-in answer is a step to take (the terms, MFA or a contact to confirm). */
const isSignInStep = (data: object): data is ScuteSignInStep =>
  ("termsAcceptanceRequired" in data && !!(data as { termsAcceptanceRequired?: boolean }).termsAcceptanceRequired) ||
  ("mfaRequired" in data && !!(data as { mfaRequired?: boolean }).mfaRequired) ||
  ("contactVerificationRequired" in data && !!(data as { contactVerificationRequired?: boolean }).contactVerificationRequired);

export const createClient = (
  ...params: ConstructorParameters<typeof ScuteClient>
) => new ScuteClient(...params);

export default ScuteClient;
