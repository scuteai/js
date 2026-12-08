/**
 * Consent records and data rights: the sign-in's terms step (acceptTerms),
 * the signed-in person's consents, export and erase, and the admin API's
 * consent, export, erase and erasure-certificate calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../ScuteClient";
import ScuteAdminApi from "../ScuteAdminApi";
import { AUTH_CHANGE_EVENTS, SCUTE_SETUP_TOKEN_HEADER } from "../lib/constants";
import { BaseHttpError } from "../lib/errors";
import {
  accessToken,
  APP_ID,
  appDataFixture,
  AUTH_PREFIX,
  BASE_URL,
  createServer,
  FakeLocalStorage,
  installBrowser,
  KEYS,
  magicLinkToken,
  MemoryAdapter,
  quietPreferences,
  ready,
  recordEvents,
  refreshToken,
  seedSession,
  userFixture,
  type TestServer,
} from "./harness";

const AUTHENTICATE = `${AUTH_PREFIX}/magic_links/authenticate`;
const TERMS = `${AUTH_PREFIX}/sign_in/terms`;
const CURRENT_USER = `${AUTH_PREFIX}/current_user`;
const CONSENTS = `${AUTH_PREFIX}/current_user/consents`;
const EXPORT = `${AUTH_PREFIX}/current_user/export`;
const ERASE = `${AUTH_PREFIX}/current_user/erase`;

const SETUP = "scsetup_terms";
const PURPOSE = { key: "marketing_email", label: "Product news by email", description: "Monthly", granted: false };
const termsRequired = (overrides: Record<string, unknown> = {}) => ({
  terms_acceptance_required: true,
  app_user_id: "au_1",
  setup_token: SETUP,
  setup_expires_at: "2030-01-01T00:30:00Z",
  legal: {
    terms_url: "https://example.com/terms",
    privacy_url: "https://example.com/privacy",
    version: "2026-12-08",
    purposes: [PURPOSE],
  },
  ...overrides,
});

const CONTACT_CHALLENGE = { token: "cv_tok", status: "pending", purpose: "verify_contact", method: "email_otp", expires_at: "x" };
const MFA_CHALLENGE = { token: "mfa_tok", status: "pending", purpose: "mfa", method: "totp", expires_at: "x" };

const CONSENT_STATE = {
  terms: {
    required: true,
    current_version: "2026-12-08",
    accepted_version: "2026-12-08",
    accepted_at: "2026-12-08T10:00:00Z",
    up_to_date: true,
    terms_url: "https://example.com/terms",
    privacy_url: "https://example.com/privacy",
  },
  purposes: [{ key: "marketing_email", label: "Product news by email", description: null, granted: true, updated_at: "2026-12-08T10:00:00Z" }],
  history: [],
};

const CERTIFICATE = {
  id: "er_1",
  app_id: APP_ID,
  app_user_id: "au_1",
  user_id: "u_1",
  source: "self_service",
  requested_by: { type: "user" },
  identity_erased: true,
  identity_kept_reason: null,
  removed: { sessions: 2, passkeys: 1, mfa_factors: 1, trusted_devices: 0, roles: 1, oauth_grants: 0, challenges_scrubbed: 14 },
  retained: ["consent_receipts", "audit_log"],
  erased_at: "2026-12-08T20:00:00Z",
  digest: "abc",
};

const tokenPair = () => ({ access: accessToken(), refresh: refreshToken() });

let server: TestServer;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sign-in: accepting the terms", () => {
  let localStorage: FakeLocalStorage;
  const setup = async () => {
    ({ localStorage } = installBrowser({ href: "https://app.test/callback" }));
    server = createServer({ appData: appDataFixture() });
    server.on("GET", CURRENT_USER, { body: { user: userFixture() } });
    const client = createClient({ appId: APP_ID, baseUrl: BASE_URL, preferences: { ...quietPreferences } });
    await ready(client);
    return { client, rec: recordEvents(client) };
  };

  it("answers the step with TERMS_ACCEPTANCE_REQUIRED and keeps the pass pending", async () => {
    const { client, rec } = await setup();
    server.on("PATCH", AUTHENTICATE, { body: termsRequired() });

    const { data, error } = await client.verifyMagicLinkToken(magicLinkToken());

    expect(error).toBeNull();
    expect(data).toStrictEqual({
      termsAcceptanceRequired: true,
      setupToken: SETUP,
      setupExpiresAt: "2030-01-01T00:30:00Z",
      termsUrl: "https://example.com/terms",
      privacyUrl: "https://example.com/privacy",
      legalVersion: "2026-12-08",
      purposes: [PURPOSE],
    });
    expect(client.pendingTermsAcceptance?.setup_token).toBe(SETUP);
    expect(rec.names()).toEqual([AUTH_CHANGE_EVENTS.TERMS_ACCEPTANCE_REQUIRED]);
    expect(localStorage.getItem(KEYS.access)).toBeNull();
  });

  it("is recognised on a code sign-in, a magic link status, and through signInWithMagicLinkToken", async () => {
    const { client, rec } = await setup();
    server.on("GET", `${AUTH_PREFIX}/users`, { body: { user: userFixture() } });
    server.on("POST", `${AUTH_PREFIX}/otps/verify`, { body: termsRequired() });
    expect((await client.verifyOtp("123456", "ada@example.com")).data).toMatchObject({ termsAcceptanceRequired: true });

    expect((await client.signInWithMagicLinkStatus(termsRequired() as any)).data).toMatchObject({ termsAcceptanceRequired: true });

    server.on("PATCH", AUTHENTICATE, { body: termsRequired() });
    const result = await client.signInWithMagicLinkToken(magicLinkToken());
    expect("data" in result ? result.data : null).toMatchObject({ termsAcceptanceRequired: true, setupToken: SETUP });
    expect(rec.names()).toEqual([
      AUTH_CHANGE_EVENTS.TERMS_ACCEPTANCE_REQUIRED,
      AUTH_CHANGE_EVENTS.TERMS_ACCEPTANCE_REQUIRED,
      AUTH_CHANGE_EVENTS.TERMS_ACCEPTANCE_REQUIRED,
    ]);
  });

  it("tolerates a step without legal details", async () => {
    const { client } = await setup();
    const { data } = await client.signInWithMagicLinkStatus({ terms_acceptance_required: true, app_user_id: "au_1", setup_token: SETUP } as any);
    expect(data).toMatchObject({ termsAcceptanceRequired: true, termsUrl: null, privacyUrl: null, legalVersion: null, purposes: [] });
  });

  it("accepts with the setup token header, no key, and signs in with the tokens", async () => {
    const { client, rec } = await setup();
    server.on("PATCH", AUTHENTICATE, { body: termsRequired() });
    await client.verifyMagicLinkToken(magicLinkToken());
    const pair = tokenPair();
    server.on("POST", TERMS, { body: pair });

    const { data, error } = await client.acceptTerms({ purposes: { marketing_email: true } });

    expect(error).toBeNull();
    expect(data).toBeNull();
    const [call] = server.callsTo("POST", TERMS);
    expect(call.headers[SCUTE_SETUP_TOKEN_HEADER.toLowerCase()]).toBe(SETUP);
    expect(call.headers.authorization).toBeUndefined();
    expect(call.headers["x-authorization"]).toBeUndefined();
    expect(call.body).toEqual({ accept: true, purposes: { marketing_email: true } });
    expect(localStorage.getItem(KEYS.access)).toBe(pair.access);
    expect(rec.names()).toContain(AUTH_CHANGE_EVENTS.SIGNED_IN);
    expect(client.pendingTermsAcceptance).toBeNull();
  });

  it("sends only accept without purposes, with an explicit setup token", async () => {
    const { client } = await setup();
    server.on("POST", TERMS, { body: tokenPair() });
    await client.acceptTerms({ setupToken: "scsetup_other" });
    const [call] = server.callsTo("POST", TERMS);
    expect(call.body).toEqual({ accept: true });
    expect(call.headers[SCUTE_SETUP_TOKEN_HEADER.toLowerCase()]).toBe("scsetup_other");
  });

  it("routes the next step (contact to confirm) through the same handler", async () => {
    const { client, rec } = await setup();
    server.on("POST", TERMS, { body: { contact_verification_required: true, field: "email", app_user_id: "au_1", challenge: CONTACT_CHALLENGE } });

    const { data, error } = await client.acceptTerms({ setupToken: SETUP });

    expect(error).toBeNull();
    expect(data).toMatchObject({ contactVerificationRequired: true, field: "email", challenge: CONTACT_CHALLENGE });
    expect(rec.names()).toEqual([AUTH_CHANGE_EVENTS.CONTACT_VERIFICATION_REQUIRED]);
    expect(localStorage.getItem(KEYS.access)).toBeNull();
  });

  it("routes an MFA step and a factor to set up", async () => {
    const { client, rec } = await setup();
    server.on("POST", TERMS, { body: { mfa_required: true, app_user_id: "au_1", available_methods: ["totp"], mfa_challenge: MFA_CHALLENGE } });
    expect((await client.acceptTerms({ setupToken: SETUP })).data).toMatchObject({ mfaRequired: true, mfaChallenge: MFA_CHALLENGE });

    server.on("POST", TERMS, {
      body: { mfa_required: true, mfa_enrollment_required: true, app_user_id: "au_1", available_methods: ["totp"], setup_token: "scsetup_mfa" },
    });
    expect((await client.acceptTerms({ setupToken: SETUP })).data).toMatchObject({ mfaEnrollmentRequired: true, setupToken: "scsetup_mfa" });
    expect(rec.names()).toEqual([AUTH_CHANGE_EVENTS.MFA_REQUIRED, AUTH_CHANGE_EVENTS.MFA_ENROLLMENT_REQUIRED]);
  });

  it.each([
    [401, "setup_expired"],
    [422, "terms_not_accepted"],
  ])("returns a %i %s without signing in", async (status, code) => {
    const { client, rec } = await setup();
    server.on("POST", TERMS, { status, body: { error: "nope", error_code: code } });

    const { data, error } = await client.acceptTerms({ setupToken: SETUP });

    expect(data).toBeNull();
    expect((error as BaseHttpError).json?.error_code).toBe(code);
    expect(localStorage.getItem(KEYS.access)).toBeNull();
    expect(rec.names()).not.toContain(AUTH_CHANGE_EVENTS.SIGNED_IN);
  });

  it("refuses without a setup token, sending nothing", async () => {
    const { client } = await setup();
    const { data, error } = await client.acceptTerms();
    expect(data).toBeNull();
    expect(error).toBeTruthy();
    expect(server.callsTo("POST", TERMS)).toHaveLength(0);
  });

  it("a later step clears the pending terms step", async () => {
    const { client } = await setup();
    await client.signInWithMagicLinkStatus(termsRequired() as any);
    expect(client.pendingTermsAcceptance).not.toBeNull();
    await client.signInWithMagicLinkStatus({ contact_verification_required: true, field: "email", app_user_id: "au_1", challenge: CONTACT_CHALLENGE } as any);
    expect(client.pendingTermsAcceptance).toBeNull();
  });
});

describe("the signed-in person's consents and data", () => {
  let storage: MemoryAdapter;
  const newClient = () =>
    createClient({
      appId: APP_ID,
      baseUrl: BASE_URL,
      preferences: { ...quietPreferences, sessionStorageAdapter: storage as any },
    } as any);

  beforeEach(() => {
    server = createServer();
    server.on("GET", CURRENT_USER, { body: { user: userFixture() } });
    storage = new MemoryAdapter();
    seedSession(storage, { access: accessToken(), refresh: refreshToken() });
  });

  it("reads the consent state with the access token", async () => {
    server.on("GET", CONSENTS, { body: CONSENT_STATE });

    const { data, error } = await newClient().getMyConsents();

    expect(error).toBeNull();
    expect(data).toEqual(CONSENT_STATE);
    expect(server.callsTo("GET", CONSENTS)[0].headers["x-authorization"]).toBe(storage.map.get(KEYS.access));
  });

  it("updates terms and purposes with PUT and answers the new state", async () => {
    server.on("PUT", CONSENTS, { body: CONSENT_STATE });

    const { data, error } = await newClient().updateMyConsents({ acceptTerms: true, purposes: { marketing_email: false } });

    expect(error).toBeNull();
    expect(data).toEqual(CONSENT_STATE);
    const [call] = server.callsTo("PUT", CONSENTS);
    expect(call.body).toEqual({ accept_terms: true, purposes: { marketing_email: false } });
    expect(call.headers["x-authorization"]).toBe(storage.map.get(KEYS.access));
  });

  it("sends only the purposes when terms are not touched", async () => {
    server.on("PUT", CONSENTS, { body: CONSENT_STATE });
    await newClient().updateMyConsents({ purposes: { marketing_email: true } });
    expect(server.callsTo("PUT", CONSENTS)[0].body).toEqual({ purposes: { marketing_email: true } });
  });

  it("exports the person's data", async () => {
    const body = { export_version: 1, generated_at: "x", app: { id: APP_ID, name: "Test" }, roles: [] };
    server.on("GET", EXPORT, { body });

    const { data, error } = await newClient().exportMyData();

    expect(error).toBeNull();
    expect(data).toEqual(body);
    expect(server.callsTo("GET", EXPORT)[0].headers["x-authorization"]).toBe(storage.map.get(KEYS.access));
  });

  it("erases with confirm ERASE, answers the certificate and drops the local session", async () => {
    server.on("POST", ERASE, { body: { certificate: CERTIFICATE } });
    const client = newClient();
    const rec = recordEvents(client);

    const { data, error } = await client.eraseMyAccount();

    expect(error).toBeNull();
    expect(data).toEqual({ certificate: CERTIFICATE });
    expect(server.callsTo("POST", ERASE)[0].body).toEqual({ confirm: "ERASE" });
    expect(storage.map.get(KEYS.access)).toBeUndefined();
    expect(storage.map.get(KEYS.refresh)).toBeUndefined();
    expect(rec.names()).toContain(AUTH_CHANGE_EVENTS.SIGNED_OUT);
    expect(server.callsTo("POST", `${AUTH_PREFIX}/tokens/revoke`)).toHaveLength(0);
  });

  it("sends a step-up challenge token when given", async () => {
    server.on("POST", ERASE, { body: { certificate: CERTIFICATE } });
    await newClient().eraseMyAccount({ challenge: "ch_done" });
    expect(server.callsTo("POST", ERASE)[0].body).toEqual({ confirm: "ERASE", challenge: "ch_done" });
  });

  it("keeps the session on 403 verification_required", async () => {
    server.on("POST", ERASE, { status: 403, body: { error: "Verify first", error_code: "verification_required" } });
    const client = newClient();

    const { data, error } = await client.eraseMyAccount();

    expect(data).toBeNull();
    expect((error as BaseHttpError).json?.error_code).toBe("verification_required");
    expect(storage.map.get(KEYS.access)).toBeTruthy();
  });

  it("asks nothing while signed out", async () => {
    storage = new MemoryAdapter();
    const client = newClient();
    for (const call of [
      () => client.getMyConsents(),
      () => client.updateMyConsents({ acceptTerms: true }),
      () => client.exportMyData(),
      () => client.eraseMyAccount(),
    ]) {
      const { data, error } = await call();
      expect(data).toBeNull();
      expect(error).toBeTruthy();
    }
    expect(server.callsTo("GET", CONSENTS)).toHaveLength(0);
    expect(server.callsTo("PUT", CONSENTS)).toHaveLength(0);
    expect(server.callsTo("GET", EXPORT)).toHaveLength(0);
    expect(server.callsTo("POST", ERASE)).toHaveLength(0);
  });
});

describe("admin: consents and data rights", () => {
  const admin = () => new ScuteAdminApi({ appId: APP_ID, baseUrl: BASE_URL, secretKey: "sk_test" });
  const USER_PATH = `/v1/${APP_ID}/users/user_1`;

  beforeEach(() => {
    server = createServer({ appData: null });
  });

  it("reads a user's consents with the secret key", async () => {
    server.on("GET", `${USER_PATH}/consents`, { body: CONSENT_STATE });

    const { data, error } = await admin().getUserConsents("user_1");

    expect(error).toBeNull();
    expect(data).toEqual(CONSENT_STATE);
    expect(server.callsTo("GET", `${USER_PATH}/consents`)[0].headers.authorization).toBe("Bearer sk_test");
  });

  it("records consent collected elsewhere, source api by default", async () => {
    server.on("POST", `${USER_PATH}/consents`, { body: CONSENT_STATE });

    const { data, error } = await admin().recordUserConsents("user_1", {
      acceptTerms: true,
      version: "2026-12-01",
      purposes: { marketing_email: true },
    });

    expect(error).toBeNull();
    expect(data).toEqual(CONSENT_STATE);
    expect(server.callsTo("POST", `${USER_PATH}/consents`)[0].body).toEqual({
      accept_terms: true,
      version: "2026-12-01",
      purposes: { marketing_email: true },
      source: "api",
    });
  });

  it("records with source dashboard", async () => {
    server.on("POST", `${USER_PATH}/consents`, { body: CONSENT_STATE });
    await admin().recordUserConsents("user_1", { purposes: { marketing_email: false }, source: "dashboard" });
    expect(server.callsTo("POST", `${USER_PATH}/consents`)[0].body).toEqual({ purposes: { marketing_email: false }, source: "dashboard" });
  });

  it("exports a user", async () => {
    server.on("GET", `${USER_PATH}/export`, { body: { export_version: 1 } });
    const { data, error } = await admin().exportUser("user_1");
    expect(error).toBeNull();
    expect(data).toEqual({ export_version: 1 });
  });

  it("erases a user and answers the certificate", async () => {
    server.on("POST", `${USER_PATH}/erase`, { body: { certificate: { ...CERTIFICATE, source: "api" } } });

    const { data, error } = await admin().eraseUser("user_1");

    expect(error).toBeNull();
    expect(data?.certificate.source).toBe("api");
    const [call] = server.callsTo("POST", `${USER_PATH}/erase`);
    expect(call.headers.authorization).toBe("Bearer sk_test");
    expect(call.body).toEqual({ confirm: "ERASE" });
  });

  it("passes on an API error", async () => {
    server.on("POST", `${USER_PATH}/erase`, { status: 404, body: { error: "not found" } });
    const { data, error } = await admin().eraseUser("user_1");
    expect(data).toBeNull();
    expect((error as BaseHttpError).code).toBe(404);
  });

  it("lists erasure certificates with the page and pagination", async () => {
    server.on("GET", `/v1/${APP_ID}/erasures`, {
      body: { erasures: [CERTIFICATE], current_page: 2, total_pages: 3, next_page: 3, prev_page: 1, per_page: 50 },
    });

    const { data, error } = await admin().listErasures({ page: 2 });

    expect(error).toBeNull();
    expect(data).toEqual({
      erasures: [CERTIFICATE],
      pagination: { current_page: 2, total_pages: 3, next_page: 3, prev_page: 1, per_page: 50 },
    });
    expect(server.callsTo("GET", `/v1/${APP_ID}/erasures`)[0].query.get("page")).toBe("2");
  });

  it("lists a bare array too", async () => {
    server.on("GET", `/v1/${APP_ID}/erasures`, { body: [CERTIFICATE] });
    const { data } = await admin().listErasures();
    expect(data).toEqual({ erasures: [CERTIFICATE], pagination: null });
    expect(server.callsTo("GET", `/v1/${APP_ID}/erasures`)[0].query.has("page")).toBe(false);
  });

  it("reads one certificate, bare or wrapped", async () => {
    server.on("GET", `/v1/${APP_ID}/erasures/er_1`, { body: CERTIFICATE });
    expect((await admin().getErasure("er_1")).data).toEqual(CERTIFICATE);

    server.on("GET", `/v1/${APP_ID}/erasures/er_1`, { body: { certificate: CERTIFICATE } });
    expect((await admin().getErasure("er_1")).data).toEqual(CERTIFICATE);
  });
});
