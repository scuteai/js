import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTH_CHANGE_EVENTS } from "@scute/js-core";
import { useConsents } from "../useConsents";
import {
  authenticatedSession,
  createFakeClient,
  makeUser,
  makeWrapper,
  unauthenticatedSession,
} from "./fakeScuteClient";

afterEach(() => {
  vi.restoreAllMocks();
});

const state = (granted: boolean, upToDate = true) => ({
  terms: {
    required: true,
    current_version: "2026-12-08",
    accepted_version: upToDate ? "2026-12-08" : "2026-12-01",
    accepted_at: "2026-12-01T10:00:00Z",
    up_to_date: upToDate,
    terms_url: "https://example.com/terms",
    privacy_url: null,
  },
  purposes: [{ key: "marketing_email", label: "Product news by email", granted, updated_at: null }],
  history: [],
});

function signedIn(overrides: Record<string, unknown> = {}) {
  const client = createFakeClient({
    getMyConsents: vi.fn(async () => ({ data: state(true), error: null })),
    updateMyConsents: vi.fn(async () => ({ data: state(false), error: null })),
    ...overrides,
  });
  const rendered = renderHook(() => useConsents(), { wrapper: makeWrapper(client) });
  act(() => client.emit(AUTH_CHANGE_EVENTS.SIGNED_IN, authenticatedSession(), makeUser()));
  return { client, ...rendered };
}

describe("useConsents", () => {
  it("throws outside AuthContextProvider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useConsents())).toThrow("useScuteClient must be used within a AuthContextProvider.");
  });

  it("asks nothing while signed out", () => {
    const client = createFakeClient({ getMyConsents: vi.fn() });
    const { result } = renderHook(() => useConsents(), { wrapper: makeWrapper(client) });
    expect(client.getMyConsents).not.toHaveBeenCalled();
    expect(result.current.consents).toBeNull();
    expect(result.current.termsUpToDate).toBeNull();
  });

  it("loads once signed in", async () => {
    const { client, result } = signedIn();
    await waitFor(() => expect(result.current.consents).toEqual(state(true)));
    expect(client.getMyConsents).toHaveBeenCalledTimes(1);
    expect(result.current.termsUpToDate).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("updates and keeps the new state", async () => {
    const { client, result } = signedIn();
    await waitFor(() => expect(result.current.consents).not.toBeNull());

    await act(async () => {
      const out = await result.current.update({ purposes: { marketing_email: false } });
      expect(out.error).toBeNull();
    });

    expect(client.updateMyConsents).toHaveBeenCalledWith({ purposes: { marketing_email: false } });
    expect(result.current.consents?.purposes[0].granted).toBe(false);
    expect(result.current.updating).toBe(false);
  });

  it("keeps the old state and exposes the error when an update fails", async () => {
    const failure = { message: "nope", code: "422" };
    const { result } = signedIn({ updateMyConsents: vi.fn(async () => ({ data: null, error: failure })) });
    await waitFor(() => expect(result.current.consents).not.toBeNull());

    await act(async () => {
      await result.current.update({ acceptTerms: true });
    });

    expect(result.current.error).toEqual(failure);
    expect(result.current.consents).toEqual(state(true));
  });

  it("exposes a load error", async () => {
    const failure = { message: "down" };
    const { result } = signedIn({ getMyConsents: vi.fn(async () => ({ data: null, error: failure })) });
    await waitFor(() => expect(result.current.error).toEqual(failure));
    expect(result.current.consents).toBeNull();
  });

  it("clears on sign-out", async () => {
    const { client, result } = signedIn();
    await waitFor(() => expect(result.current.consents).not.toBeNull());
    act(() => client.emit(AUTH_CHANGE_EVENTS.SIGNED_OUT, unauthenticatedSession(), null));
    await waitFor(() => expect(result.current.consents).toBeNull());
    expect(client.getMyConsents).toHaveBeenCalledTimes(1);
  });
});
