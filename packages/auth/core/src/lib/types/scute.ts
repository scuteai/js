import type { UniqueIdentifier } from "./general";

export type ScuteActivity = {
  id: UniqueIdentifier;
  email: string;
  user_id: string;
  event_type: string;
  timestamp: string;
  ip_address: string;
  user_agent: string;
} & Record<string, unknown>;

export type ScuteOAuthProviderConfig = {
  provider: string;
  name: string;
  icon: string;
  color?: string;
};

/**
 * Home-realm discovery result for a SAML SSO email domain. Returned by
 * GET /v1/auth/saml/discover when the email's domain maps to a verified,
 * enabled workspace SAML config.
 */
export type ScuteSsoDiscovery = {
  workspace_id: UniqueIdentifier;
  saml_login_url: string;
  enforce_sso: boolean;
};

export type ScuteAppData = {
  id: UniqueIdentifier;
  name: string;
  created_at: string;
  updated_at: string;
  origin: string;
  callback_url: string;
  login_url: string;
  logo: string;
  logo_dark: string;
  public_key: any; // TODO
  profile_management: boolean;
  public_signup: boolean;
  access_expiration: number;
  refresh_expiration: number;
  refresh_payload: boolean;
  auto_refresh: boolean;
  magic_link_expiration: number;
  session_timeout: number;
  scute_branding: boolean;
  allowed_identifiers: ScuteIdentifierType[];
  required_identifiers: ScuteIdentifierType[];
  email_auth_type: "magic" | "otp";
  default_language: string;
  user_meta_data_schema: ScuteUserMetaDataSchema[];
  oauth_providers?: ScuteOAuthProviderConfig[];
  passkeys_enabled?: boolean;
  /** Whether people may trust a device on the MFA step ("Trust this device"). */
  device_trust_enabled?: boolean;
  /** How long a trusted device skips the new-device check, in days. */
  device_trust_days?: number;
  /** "required", "optional" or "disabled". */
  mfa_policy?: "required" | "optional" | "disabled";
  /** The second factors the app accepts ("totp", "sms", "email", "backup_codes"), as set on its Authentication page. */
  mfa_methods_allowed?: string[];
  /**
   * With `mfa_policy` "optional": ask people without a second factor to
   * set one up right after they sign in ("Ask users without a second
   * factor to set one up"). The sign-in answer then carries
   * `mfa_enrollment_suggested` with `mfa_setup_prompt: true`.
   */
  mfa_setup_prompt?: boolean;
  /** Terms of service link, or null. */
  terms_url?: string | null;
  /** Privacy policy link, or null. */
  privacy_url?: string | null;
  /**
   * Version of the terms + privacy pair. Changing it asks everyone to
   * accept again at their next sign-in (with `terms_acceptance_required`).
   */
  legal_version?: string | null;
  /**
   * A sign-in gets no session until the person has accepted the current
   * `legal_version`: it answers `terms_acceptance_required` (acceptTerms).
   */
  terms_acceptance_required?: boolean;
  /** Optional consents people can grant or withdraw (e.g. marketing email). */
  consent_purposes?: ScuteConsentPurpose[];
  base_url: string;
};

/** An optional consent the app asks for, e.g. `{ key: "marketing_email", label: "Product news by email" }`. */
export type ScuteConsentPurpose = {
  /** Matches `^[a-z0-9_]{1,40}$`. */
  key: string;
  label: string;
  description?: string | null;
};

/** A purpose on the sign-in's terms step, with what the person answered last. */
export type ScuteSignInConsentPurpose = ScuteConsentPurpose & { granted: boolean };

/**
 * The app wants its current terms accepted before the sign-in goes on. Runs
 * before the contact and MFA steps. Finish it with acceptTerms.
 */
export type ScuteTermsAcceptanceRequiredResponse = {
  terms_acceptance_required: true;
  app_user_id: string;
  setup_token: string;
  setup_expires_at?: string;
  legal: {
    terms_url: string | null;
    privacy_url: string | null;
    version: string | null;
    purposes: ScuteSignInConsentPurpose[];
  };
};

/** One grant or withdrawal (append-only; kept after an erase). */
export type ScuteConsentReceipt = {
  id: UniqueIdentifier;
  kind: "terms" | "purpose";
  /** "terms", or the purpose key. */
  key: string;
  /** The `legal_version` accepted (terms only). */
  version: string | null;
  granted: boolean;
  source: "sign_in" | "self_service" | "api" | "dashboard";
  ip: string | null;
  user_agent: string | null;
  created_at: string;
};

/** A purpose and the person's current answer. Never answered: `granted: false, updated_at: null`. */
export type ScutePurposeConsent = ScuteConsentPurpose & {
  granted: boolean;
  updated_at: string | null;
};

/** A person's consents: terms, purposes, and receipts (newest first, up to 100). */
export type ScuteConsentState = {
  terms: {
    required: boolean;
    current_version: string | null;
    accepted_version: string | null;
    accepted_at: string | null;
    up_to_date: boolean;
    terms_url: string | null;
    privacy_url: string | null;
  };
  purposes: ScutePurposeConsent[];
  history: ScuteConsentReceipt[];
};

/** Purpose answers by key, e.g. `{ marketing_email: true }`. Unknown keys are ignored. */
export type ScuteConsentPurposeAnswers = Record<string, boolean>;

/** What a signed-in person changes (updateMyConsents). Only changes are recorded. */
export type ScuteConsentUpdate = {
  acceptTerms?: boolean;
  purposes?: ScuteConsentPurposeAnswers;
};

/** Consent collected elsewhere, recorded with the secret key (admin.recordUserConsents). */
export type ScuteConsentRecordParams = {
  acceptTerms?: boolean;
  /** The `legal_version` accepted. Default: the current one. */
  version?: string;
  purposes?: ScuteConsentPurposeAnswers;
  /** "api" (default) or "dashboard". */
  source?: "api" | "dashboard";
};

/** A person's data in an app (export format version 1). Holds no secrets. */
export type ScuteDataExport = {
  export_version: number;
  generated_at: string;
  app: { id: UniqueIdentifier; name: string };
  user: {
    id: UniqueIdentifier;
    external_id: string | null;
    status: string;
    created_at: string;
    last_signed_in_at: string | null;
    email: string | null;
    email_confirmed_at: string | null;
    phone: string | null;
    phone_confirmed_at: string | null;
    name: string | null;
    alternate_phones: unknown[];
    meta: Record<string, unknown>;
    notification_opt_outs: unknown[];
  };
  passkeys: Array<{ id: UniqueIdentifier; name: string | null; created_at: string; last_used_at: string | null }>;
  mfa_factors: Array<{ method: string; verified: boolean; created_at: string }>;
  sessions: Array<{ id: UniqueIdentifier; type: string; user_agent: string | null; created_at: string; last_used_at: string | null }>;
  trusted_devices: Array<{ id: UniqueIdentifier; created_at: string; expires_at: string | null }>;
  roles: string[];
  consents: ScuteConsentState;
  /** The last 1000 audit events about this person in this app. */
  activity: Array<{ event: string; at: string; ip: string | null; description: string | null }>;
};

/** The certificate of an erase (stored without any email or phone). */
export type ScuteDataErasure = {
  id: UniqueIdentifier;
  app_id: UniqueIdentifier;
  app_user_id: UniqueIdentifier;
  user_id: UniqueIdentifier;
  source: "self_service" | "api" | "dashboard";
  requested_by: { type: "user" } | { type: "api_key" } | { type: "member"; id: string };
  /** False when another app in the workspace still uses the identity. */
  identity_erased: boolean;
  /** "used_by_other_apps" when the identity was kept, else null. */
  identity_kept_reason: string | null;
  removed: {
    sessions: number;
    passkeys: number;
    mfa_factors: number;
    trusted_devices: number;
    roles: number;
    oauth_grants: number;
    challenges_scrubbed: number;
  } & Record<string, number>;
  /** Kept on purpose, e.g. ["consent_receipts", "audit_log"]. */
  retained: string[];
  erased_at: string;
  /** sha256 hex of the canonical JSON of the fields above. */
  digest: string;
};

export type ListErasuresRequestParams = {
  page?: number;
};

export interface ScuteUserMetaDataSchema {
  id: UniqueIdentifier;
  name: string;
  field_type:
    | "string"
    | "boolean"
    | "integer"
    | "date"
    | "phone"
    | "email"
    | "text"
    | "url";
  field_name: string;
  visible_profile: boolean;
  visible_registration: boolean;
  required: boolean;
}

export type ScuteTokenPayload = {
  refresh?: string | null;
  refresh_expires_at?: string | null;
  access_expires_at: string;
  access: string;
};

/**
 * Who is really acting when someone is signed in as the user (support
 * access). From the access token's `act` claim (RFC 8693).
 */
export type ScuteImpersonationActor = {
  /** app_user: one of the app's users; operator: a Scute dashboard member; backend: named by your server. */
  kind: "app_user" | "operator" | "backend";
  sub?: string;
  email?: string;
  name?: string;
};

export type ScuteImpersonation = {
  actor: ScuteImpersonationActor;
  expiresAt: Date;
};

/** A session as the user, as the admin API reports it. */
export type ScuteImpersonationRecord = {
  session_id: UniqueIdentifier;
  actor: ScuteImpersonationActor & { id?: string };
  reason: string;
  started_at: string;
  expires_at: string;
};

/** What starting one returns: an access token as the user, never a refresh token. */
export type ScuteImpersonationTokens = ScuteTokenPayload & {
  session_id: UniqueIdentifier;
  user_id: UniqueIdentifier;
  impersonation: Omit<ScuteImpersonationRecord, "session_id">;
};

export type ScuteImpersonateParams = {
  /** Why (shown in the user's audit trail). Required. */
  reason: string;
  /** Up to the app's maximum (default 60). */
  minutes?: number;
  /** One of the app's users who holds user:impersonate on this user. */
  actorUserId?: UniqueIdentifier;
  /** Or: the person, named by your backend. */
  actor?: { email?: string; name?: string; id?: string };
  /** A completed step-up challenge's token, when user:impersonate asks for one. */
  challenge?: string;
  /** An approved request's id, when user:impersonate needs approval. */
  approval?: UniqueIdentifier;
};

/**
 * A one-time hand-off of a session as the user to your app
 * (`admin.createImpersonationHandoff`, or the dashboard's "Sign in as this
 * user"). Open `url` (your app's sign-in page with `?sct_imp=<code>`); the
 * SDK there swaps the code for the session. It works once, until
 * `expires_at` (a couple of minutes).
 */
export type ScuteImpersonationHandoff = {
  session_id: UniqueIdentifier;
  impersonation: Omit<ScuteImpersonationRecord, "session_id">;
  handoff: {
    code: string;
    /** Null when the app has no address set. */
    url: string | null;
    expires_at: string;
  };
};

/** One of the signed-in person's devices (`listTrustedDevices`). */
export type ScuteTrustedDevice = {
  id: UniqueIdentifier;
  label: string | null;
  city: string | null;
  country_code: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  trusted: boolean;
  trusted_at: string | null;
  trust_expires_at: string | null;
  /** The device this session signed in from. */
  current: boolean;
};

/** Why this session can't trust its device. */
export type ScuteDeviceTrustRefusal = "device_trust_off" | "second_factor_required" | "device_unknown";

export type ScuteTrustedDevices = {
  devices: ScuteTrustedDevice[];
  current_device: {
    id: UniqueIdentifier | null;
    trusted: boolean;
    can_trust: boolean;
    reason: ScuteDeviceTrustRefusal | null;
  };
  device_trust: { enabled: boolean; days: number };
};

export type ScuteSendMagicLinkResponse = {
  type: "magic_link";
  id: UniqueIdentifier;
};

export type ScuteUser = {
  id: UniqueIdentifier;
  status: "active" | "pending" | "inactive";
  email: string | null;
  email_verified: boolean;
  phone: string | null;
  phone_verified: boolean;
  webauthn_enabled: boolean;
  required_fields: Array<{
    field: string;
    required: boolean;
  }>;
};

export type ScuteUserData = {
  id: UniqueIdentifier;
  status: ScuteUser["status"];
  email: string | null;
  email_verified: boolean;
  phone: string | null;
  phone_verified: boolean;
  webauthn_enabled: boolean;
  meta: Metadata | null;
  last_used_at: string;
  signup_date: string;
  webauthn_types: string[]; // TODO
  sessions: ScuteUserSession[];
  required_fields: Array<{
    field: string;
    required: boolean;
  }>;
};

type Metadata = Record<string, string | boolean | number>;

export type UserMeta = Metadata;

/**
 * Identifier that is an email or phone number.
 */
export type ScuteIdentifier = string;

export type ScuteIdentifierType = "email" | "phone";

export type ScuteWebauthnOption = "strict" | "optional" | "disabled";

export type ScuteSignInOptions = {
  webauthn?: ScuteWebauthnOption;
} & Record<string, unknown>; // TODO

export type ScuteSignUpOptions = {
  webauthn?: ScuteWebauthnOption;
  userMeta?: Metadata;
} & Record<string, unknown>; // TODO

export type ScuteSignInOrUpOptions = {
  webauthn?: ScuteWebauthnOption;
} & Record<string, unknown>; // TODO

export type ScuteMagicLinkIdResponse = {
  magic_link: { id: UniqueIdentifier };
};

export type ScuteOtpResponse = {
  otp: { id: UniqueIdentifier };
};

export type ScuteChallengeResponse = {
  token: string;
  status: string;
  purpose: string;
  method: string;
  expires_at: string;
  remaining_attempts?: number;
  time_remaining?: number;
  delivery_required?: boolean;
  /** An entra_push MFA step: the Microsoft account (UPN) the push goes to. */
  sent_to?: string;
};

/**
 * Microsoft Authenticator as an MFA step of a sign-in (method
 * "entra_push"): on the dashboard app, a member who linked it. `sent_to` is
 * the Microsoft account (UPN) the number-match push goes to.
 */
export type ScuteMfaEntraPushOffer = {
  method: "entra_push";
  label: string;
  sent_to: string;
};

/**
 * Where a sign-in's Microsoft Authenticator push is
 * (startMfaEntraPush / pollMfaEntraPush): `number` is what to enter in the
 * app, once Microsoft shows one. Signed in once it's "completed".
 */
export type ScuteMfaEntraPushState = {
  status: "pending" | "completed" | "denied" | "expired" | "failed";
  number: string | null;
  challenge: ScuteChallengeResponse | null;
  sentTo?: string | null;
};

export type ScuteMfaRequiredResponse = {
  mfa_required: true;
  mfa_enrollment_required?: boolean;
  mfa_grace_period?: boolean;
  mfa_grace_days_remaining?: number;
  app_user_id: string;
  mfa_challenge?: ScuteChallengeResponse;
  available_methods: string[];
  /**
   * With `mfa_enrollment_required`: a setup-only pass (D18). It sets up one
   * of `available_methods` (enrollMfaWithSetupToken), and verifying that
   * factor finishes the sign-in. Opaque, never a session.
   */
  setup_token?: string;
  setup_expires_at?: string;
  /** Microsoft Authenticator is offered too (`available_methods` has "entra_push"). */
  entra_push?: ScuteMfaEntraPushOffer;
};

/**
 * The code attack protection sends before a magic link sign-in goes on: a
 * step-up challenge the browser verifies with its token alone.
 */
export type ScuteSignInVerification = {
  token: string;
  method: string;
  expires_at: string;
};

/**
 * Attack protection's answer (202) to a magic link sign-in that needs a
 * code first. Verify the code, then the same link signs in.
 */
export type ScuteVerificationRequiredResponse = {
  verification_required: true;
  reason?: string;
  threats?: string[];
  verification?: ScuteSignInVerification;
};

/**
 * What a magic link sign-in answers when attack protection wants a code
 * first (on the device that opened the link, or the one polling its
 * status): pass the code to verifySignInVerification. `verification` is
 * null when the API couldn't make the challenge.
 */
export type ScuteSignInVerificationRequired = {
  verificationRequired: true;
  verification: ScuteSignInVerification | null;
  reason?: string;
  threats: string[];
};

/**
 * The app wants the person's email or phone confirmed before the sign-in
 * goes on (D15). With `challenge`, a code was sent to the one on file;
 * with `setup_token` (and no challenge), the person has none: ask for it
 * (addSignInContact), and a code goes to it.
 */
export type ScuteContactVerificationRequiredResponse = {
  contact_verification_required: true;
  field: ScuteIdentifierType;
  app_user_id: string;
  challenge?: ScuteChallengeResponse;
  setup_token?: string;
  setup_expires_at?: string;
};

/**
 * A step-up, custom or identity challenge's link, opened where the
 * workspace doesn't let such links sign in (D16): the challenge is passed
 * and nobody is signed in.
 */
export type ScuteChallengeLinkCompletedResponse = {
  status: "completed";
  signed_in: false;
  challenge?: Partial<ScuteChallengeResponse> & { intent?: string | null };
  intent?: string | null;
  intent_fields?: Record<string, unknown> | null;
};

/**
 * The "set up a second step" nudge a sign-in brings with its session
 * (MFA_ENROLLMENT_SUGGESTED, `pendingMfaEnrollmentSuggestion`): the grace
 * period before MFA is required (`mfa_grace_days_remaining`), optional
 * MFA where the app no longer accepts the person's factors
 * (`mfa_factor_not_allowed`, D17; no days then), or optional MFA where the
 * app asks people with no second factor to set one up (`mfa_setup_prompt`,
 * the app's `mfa_setup_prompt` setting). `available_methods` is what may
 * be set up.
 */
export type ScuteMfaEnrollmentSuggestion = {
  mfa_grace_days_remaining?: number;
  available_methods: string[];
  mfa_factor_not_allowed: boolean;
  /** The app asks people without a second factor to set one up; nothing is required. */
  mfa_setup_prompt: boolean;
};

/** GET /mfa/status: whether the person has a second factor, and what the app asks of them. */
export type ScuteMfaStatus = {
  mfa_required: boolean;
  mfa_enabled: boolean;
  available_methods: string[];
  in_grace_period?: boolean;
  /**
   * The app asks people without a second factor to set one up
   * (`mfa_setup_prompt` on, MFA optional). Show a nudge when this is true
   * and `mfa_enabled` is false.
   */
  setup_prompt?: boolean;
};

/** A second factor a sign-in's setup-only pass can set up. */
export type ScuteMfaSetupMethod = "totp" | "sms" | "email";

/** A factor being set up (`enrollMfaWithSetupToken`). */
export type ScuteMfaEnrollment = {
  id: string;
  method: string;
  name: string | null;
  verified: boolean;
  is_default: boolean;
  last_used_at?: string | null;
  created_at?: string;
};

/**
 * What a sign-in asks next instead of a session: a second factor
 * (`mfaRequired`, with `mfaEnrollmentRequired` and `setupToken` when one has
 * to be set up first), a confirmed email or phone
 * (`contactVerificationRequired`), or the app's terms accepted
 * (`termsAcceptanceRequired`, finished with acceptTerms).
 */
export type ScuteSignInStep =
  | {
      termsAcceptanceRequired: true;
      setupToken: string;
      setupExpiresAt: string | null;
      termsUrl: string | null;
      privacyUrl: string | null;
      /** The `legal_version` to accept. */
      legalVersion: string | null;
      /** Optional consents to offer, with what the person answered last. */
      purposes: ScuteSignInConsentPurpose[];
    }
  | {
      mfaRequired: true;
      mfaEnrollmentRequired: boolean;
      mfaGracePeriod: boolean;
      mfaGraceDaysRemaining?: number;
      mfaChallenge?: ScuteChallengeResponse;
      availableMethods: string[];
      setupToken: string | null;
      setupExpiresAt: string | null;
      /** Microsoft Authenticator is offered (method "entra_push"), or null. */
      entraPush?: ScuteMfaEntraPushOffer | null;
    }
  | {
      contactVerificationRequired: true;
      field: ScuteIdentifierType;
      challenge: ScuteChallengeResponse | null;
      setupToken: string | null;
      setupExpiresAt: string | null;
    };


export type ScuteUserSession = {
  id: UniqueIdentifier;
  // TODO refresh_expiration: string;
  display_name: string;
  created_at: string;
  updated_at: string;
  credential_id: UniqueIdentifier | null;
  last_used_at: string;
  last_used_at_ip: string;
  user_agent: string;
  type: ScuteSessionType;
  platform: string;
  browser: string;
  user_agent_shortname: string;
  nickname: string;
};

export type ScuteSessionType =
  | "webauthn"
  | "magic"
  | "xlogin"
  | "oauth"
  | "misc"
  | "otp"
  | "workspace"
  | "m2m"
  | "mfa"
  | "challenge"
  | "impersonation";

export type ScutePaginationMeta = {
  total_pages: number;
  current_page: number;
  next_page: number | null;
  prev_page: number | null;
  per_page: number;
};

export type ListUsersRequestParams = {
  id?: UniqueIdentifier;
  email?: string;
  phone?: string;
  created_before?: string;
  status?: string;
  page?: number;
  limit?: number;
};
