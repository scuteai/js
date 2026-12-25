import { supported as _isWebauthnSupported } from "./webauthn";
import _jwtDecode from "jwt-decode";
import { _SCUTE_ACCESS_HEADER, _SCUTE_REFRESH_HEADER } from "./constants";
import {
  _ScuteAccessPayload,
  _ScuteMagicLinkTokenPayload,
} from "./types/internal";
import type { ScuteImpersonation, ScuteImpersonationActor, ScuteUser } from "./types/scute";

export const jwtDecode = _jwtDecode;

export const isBrowser = () =>
  typeof window !== "undefined" &&
  typeof window.document !== "undefined" &&
  typeof window.document.createElement !== "undefined";

/**
 * `window.localStorage`, or null when there is none or when reading it throws
 * (storage blocked by the browser, sandboxed iframes, some privacy modes).
 */
export const getLocalStorage = (): Storage | null => {
  try {
    return typeof window !== "undefined" && window.localStorage
      ? window.localStorage
      : null;
  } catch {
    return null;
  }
};

export const isMaybePhoneNumber = (phone: string) => {
  // At least one digit: punctuation or whitespace alone is not a number.
  const phoneRegex = /^\+?[\d()-]*\d[\d()-]*$/;
  return phone && phoneRegex.test(phone.replace(/\s+/g, ""));
};

export class Deferred<T> {
  promise: Promise<T>;
  resolve!: (value: T) => void;
  reject!: (error?: Error) => void;

  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

// https://github.com/MasterKale/SimpleWebAuthn/blob/9757b8172d8d025eade46bd62be0e6c3c2216ea3/packages/browser/src/helpers/isValidDomain.ts
/**
 * A simple test to determine if a hostname is a properly-formatted domain name
 *
 * A "valid domain" is defined here: https://url.spec.whatwg.org/#valid-domain
 *
 * Regex sourced from here:
 * https://www.oreilly.com/library/view/regular-expressions-cookbook/9781449327453/ch08s15.html
 */
export function isValidDomain(hostname: string): boolean {
  return (
    // Consider localhost valid as well since it's okay wrt Secure Contexts
    hostname === "localhost" ||
    /^([a-z0-9]+(-[a-z0-9]+)*\.)+[a-z]{2,}$/i.test(hostname)
  );
}

/**
 * Checks if the webauthn is supported in the browser
 */
export const isWebauthnSupported = () => isBrowser() && _isWebauthnSupported();

/**
 * RB-49: who is really acting, when this access token is a session someone
 * started as the user. Reads the token without verifying it: fine for the
 * UI, never for a decision.
 */
export const decodeImpersonation = (accessToken?: string | null): ScuteImpersonation | null => {
  if (!accessToken) return null;
  try {
    const payload = jwtDecode<{ imp?: boolean; act?: ScuteImpersonationActor; exp?: number }>(accessToken);
    if (payload.imp !== true || !payload.act || !payload.exp) return null;

    return { actor: payload.act, expiresAt: new Date(payload.exp * 1000) };
  } catch {
    return null;
  }
};

/**
 * RB-49: the context to send with a server-side authorization check made for
 * a request, so permissions marked "not while impersonating" are refused.
 * Pass the claims of the access token you VERIFIED for this request.
 *
 *     await scute.admin.authzCheck({ userId, action: "close", resource: "account",
 *                                    context: impersonationContext(claims) });
 */
export const impersonationContext = (claims?: { imp?: unknown; act?: unknown } | null): Record<string, unknown> =>
  claims?.imp === true ? { impersonated: true, actor: claims.act ?? "unknown" } : {};

/**
 * True when an MFA change was refused because the user has to verify again:
 * sign in again, or retry with a completed verification's token
 * (`challenge`). Removing a method, new backup codes, and adding another
 * method need it once the sign-in is older than the app's
 * mfa_reverify_minutes (default 10).
 */
export const needsReverification = (error: unknown): boolean =>
  (error as { json?: { error_code?: string } } | null)?.json?.error_code === "verification_required";

/** A JWT `exp`: a finite, positive number of seconds. */
const isNumericExp = (exp: unknown): exp is number =>
  typeof exp === "number" && Number.isFinite(exp) && exp > 0;

export const decodeAccessToken = (accessToken: string) => {
  try {
    const payload = jwtDecode<_ScuteAccessPayload>(accessToken);
    if (!isNumericExp(payload.exp) || !payload.uuid) {
      return null;
    }

    return {
      expiresAt: new Date(payload.exp * 1000),
      userId: payload.uuid as string,
    };
  } catch {
    return null;
  }
};

/** The API's public app ids start with this (App::PUBLIC_ID_PREFIX). */
const PUBLIC_APP_ID_PREFIX = "app_";

/**
 * SEC-123: true when a session token (access or refresh) was issued for a
 * different app than `appId`, by its `aid` claim (the issuing app's public
 * id). Decided only when both name a public app id (`app_…`): a client
 * configured with an app's internal id, or a token without `aid`, cannot be
 * compared here and is left to the API, which refuses another app's token
 * (401 token_app_mismatch).
 */
export const isTokenForAnotherApp = (
  token: string | null | undefined,
  appId: unknown
): boolean => {
  if (!token) return false;
  const expected = appId === undefined || appId === null ? "" : String(appId);
  if (!expected.startsWith(PUBLIC_APP_ID_PREFIX)) return false;
  try {
    const { aid } = jwtDecode<{ aid?: unknown }>(token);
    if (typeof aid !== "string" || !aid.startsWith(PUBLIC_APP_ID_PREFIX)) return false;
    return aid !== expected;
  } catch {
    return false;
  }
};

export const decodeRefreshToken = (refreshToken: string) => {
  try {
    const payload = jwtDecode<_ScuteAccessPayload>(refreshToken);
    if (!isNumericExp(payload.exp)) {
      return null;
    }

    return {
      expiresAt: new Date(payload.exp * 1000),
    };
  } catch {
    return null;
  }
};

export const decodeMagicLinkToken = (
  token: string
): _ScuteMagicLinkTokenPayload | null => {
  try {
    const payload = jwtDecode<_ScuteMagicLinkTokenPayload>(token);
    if (payload.uuid === undefined) {
      return null;
    }

    return {
      uuid: payload.uuid,
      user_status: payload.user_status,
      webauthnEnabled: payload.webauthnEnabled,
      email: payload.email,
    };
  } catch {
    return null;
  }
};

export const getMagicLinkTokenPayloadFromUser = (
  user: ScuteUser
): _ScuteMagicLinkTokenPayload => {
  return {
    uuid: user.id,
    user_status: user.status,
    webauthnEnabled: user.webauthn_enabled,
    email: user.email ?? undefined,
  };
};

/**
 * Get access token header object.
 */
export const accessTokenHeader = (jwt: string | null): HeadersInit => {
  if (!jwt) return {};

  return {
    [_SCUTE_ACCESS_HEADER]: jwt,
  };
};

/**
 * Get refresh token headers object.
 */
export const refreshTokenHeaders = (jwt: string | null): HeadersInit => {
  if (!jwt) return {};

  return {
    [_SCUTE_REFRESH_HEADER]: jwt,
  };
};

/**
 * Returns `value` when it is an absolute http: or https: URL, otherwise
 * undefined. Used for URLs the server hands back for the app to navigate to.
 */
export const httpUrlOrUndefined = (value: unknown): string | undefined => {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Removes Scute's one-time sign-in tokens from a URL: the magic-link token,
 * the OAuth/SAML handoff token, the sign-in-as-user hand-off code and the
 * skip flag. Call it synchronously as
 * soon as a token is read, before any await, so the token can't stay in
 * browser history (or in referrers) if verification fails. SAML SSO and
 * social OAuth both land with `sct_oauth`, so it matters for SSO too.
 */
export const scrubAuthTokensFromUrl = (href: string): string => {
  const url = new URL(href);
  for (const param of ["sct_magic", "sct_oauth", "sct_imp", "sct_sk"]) {
    url.searchParams.delete(param);
  }
  return url.toString();
};
