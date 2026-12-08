import type { ScuteUserData } from "@scute/js-core";
import type { ScuteAuthFlow } from "./ScuteSignIn";
import type { ScuteSignInPreview, ScuteSignInProps } from "./types";

/** The address a preview step shows when none is given. */
export const PREVIEW_EMAIL = "you@example.com";

const nothing = () => {};
const sendsNothing = async () => {};
const neverAccepted = async () => false;
const noFailure = async () => null;

/** The `preview` prop as an object. */
export function previewOf(preview: NonNullable<ScuteSignInProps["preview"]>): ScuteSignInPreview {
  return typeof preview === "string" ? { view: preview } : preview;
}

/**
 * A flow that stays on one step with sample data, for the `preview` prop:
 * no client, no requests, and its actions do nothing (a code is never
 * accepted).
 */
export function previewFlow(p: ScuteSignInPreview): ScuteAuthFlow {
  const { view } = p;
  const email = p.email ?? (view === "login" ? "" : PREVIEW_EMAIL);
  const mfaMethod = p.mfaMethod ?? "totp";
  const flow: ScuteAuthFlow = {
    view,
    identifier: email,
    error: p.error ?? null,
    errorCode: p.errorCode ?? null,
    submitting: false,
    passkeysSupported: true,
    identifierTypes: ["email"],
    isAuthenticated: false,
    isLoading: false,
    // Only the email is drawn (the "authenticated" step).
    user: view === "authenticated" || view === "mfa_enroll_suggest"
      ? ({ id: "preview", email: email || PREVIEW_EMAIL } as ScuteUserData)
      : null,

    mfaChallenge: view === "mfa_verify"
      ? { token: "preview", method: mfaMethod, delivery_required: mfaMethod === "email_otp" || mfaMethod === "sms_otp" }
      : null,
    mfaAvailableMethods: p.mfaMethods ?? [mfaMethod],
    mfaGracePeriod: view === "mfa_enroll_suggest" && !p.mfaFactorNotAllowed && !p.mfaSetupPrompt,
    mfaGraceDaysRemaining: p.mfaGraceDaysRemaining,
    mfaResent: false,
    mfaSwitching: false,
    mfaEntraPushOffer: (p.mfaMethods ?? [mfaMethod]).includes("entra_push")
      ? { method: "entra_push", label: "Microsoft Authenticator", sent_to: email || PREVIEW_EMAIL }
      : null,
    mfaEntraPush: view === "mfa_verify" && mfaMethod === "entra_push"
      ? { token: "preview", status: "pending", number: "42", sentTo: email || PREVIEW_EMAIL }
      : null,
    deviceTrustOffered: typeof p.deviceTrustDays === "number",
    deviceTrustDays: p.deviceTrustDays ?? null,
    trustDevice: false,
    setTrustDevice: nothing,

    verification: view === "verification_required"
      ? { token: "preview", method: p.verificationMethod ?? "email_otp", expires_at: "" }
      : null,
    mfaSetup: view === "mfa_enroll"
      ? {
          setupToken: "preview",
          methods: (p.mfaMethods ?? ["totp", "sms", "email"]).filter(
            (m): m is "totp" | "sms" | "email" => m === "totp" || m === "sms" || m === "email"
          ),
          method: null,
          enrollmentId: null,
          provisioningUri: null,
          secret: null,
          sentTo: null,
        }
      : null,
    contactVerification: view === "contact_verify"
      ? { field: "email", challenge: { token: "preview", status: "pending", purpose: "verify_contact", method: "email_otp", expires_at: "" }, setupToken: null, sentTo: null }
      : null,
    termsAcceptance: view === "terms_accept"
      ? {
          setupToken: "preview",
          termsUrl: p.termsUrl ?? "https://example.com/terms",
          privacyUrl: p.privacyUrl ?? "https://example.com/privacy",
          legalVersion: null,
          purposes: (p.consentPurposes ?? []).map((purpose) => ({ ...purpose, granted: false })),
        }
      : null,
    appLegal: null,
    completedChallenge: view === "challenge_completed" ? { intent: null, intentFields: null } : null,
    finishingOnOtherDevice: false,
    mfaFactorNotAllowed: view === "mfa_enroll_suggest" && !!p.mfaFactorNotAllowed,
    mfaSetupPrompt: view === "mfa_enroll_suggest" && !p.mfaFactorNotAllowed && !!p.mfaSetupPrompt,
    mfaBackupCodes: null,
    mfaBackupCodesAllowed: (p.mfaMethods ?? []).includes("backup_codes"),
    appName: p.appName ?? null,
    emailSignIn: null,
    lastUsedMethod: p.lastUsed ?? null,

    resendIn: 0,
    resending: false,
    resent: false,
    resendError: null,

    setIdentifier: nothing,
    submitIdentifier: sendsNothing,
    submitOtp: neverAccepted,
    submitMfaCode: neverAccepted,
    resendMfaCode: noFailure,
    switchMfaMethod: noFailure,
    retryMfaEntraPush: noFailure,
    submitVerificationCode: neverAccepted,
    setUpMfaNow: nothing,
    startMfaSetup: noFailure,
    submitMfaSetupCode: neverAccepted,
    restartMfaSetup: nothing,
    submitContact: noFailure,
    submitContactCode: neverAccepted,
    resendContactCode: noFailure,
    changeContact: nothing,
    acceptTerms: noFailure,
    resend: noFailure,
    signInWithOAuth: nothing,
    skipMfaEnrollment: nothing,
    finishMfaSetup: nothing,
    registerPasskey: sendsNothing,
    skipPasskey: sendsNothing,
    retry: nothing,
    signOut: async () => false,
  };
  return flow;
}
