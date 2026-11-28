/**
 * "Secure your account with 2FA": ScuteSignIn's setup prompt (the app's
 * mfa_setup_prompt, MFA optional, the person has no second factor), the
 * standalone ScuteSecureAccountPrompt and useMfaSetupPrompt.
 */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScuteSignIn } from "../signin/ScuteSignIn";
import { ScuteSecureAccountPrompt } from "../ScuteSecureAccountPrompt";
import { useMfaSetupPrompt } from "../useMfaSetupPrompt";
import {
  AUTH_CHANGE_EVENTS,
  DEFAULT_APP_DATA,
  createFakeClient,
  makeWrapper,
  setUrl,
  type FakeClient,
} from "./fakeScuteClient";

const TOTP_URI = "otpauth://totp/Acme:ada@example.com?secret=JBSWY3DPEHPK3PXP";

const boxes = (label: string) =>
  screen.getAllByRole("textbox").filter((el) => el.getAttribute("aria-label")?.startsWith(`${label}, character`)) as HTMLInputElement[];

const paste = async (label: string, code: string) => {
  await act(async () => {
    fireEvent.paste(boxes(label)[0], { clipboardData: { getData: () => code } });
  });
};

const totpEnrollment = () => ({
  data: { enrollment: { id: "enr_t", method: "totp", verified: false }, provisioning_uri: TOTP_URI, secret: "JBSWY3DPEHPK3PXP" },
  error: null,
});

function clientWith(overrides: Record<string, unknown> = {}, appData: Record<string, unknown> = {}) {
  return createFakeClient({
    getAppData: vi.fn(async () => ({
      data: { ...DEFAULT_APP_DATA, passkeys_enabled: false, name: "Acme", mfa_policy: "optional", mfa_setup_prompt: true, ...appData },
      error: null,
    })),
    enrollMfa: vi.fn(async () => totpEnrollment()),
    verifyMfaEnrollment: vi.fn(async () => ({ data: { enrollment: { id: "enr_t", verified: true } }, error: null })),
    generateBackupCodes: vi.fn(async () => ({ data: { backup_codes: ["AAAA-1111", "BBBB-2222"] }, error: null })),
    ...overrides,
  });
}

beforeEach(() => {
  setUrl("/");
  try {
    window.sessionStorage.clear();
  } catch {}
});

afterEach(() => {
  vi.restoreAllMocks();
  setUrl("/");
});

describe("ScuteSignIn: the setup prompt after signing in", () => {
  async function atPrompt(client: FakeClient, methods = ["totp", "sms", "email"]) {
    // As the client stores it from the token answer's mfa_enrollment_suggested.
    client.pendingMfaEnrollmentSuggestion = {
      available_methods: methods,
      mfa_factor_not_allowed: false,
      mfa_setup_prompt: true,
    };
    const Wrapper = makeWrapper(client);
    render(
      <Wrapper>
        <ScuteSignIn />
      </Wrapper>
    );
    await screen.findByRole("heading", { name: "Sign in" });
    act(() => client.emit(AUTH_CHANGE_EVENTS.MFA_ENROLLMENT_SUGGESTED));
    act(() => client.emitSignedIn());
    await screen.findByRole("heading", { name: "Secure your account with 2FA" });
  }

  it("shows the prompt, not the grace period copy, with the app's name and initials", async () => {
    const client = clientWith();
    await atPrompt(client);
    expect(screen.getByText("Add a second check")).toBeTruthy();
    expect(screen.getByText(/You'll add Acme to the app and save your recovery codes\./)).toBeTruthy();
    expect(screen.getByText("A second factor may be required in the future.")).toBeTruthy();
    expect(screen.queryByText(/soon need a second step/)).toBeNull();
    expect(document.querySelector(".scute-nudge__avatar")?.textContent).toContain("A");
    // The avatar stands in for the step icon.
    expect(document.querySelector(".scute-signin__icon")).toBeNull();
  });

  it("Skip setup goes on to the app", async () => {
    const client = clientWith();
    await atPrompt(client);
    fireEvent.click(screen.getByRole("button", { name: "Skip setup" }));
    await screen.findByRole("heading", { name: "You're in" });
    expect(client.enrollMfa).not.toHaveBeenCalled();
  });

  it("the primary button starts the authenticator app right there: QR, code, recovery codes", async () => {
    const client = clientWith();
    await atPrompt(client);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" })));
    expect(client.enrollMfa).toHaveBeenCalledWith({ method: "totp" });
    expect(screen.getByRole("img", { name: "QR code for your authenticator app" })).toBeTruthy();
    expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeTruthy();

    await paste("Authenticator app", "123456");
    expect(client.verifyMfaEnrollment).toHaveBeenCalledWith("enr_t", "123456");
    await screen.findByRole("heading", { name: "Save your recovery codes" });
    expect(client.generateBackupCodes).toHaveBeenCalledTimes(1);
    expect(screen.getByText("AAAA-1111")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "I saved my codes" }));
    await screen.findByRole("heading", { name: "You're in" });
    expect(screen.queryByText("AAAA-1111")).toBeNull();
  });

  it("without backup codes on the app, goes on after the code", async () => {
    const client = clientWith({}, { mfa_methods_allowed: ["totp"] });
    await atPrompt(client, ["totp"]);
    expect(screen.getByText(/You'll add Acme to the app\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use another method" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" })));
    await paste("Authenticator app", "123456");
    await screen.findByRole("heading", { name: "You're in" });
    expect(client.generateBackupCodes).not.toHaveBeenCalled();
  });

  it("the label follows the first allowed method: a text message asks for the number", async () => {
    const client = clientWith({}, { mfa_methods_allowed: ["sms", "email"] });
    await atPrompt(client, ["sms", "email"]);
    fireEvent.click(screen.getByRole("button", { name: "Set up text message codes" }));
    expect(screen.getByRole("heading", { name: "Get codes by text message" })).toBeTruthy();
    expect(screen.getByLabelText("Phone number")).toBeTruthy();
  });

  it("Use another method lists only what the app allows", async () => {
    const client = clientWith();
    await atPrompt(client, ["totp", "email"]);
    fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
    const choices = screen.getByRole("group", { name: "Second step" });
    expect(within(choices).getAllByRole("button").map((b) => b.textContent)).toEqual(["Authenticator app", "Email"]);
  });

  it("draws in a preview", () => {
    render(<ScuteSignIn preview={{ view: "mfa_enroll_suggest", mfaSetupPrompt: true, appName: "Acme", mfaMethods: ["totp", "backup_codes"] }} />);
    expect(screen.getByRole("heading", { name: "Secure your account with 2FA" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set up authenticator app" })).toBeTruthy();
    expect(screen.getByText(/You'll add Acme to the app and save your recovery codes\./)).toBeTruthy();
  });
});

describe("ScuteSecureAccountPrompt", () => {
  async function renderPrompt(client: FakeClient, props: Parameters<typeof ScuteSecureAccountPrompt>[0] = {}) {
    const Wrapper = makeWrapper(client);
    const r = render(
      <Wrapper>
        <ScuteSecureAccountPrompt {...props} />
      </Wrapper>
    );
    act(() => client.emitSignedIn());
    await screen.findByRole("heading", { name: props.title ? String(props.title) : "Secure your account with 2FA" });
    return r;
  }

  it("renders nothing while signed out", async () => {
    const client = clientWith();
    const Wrapper = makeWrapper(client);
    const { container } = render(
      <Wrapper>
        <ScuteSecureAccountPrompt />
      </Wrapper>
    );
    act(() => client.emit(AUTH_CHANGE_EVENTS.INITIAL_SESSION));
    await waitFor(() => expect(client.getAppData).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("[data-scute-setup-prompt]")).toBeNull());
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("offers only the app's allowed methods", async () => {
    const client = clientWith({}, { passkeys_enabled: true, mfa_methods_allowed: ["email", "backup_codes"] });
    await renderPrompt(client);
    expect(screen.getByRole("button", { name: "Set up email codes" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use another method" })).toBeNull();
    expect(screen.queryByText(/authenticator/i)).toBeNull();
  });

  it("Use another method lists the allowed second factors", async () => {
    const client = clientWith({}, { mfa_methods_allowed: ["totp", "sms", "backup_codes"] });
    await renderPrompt(client);
    fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
    const choices = screen.getByRole("group", { name: "Second factor" });
    expect(within(choices).getAllByRole("button").map((b) => b.textContent)).toEqual(["Authenticator app", "Text message"]);
  });

  it("skip calls onSkip; skippable={false} hides it", async () => {
    const onSkip = vi.fn();
    const client = clientWith();
    const r = await renderPrompt(client, { onSkip });
    fireEvent.click(screen.getByRole("button", { name: "Skip setup" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    r.unmount();

    await renderPrompt(clientWith(), { onSkip, skippable: false, title: "Turn on 2FA" });
    expect(screen.queryByRole("button", { name: "Skip setup" })).toBeNull();
    expect(screen.getByRole("button", { name: "Set up authenticator app" })).toBeTruthy();
  });

  it("sets the authenticator app up inline, shows the recovery codes, then onComplete", async () => {
    const onComplete = vi.fn();
    const client = clientWith();
    await renderPrompt(client, { onComplete, description: "Takes a minute." });
    expect(screen.getByText("Takes a minute.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" })));
    expect(client.enrollMfa).toHaveBeenCalledWith({ method: "totp" });
    expect(screen.getByRole("img", { name: "QR code for your authenticator app" })).toBeTruthy();

    await paste("Authenticator app", "123456");
    expect(client.verifyMfaEnrollment).toHaveBeenCalledWith("enr_t", "123456");
    await screen.findByRole("heading", { name: "Save your recovery codes" });
    expect(screen.getByText("BBBB-2222")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "I saved my codes" }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("a wrong code stays on the code step", async () => {
    const client = clientWith({
      verifyMfaEnrollment: vi.fn(async () => ({ data: null, error: { message: "Invalid code" } })),
    });
    await renderPrompt(client);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" })));
    await paste("Authenticator app", "000000");
    await screen.findByText("That code didn't work. Try again.");
    expect(screen.getByRole("img", { name: "QR code for your authenticator app" })).toBeTruthy();
  });
});

describe("useMfaSetupPrompt", () => {
  function setup(status: Record<string, unknown>) {
    const client = createFakeClient({
      getMfaStatus: vi.fn(async () => ({ data: { mfa_required: false, available_methods: ["totp"], ...status }, error: null })),
    });
    const r = renderHook(() => useMfaSetupPrompt(), { wrapper: makeWrapper(client) });
    act(() => client.emitSignedIn());
    return { client, ...r };
  }

  it("prompts when the app asks and the person has no second factor", async () => {
    const { result, client } = setup({ setup_prompt: true, mfa_enabled: false });
    await waitFor(() => expect(result.current.shouldPrompt).toBe(true));
    expect(client.getMfaStatus).toHaveBeenCalledWith();
  });

  it("does not prompt with a second factor, or when the app does not ask", async () => {
    const a = setup({ setup_prompt: true, mfa_enabled: true });
    await waitFor(() => expect(a.result.current.loading).toBe(false));
    expect(a.result.current.shouldPrompt).toBe(false);
    const b = setup({ setup_prompt: false, mfa_enabled: false });
    await waitFor(() => expect(b.result.current.loading).toBe(false));
    expect(b.result.current.shouldPrompt).toBe(false);
  });

  it("dismiss hides it for the browser session, per user", async () => {
    const first = setup({ setup_prompt: true, mfa_enabled: false });
    await waitFor(() => expect(first.result.current.shouldPrompt).toBe(true));
    act(() => first.result.current.dismiss());
    expect(first.result.current.shouldPrompt).toBe(false);
    expect(window.sessionStorage.getItem("scute:mfa-setup-prompt-dismissed:usr_1")).toBe("1");
    first.unmount();

    const again = setup({ setup_prompt: true, mfa_enabled: false });
    await waitFor(() => expect(again.result.current.loading).toBe(false));
    expect(again.result.current.shouldPrompt).toBe(false);
  });

  it("still dismisses when sessionStorage throws", async () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = setup({ setup_prompt: true, mfa_enabled: false });
    await waitFor(() => expect(result.current.shouldPrompt).toBe(true));
    act(() => result.current.dismiss());
    expect(result.current.shouldPrompt).toBe(false);
    spy.mockRestore();
  });
});
