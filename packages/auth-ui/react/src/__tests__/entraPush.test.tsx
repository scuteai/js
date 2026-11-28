/**
 * The MFA step with Microsoft Authenticator (method "entra_push", the
 * dashboard's linked Authenticator): useScuteAuthFlow polls the push every
 * 2s, shows the number, signs in once it's approved, sends a new one after
 * denied or expired, and switches to and from other methods; ScuteSignIn
 * draws it.
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScuteAuthFlow } from "../useScuteAuthFlow";
import { ScuteSignIn } from "../signin/ScuteSignIn";
import {
  AUTH_CHANGE_EVENTS,
  AUTH_PAYLOAD,
  createFakeClient,
  flush,
  makeWrapper,
  setUrl,
  type FakeClient,
} from "./fakeScuteClient";

const UPN = "pat@contoso.example";
const OFFER = { method: "entra_push", label: "Microsoft Authenticator", sent_to: UPN };
const PUSH = { token: "chl_push_1", method: "entra_push", status: "pending", purpose: "mfa", sent_to: UPN };
const TOTP = { token: "chl_totp_1", method: "totp", status: "pending", purpose: "mfa" };

const pending = (number: string | null, challenge = PUSH) => ({ data: { status: "pending", number, challenge }, error: null });
const outcome = (code: string, status: string) => ({
  data: null,
  error: { message: "", code: 422, json: { error: `Push ${status}`, error_code: code, status } },
});

// The sign-in stops for MFA with `challenge` first.
function mfaSignIn(client: FakeClient, challenge: Record<string, unknown>, methods = ["entra_push", "backup_codes"]) {
  client.signInOrUp.mockImplementation(async () => {
    client.pendingMfaChallenge = { mfa_required: true, mfa_challenge: challenge, available_methods: methods, entra_push: OFFER };
    client.emit(AUTH_CHANGE_EVENTS.MFA_REQUIRED);
    return { data: { mfaRequired: true, mfaChallenge: challenge, availableMethods: methods, entraPush: OFFER }, error: null };
  });
}

// The client signs in on an approved poll, as the real one does.
function approves(client: FakeClient) {
  return async () => {
    await client.signInWithTokenPayload(AUTH_PAYLOAD);
    return { data: { status: "completed", number: null, challenge: { ...PUSH, status: "completed" } }, error: null };
  };
}

async function atMfaStep(client: FakeClient) {
  const r = renderHook(() => useScuteAuthFlow(), { wrapper: makeWrapper(client) });
  await flush();
  await act(async () => {
    await r.result.current.submitIdentifier("pat@msp.example");
  });
  expect(r.result.current.view).toBe("mfa_verify");
  return r;
}

const tick = async (ms = 2000) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  setUrl("/");
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setUrl("/");
});

describe("useScuteAuthFlow with an entra_push MFA step", () => {
  it("polls every 2s, shows the number, and signs in once approved", async () => {
    const client = createFakeClient();
    mfaSignIn(client, PUSH);
    client.pollMfaEntraPush
      .mockResolvedValueOnce(pending(null))
      .mockResolvedValueOnce(pending("42"))
      .mockImplementationOnce(approves(client));
    const { result } = await atMfaStep(client);

    expect(result.current.mfaEntraPushOffer).toEqual(OFFER);
    expect(result.current.mfaEntraPush).toEqual({ token: "chl_push_1", status: "pending", number: null, sentTo: UPN });
    expect(client.pollMfaEntraPush).not.toHaveBeenCalled();

    await tick(1999);
    expect(client.pollMfaEntraPush).not.toHaveBeenCalled();
    await tick(1);
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(1);
    expect(client.pollMfaEntraPush).toHaveBeenCalledWith("chl_push_1");

    await tick();
    expect(result.current.mfaEntraPush?.number).toBe("42");

    await tick();
    await flush();
    expect(client.signInWithTokenPayload).toHaveBeenCalledTimes(1);
    expect(result.current.view).toBe("authenticated");

    await tick(10_000);
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(3);
    expect(client.startMfaEntraPush).not.toHaveBeenCalled();
  });

  it("sends trust_device with the poll where the app offers it", async () => {
    const client = createFakeClient();
    client.getAppData.mockResolvedValue({ data: { device_trust_enabled: true, device_trust_days: 30 }, error: null });
    mfaSignIn(client, PUSH);
    const { result } = await atMfaStep(client);
    expect(result.current.deviceTrustOffered).toBe(true);
    act(() => result.current.setTrustDevice(true));
    await tick();
    expect(client.pollMfaEntraPush).toHaveBeenCalledWith("chl_push_1", { trustDevice: true });
  });

  it("stops on denied, and retry sends a new push it then polls", async () => {
    const client = createFakeClient();
    mfaSignIn(client, PUSH);
    client.pollMfaEntraPush.mockResolvedValueOnce(outcome("entra_push_denied", "denied"));
    const second = { ...PUSH, token: "chl_push_2" };
    client.startMfaEntraPush.mockResolvedValue({ data: { status: "pending", number: null, challenge: second, sentTo: UPN }, error: null });
    const { result } = await atMfaStep(client);

    await tick();
    expect(result.current.mfaEntraPush?.status).toBe("denied");
    expect(result.current.errorCode).toBe("entra_push_denied");
    await tick(10_000);
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(1);

    let message: string | null = "unset";
    await act(async () => {
      message = await result.current.retryMfaEntraPush();
    });
    expect(message).toBeNull();
    expect(client.startMfaEntraPush).toHaveBeenCalledWith("chl_push_1");
    expect(result.current.mfaChallenge).toEqual(second);
    expect(result.current.mfaEntraPush).toEqual({ token: "chl_push_2", status: "pending", number: null, sentTo: UPN });
    expect(result.current.errorCode).toBeNull();

    client.pollMfaEntraPush.mockResolvedValueOnce(pending("17", second));
    await tick();
    expect(client.pollMfaEntraPush).toHaveBeenLastCalledWith("chl_push_2");
    expect(result.current.mfaEntraPush?.number).toBe("17");
  });

  it("stops on expired too", async () => {
    const client = createFakeClient();
    mfaSignIn(client, PUSH);
    client.pollMfaEntraPush.mockResolvedValueOnce(outcome("entra_push_expired", "expired"));
    const { result } = await atMfaStep(client);
    await tick();
    expect(result.current.mfaEntraPush?.status).toBe("expired");
    await tick(10_000);
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(1);
  });

  it("keeps polling through a dropped request", async () => {
    const client = createFakeClient();
    mfaSignIn(client, PUSH);
    client.pollMfaEntraPush
      .mockResolvedValueOnce({ data: null, error: { message: "Bad Gateway", code: 502 } })
      .mockResolvedValueOnce(pending("42"));
    const { result } = await atMfaStep(client);
    await tick();
    await tick();
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(2);
    expect(result.current.mfaEntraPush).toMatchObject({ status: "pending", number: "42" });
  });

  it("switches from a TOTP step to the push, and back, which stops polling", async () => {
    const client = createFakeClient();
    mfaSignIn(client, TOTP, ["totp", "entra_push"]);
    client.startMfaEntraPush.mockResolvedValue({ data: { status: "pending", number: null, challenge: PUSH, sentTo: UPN }, error: null });
    const nextTotp = { ...TOTP, token: "chl_totp_2" };
    client.switchMfaMethod.mockResolvedValue({ data: nextTotp, error: null });
    const { result } = await atMfaStep(client);

    await tick(10_000);
    expect(client.pollMfaEntraPush).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.switchMfaMethod("entra_push");
    });
    expect(client.startMfaEntraPush).toHaveBeenCalledWith("chl_totp_1");
    expect(client.switchMfaMethod).not.toHaveBeenCalled();
    expect(result.current.mfaChallenge).toEqual(PUSH);
    await tick();
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.switchMfaMethod("totp");
    });
    expect(client.switchMfaMethod).toHaveBeenCalledWith("chl_push_1", "totp");
    expect(result.current.mfaChallenge).toEqual(nextTotp);
    expect(result.current.mfaEntraPush).toBeNull();
    await tick(10_000);
    expect(client.pollMfaEntraPush).toHaveBeenCalledTimes(1);
  });

  it("says why when a push can't be sent", async () => {
    const client = createFakeClient();
    mfaSignIn(client, TOTP, ["totp", "entra_push"]);
    client.startMfaEntraPush.mockResolvedValue({
      data: null,
      error: { message: "", code: 409, json: { error: "A push is already in progress", error_code: "entra_push_unavailable" } },
    });
    const { result } = await atMfaStep(client);
    let message: string | null = null;
    await act(async () => {
      message = await result.current.switchMfaMethod("entra_push");
    });
    expect(message).toBe("A push is already in progress");
    expect(result.current.errorCode).toBe("entra_push_unavailable");
    expect(result.current.mfaChallenge).toEqual(TOTP);
    expect(result.current.mfaEntraPush?.status).toBe("failed");
  });
});

describe("ScuteSignIn with an entra_push MFA step", () => {
  async function atStep(client: FakeClient) {
    const Wrapper = makeWrapper(client);
    render(
      <Wrapper>
        <ScuteSignIn />
      </Wrapper>
    );
    await flush();
    const input = screen.getByLabelText("Email");
    fireEvent.change(input, { target: { value: "pat@msp.example" } });
    await act(async () => fireEvent.submit(input.closest("form")!));
    await flush();
    expect(screen.getByRole("heading", { name: "One more step" })).toBeTruthy();
  }

  it("shows the number to enter, where it went, and the other ways in", async () => {
    const client = createFakeClient();
    mfaSignIn(client, PUSH, ["entra_push", "totp", "backup_codes"]);
    client.pollMfaEntraPush.mockResolvedValue(pending("42"));
    await atStep(client);

    expect(screen.getByText("Open Microsoft Authenticator on your phone and enter this number.")).toBeTruthy();
    expect(screen.getByText("Waiting for Microsoft Authenticator")).toBeTruthy();
    expect(screen.getByText(UPN)).toBeTruthy();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);

    await tick();
    const number = screen.getByLabelText("Number to enter: 42");
    expect(number.textContent).toBe("42");
    expect(number.className).toBe("scute-signin__push-number");
    expect(screen.getByRole("button", { name: "Authenticator app" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Backup code" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Microsoft Authenticator" })).toBeNull();
  });

  it("on denied, says so and sends a new request", async () => {
    const client = createFakeClient();
    mfaSignIn(client, PUSH);
    client.pollMfaEntraPush.mockResolvedValueOnce(outcome("entra_push_denied", "denied")).mockResolvedValue(pending(null));
    client.startMfaEntraPush.mockResolvedValue({
      data: { status: "pending", number: null, challenge: { ...PUSH, token: "chl_push_2" }, sentTo: UPN },
      error: null,
    });
    await atStep(client);
    await tick();
    expect(screen.getByText("Push denied")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send a new request" })));
    expect(client.startMfaEntraPush).toHaveBeenCalledWith("chl_push_1");
    expect(screen.queryByRole("button", { name: "Send a new request" })).toBeNull();
    expect(screen.getByText("Waiting for Microsoft Authenticator")).toBeTruthy();
  });

  it("offers Microsoft Authenticator on a TOTP step", async () => {
    const client = createFakeClient();
    mfaSignIn(client, TOTP, ["totp", "entra_push"]);
    client.startMfaEntraPush.mockResolvedValue({ data: { status: "pending", number: null, challenge: PUSH, sentTo: UPN }, error: null });
    await atStep(client);
    expect(screen.getByText("Enter the 6-digit code from your authenticator app.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Microsoft Authenticator" })));
    expect(client.startMfaEntraPush).toHaveBeenCalledWith("chl_totp_1");
    expect(screen.getByText("Open Microsoft Authenticator on your phone and enter this number.")).toBeTruthy();
  });
});
