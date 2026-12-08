/**
 * ScuteSignIn and useScuteAuthFlow on the "accept the terms" step: the app
 * requires its current terms to be accepted before the sign-in goes on.
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScuteSignIn } from "../signin/ScuteSignIn";
import { useScuteAuthFlow } from "../useScuteAuthFlow";
import {
  AUTH_CHANGE_EVENTS,
  DEFAULT_APP_DATA,
  MAGIC_TOKEN,
  createFakeClient,
  flush,
  makeWrapper,
  setUrl,
  type FakeClient,
} from "./fakeScuteClient";

const SETUP = "scsetup_terms";
const PURPOSES = [
  { key: "marketing_email", label: "Product news by email", description: "About once a month.", granted: false },
  { key: "research", label: "Product research invites", granted: false },
];

const pendingStep = (overrides: Record<string, unknown> = {}) => ({
  terms_acceptance_required: true,
  app_user_id: "au_1",
  setup_token: SETUP,
  setup_expires_at: "2030-01-01T00:30:00Z",
  legal: {
    terms_url: "https://acme.test/terms",
    privacy_url: "https://acme.test/privacy",
    version: "2026-12-08",
    purposes: PURPOSES,
  },
  ...overrides,
});

const stepData = (overrides: Record<string, unknown> = {}) => ({
  termsAcceptanceRequired: true,
  setupToken: SETUP,
  setupExpiresAt: "2030-01-01T00:30:00Z",
  termsUrl: "https://acme.test/terms",
  privacyUrl: "https://acme.test/privacy",
  legalVersion: "2026-12-08",
  purposes: PURPOSES,
  ...overrides,
});

const apiError = (status: number, error_code: string, error = "nope") => ({ code: status, message: "", json: { error, error_code } });

function termsClient(overrides: Record<string, unknown> = {}) {
  return createFakeClient({
    acceptTerms: vi.fn(),
    pendingTermsAcceptance: null,
    pendingContactVerification: null,
    verifyContactVerification: vi.fn(),
    ...overrides,
  });
}

// A magic link landing whose answer is the terms step: the core emits the
// event and keeps the raw answer pending, as the real client does.
function landOnTerms(client: FakeClient, pending = pendingStep(), data: Record<string, unknown> = stepData()) {
  setUrl(`/cb?sct_magic=${MAGIC_TOKEN}`);
  client.verifyMagicLinkToken.mockImplementation(async () => {
    client.pendingTermsAcceptance = pending;
    client.emit(AUTH_CHANGE_EVENTS.TERMS_ACCEPTANCE_REQUIRED);
    return { data, error: null };
  });
}

function renderSignIn(client: FakeClient, props: Record<string, unknown> = {}) {
  const Wrapper = makeWrapper(client);
  return render(
    <Wrapper>
      <ScuteSignIn {...props} />
    </Wrapper>
  );
}

const agree = () => screen.getByRole("checkbox", { name: "I agree to the Terms of Service and Privacy Policy" }) as HTMLInputElement;
const continueButton = () => screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;

beforeEach(() => {
  setUrl("/");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setUrl("/");
});

describe("the terms step in ScuteSignIn", () => {
  it("shows the links, a required agree box and unchecked purposes", async () => {
    const client = termsClient();
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });

    expect(screen.getByRole("link", { name: "Terms of Service" }).getAttribute("href")).toBe("https://acme.test/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" }).getAttribute("href")).toBe("https://acme.test/privacy");
    expect(agree().checked).toBe(false);
    expect(agree().required).toBe(true);
    const marketing = screen.getByRole("checkbox", { name: "Product news by email" }) as HTMLInputElement;
    expect(marketing.checked).toBe(false);
    expect(marketing.getAttribute("aria-describedby")).toBe("scute-signin-purpose-marketing_email-hint");
    expect(screen.getByText("About once a month.").id).toBe("scute-signin-purpose-marketing_email-hint");
    expect((screen.getByRole("checkbox", { name: "Product research invites" }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole("group", { name: "Optional" })).toBeTruthy();
    expect(continueButton().disabled).toBe(true);
    // The footer line is not repeated under the step.
    expect(document.querySelector(".scute-signin__legal")).toBeNull();
  });

  it("does not submit until the box is ticked", async () => {
    const client = termsClient();
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });

    await act(async () => fireEvent.submit(continueButton().closest("form")!));
    expect(client.acceptTerms).not.toHaveBeenCalled();
  });

  it("accepts with the purposes picked and signs in", async () => {
    const client = termsClient();
    client.acceptTerms.mockImplementation(async () => {
      client.emitSignedIn();
      return { data: null, error: null };
    });
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });

    fireEvent.click(agree());
    fireEvent.click(screen.getByRole("checkbox", { name: "Product news by email" }));
    expect(continueButton().disabled).toBe(false);
    await act(async () => fireEvent.click(continueButton()));

    expect(client.acceptTerms).toHaveBeenCalledWith({
      setupToken: SETUP,
      purposes: { marketing_email: true, research: false },
    });
    await screen.findByRole("heading", { name: "You're in" });
  });

  it("moves on to the next step the answer brings (a contact to confirm)", async () => {
    const challenge = { token: "cv_tok", status: "pending", purpose: "verify_contact", method: "email_otp", expires_at: "" };
    const client = termsClient();
    client.acceptTerms.mockImplementation(async () => {
      client.pendingContactVerification = { contact_verification_required: true, field: "email", challenge };
      client.emit(AUTH_CHANGE_EVENTS.CONTACT_VERIFICATION_REQUIRED);
      return { data: { contactVerificationRequired: true, field: "email", challenge, setupToken: null }, error: null };
    });
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });

    fireEvent.click(agree());
    await act(async () => fireEvent.click(continueButton()));
    await screen.findByRole("heading", { name: "Confirm your email" });
  });

  it("moves on to MFA", async () => {
    const client = termsClient();
    client.acceptTerms.mockImplementation(async () => {
      client.pendingMfaChallenge = { mfa_required: true, mfa_challenge: { token: "mfa_1", method: "totp" }, available_methods: ["totp"] };
      client.emit(AUTH_CHANGE_EVENTS.MFA_REQUIRED);
      return { data: { mfaRequired: true, mfaChallenge: { token: "mfa_1", method: "totp" }, availableMethods: ["totp"] }, error: null };
    });
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });
    fireEvent.click(agree());
    await act(async () => fireEvent.click(continueButton()));
    await screen.findByRole("heading", { name: "One more step" });
  });

  it("shows a refusal under the form and stays on the step", async () => {
    const client = termsClient({
      acceptTerms: vi.fn(async () => ({ data: null, error: apiError(422, "terms_not_accepted", "Accept the terms to continue") })),
    });
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });
    fireEvent.click(agree());
    await act(async () => fireEvent.click(continueButton()));

    expect(screen.getByRole("alert").textContent).toBe("Accept the terms to continue");
    expect(screen.getByRole("heading", { name: "Review our terms" })).toBeTruthy();
    expect(agree().getAttribute("aria-describedby")).toBe("scute-signin-terms-error");
  });

  it("an expired pass ends on the timed-out page", async () => {
    const client = termsClient({ acceptTerms: vi.fn(async () => ({ data: null, error: apiError(401, "setup_expired") })) });
    landOnTerms(client);
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });
    fireEvent.click(agree());
    await act(async () => fireEvent.click(continueButton()));
    await screen.findByRole("heading", { name: "This sign-in timed out" });
  });

  it("names only the link the app has, and takes copy overrides", async () => {
    const client = termsClient();
    landOnTerms(
      client,
      pendingStep({ legal: { terms_url: "https://acme.test/terms", privacy_url: null, version: "1", purposes: [] } }),
      stepData({ privacyUrl: null, purposes: [] })
    );
    renderSignIn(client, { copy: { terms: { title: "Before you go on", agreeLabel: "I accept", continueLabel: "Accept and continue" } } });
    await screen.findByRole("heading", { name: "Before you go on" });
    expect(screen.getByRole("link", { name: "Terms of Service" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Privacy Policy" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "I accept" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept and continue" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Optional" })).toBeNull();
  });

  it("starts each purpose as the person last answered it", async () => {
    const client = termsClient();
    const purposes = [{ ...PURPOSES[0], granted: true }];
    landOnTerms(client, pendingStep({ legal: { terms_url: "https://acme.test/terms", privacy_url: null, version: "2", purposes } }), stepData({ purposes, privacyUrl: null }));
    renderSignIn(client);
    await screen.findByRole("heading", { name: "Review our terms" });
    expect((screen.getByRole("checkbox", { name: "Product news by email" }) as HTMLInputElement).checked).toBe(true);
  });

  it("draws in preview with sample links", () => {
    render(<ScuteSignIn preview={{ view: "terms_accept", consentPurposes: [{ key: "news", label: "News by email" }] }} />);
    expect(screen.getByRole("heading", { name: "Review our terms" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "News by email" })).toBeTruthy();
  });
});

describe("the legal footer", () => {
  it("keeps the legal prop's links", async () => {
    const client = termsClient();
    renderSignIn(client, { legal: { termsUrl: "/terms", privacyUrl: "/privacy" } });
    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" }).getAttribute("href")).toBe("/privacy");
  });

  it("uses the app's own links when the app requires acceptance", async () => {
    const client = termsClient({
      getAppData: vi.fn(async () => ({
        data: { ...DEFAULT_APP_DATA, terms_acceptance_required: true, terms_url: "https://acme.test/terms", privacy_url: "https://acme.test/privacy" },
        error: null,
      })),
    });
    renderSignIn(client, { legal: { termsUrl: "/terms", privacyUrl: "/privacy" } });
    await screen.findByRole("heading", { name: "Sign in" });
    await flush();
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("https://acme.test/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" }).getAttribute("href")).toBe("https://acme.test/privacy");
  });
});

describe("useScuteAuthFlow: the terms step", () => {
  it("comes from signInOrUp's answer too, and fills missing links from the app's settings", async () => {
    const client = termsClient({
      getAppData: vi.fn(async () => ({
        data: { ...DEFAULT_APP_DATA, terms_acceptance_required: true, terms_url: "https://acme.test/app-terms", privacy_url: null },
        error: null,
      })),
    });
    client.signInOrUp.mockImplementation(async () => ({ data: stepData({ termsUrl: null, privacyUrl: null }), error: null }));
    const { result } = renderHook(() => useScuteAuthFlow(), { wrapper: makeWrapper(client) });
    await flush();
    expect(result.current.view).toBe("login");
    expect(result.current.appLegal).toEqual({ termsUrl: "https://acme.test/app-terms", privacyUrl: null, acceptanceRequired: true });

    await act(async () => {
      await result.current.submitIdentifier("ada@example.com");
    });

    expect(result.current.view).toBe("terms_accept");
    expect(result.current.termsAcceptance).toMatchObject({ setupToken: SETUP, termsUrl: "https://acme.test/app-terms", privacyUrl: null });
  });

  it("sends only the purposes the step offered", async () => {
    const client = termsClient({ acceptTerms: vi.fn(async () => ({ data: null, error: null })) });
    client.signInOrUp.mockImplementation(async () => ({ data: stepData(), error: null }));
    const { result } = renderHook(() => useScuteAuthFlow(), { wrapper: makeWrapper(client) });
    await flush();
    await act(async () => {
      await result.current.submitIdentifier("ada@example.com");
    });
    await act(async () => {
      expect(await result.current.acceptTerms({ marketing_email: true, unknown: true })).toBeNull();
    });
    expect(client.acceptTerms).toHaveBeenCalledWith({ setupToken: SETUP, purposes: { marketing_email: true } });
    expect(result.current.termsAcceptance).toBeNull();
  });

  it("forgets the step on retry", async () => {
    const client = termsClient();
    client.signInOrUp.mockImplementation(async () => ({ data: stepData(), error: null }));
    const { result } = renderHook(() => useScuteAuthFlow(), { wrapper: makeWrapper(client) });
    await flush();
    await act(async () => {
      await result.current.submitIdentifier("ada@example.com");
    });
    act(() => result.current.retry());
    expect(result.current.view).toBe("login");
    expect(result.current.termsAcceptance).toBeNull();
  });
});
