import type { ValueOf } from "type-fest";

import type { ScuteUserData } from "./types/scute";
import type { Session } from "./types/session";

export const AUTH_CHANGE_EVENTS = {
  SIGNED_IN: "signed_in",
  SIGNED_OUT: "signed_out",
  INITIAL_SESSION: "initial_session",
  SESSION_REFETCH: "session_refetch",
  SESSION_EXPIRED: "session_expired",
  TOKEN_REFRESHED: "token_refreshed",
  MAGIC_PENDING: "magic_pending",
  MAGIC_NEW_DEVICE_PENDING: "magic_new_device_pending",
  MAGIC_VERIFIED: "magic_verified",
  MAGIC_VERIFIED_OAUTH: "magic_verified_oauth",
  WEBAUTHN_REGISTER_START: "webauthn_register_start",
  WEBAUTHN_REGISTER_SUCCESS: "webauthn_register_success",
  WEBAUTHN_VERIFY_START: "webauthn_verify_start",
  WEBAUTHN_VERIFY_SUCCESS: "webauthn_verify_success",
  OTP_PENDING: "otp_pending",
  OTP_NEW_DEVICE_PENDING: "otp_new_device_pending",
  MFA_REQUIRED: "mfa_required",
  MFA_ENROLLMENT_REQUIRED: "mfa_enrollment_required",
  MFA_ENROLLMENT_SUGGESTED: "mfa_enrollment_suggested",
  MFA_VERIFIED: "mfa_verified",
  /** Attack protection asks for a code before a magic link sign-in goes on. */
  VERIFICATION_REQUIRED: "verification_required",
  /**
   * The app wants an email or phone confirmed before the sign-in goes on
   * (D15): see `pendingContactVerification`.
   */
  CONTACT_VERIFICATION_REQUIRED: "contact_verification_required",
  /**
   * The app wants its current terms accepted before the sign-in goes on:
   * see `pendingTermsAcceptance` and acceptTerms.
   */
  TERMS_ACCEPTANCE_REQUIRED: "terms_acceptance_required",
} as const;

/**
 * Events that carry the real session state: onAuthStateChange resolves the
 * session for these before calling listeners. Every other event (OTP_PENDING,
 * MFA_REQUIRED, ...) is delivered with an unauthenticated placeholder and a
 * null user, so it must not overwrite a session.
 */
export const SESSION_EVENTS: readonly AuthChangeEvent[] = [
  AUTH_CHANGE_EVENTS.INITIAL_SESSION,
  AUTH_CHANGE_EVENTS.SESSION_EXPIRED,
  AUTH_CHANGE_EVENTS.SESSION_REFETCH,
  AUTH_CHANGE_EVENTS.TOKEN_REFRESHED,
  AUTH_CHANGE_EVENTS.SIGNED_IN,
  AUTH_CHANGE_EVENTS.SIGNED_OUT,
  AUTH_CHANGE_EVENTS.WEBAUTHN_REGISTER_START,
  AUTH_CHANGE_EVENTS.WEBAUTHN_REGISTER_SUCCESS,
];

export type AuthChangeEvent = ValueOf<typeof AUTH_CHANGE_EVENTS>;

const AUTH_STATE_CHANGED = "authStateChanged";

export const INTERNAL_EVENTS = {
  AUTH_STATE_CHANGED,
} as const;

export type InternalEvent = {
  [AUTH_STATE_CHANGED]: {
    event: AuthChangeEvent;
    session?: Session | null;
    user?: ScuteUserData | null;
    _broadcasted?: boolean;
  };
};

export const SCUTE_BROADCAST_CHANNEL = "sct_broadcast";
export const SCUTE_MAGIC_PARAM = "sct_magic";
export const SCUTE_SKIP_PARAM = "sct_sk";
export const SCUTE_ID_VERIFICATION_PARAM = "sct_idv";
export const SCUTE_OAUTH_PKCE_PARAM = "sct_oauth";
/** A one-time "sign in as this user" hand-off code (support access). */
export const SCUTE_IMPERSONATION_HANDOFF_PARAM = "sct_imp";
export const SCUTE_CRED_STORAGE_KEY = "sct_cred_data";
export const SCUTE_LAST_LOGIN_STORAGE_KEY = "sct_last_login";

export const SCUTE_ACCESS_STORAGE_KEY = "sc-access-token";
export const SCUTE_REFRESH_STORAGE_KEY = "sc-refresh-token";
export const SCUTE_REMEMBER_STORAGE_KEY = "sc-remember-me";

export const _SCUTE_ACCESS_HEADER = "X-Authorization";
export const _SCUTE_REFRESH_HEADER = "X-Refresh-Token";

/**
 * The header that carries a sign-in's setup-only pass (`setup_token`): it
 * sets up a second factor (D18) on the MFA enroll routes, and finishes the
 * terms step (`/sign_in/terms`).
 */
export const SCUTE_SETUP_TOKEN_HEADER = "X-Scute-Setup-Token";
