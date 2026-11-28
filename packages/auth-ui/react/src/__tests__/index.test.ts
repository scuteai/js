import { describe, expect, it } from "vitest";
import * as pkg from "../index";
import { useScuteAuthFlow } from "../useScuteAuthFlow";
import { useUserProfile } from "../useUserProfile";
import { useSessions } from "../useSessions";
import { useAlternatePhones } from "../useAlternatePhones";
import { useSecureAccount } from "../useSecureAccount";
import { ScuteAuthGate } from "../ScuteAuthGate";
import { ScuteSignIn } from "../signin/ScuteSignIn";
import { useScuteSignInStep } from "../signin/parts";
import { useElementAccessRequests, useElementDecisionLog, useElementUserRoles } from "../useAuthzElements";

describe("@scute/auth-ui-react public surface", () => {
  it("exports exactly the headless hooks, the sign-in and the gate component", () => {
    expect(Object.keys(pkg).sort()).toEqual(
      [
        "APP_SETTINGS_UNAVAILABLE",
        "RESEND_COOLDOWN_SECONDS",
        "ScuteAuthGate",
        "ScuteSecureAccountPrompt",
        "ScuteSignIn",
        "useScuteSignInStep",
        "getLastUsedMethod",
        "markLastUsedMethod",
        "useAlternatePhones",
        "useElementAccessRequests",
        "useElementDecisionLog",
        "useElementUserRoles",
        "useMfaSetupPrompt",
        "useScuteAuthFlow",
        "useSecureAccount",
        "useSessions",
        "useUserProfile",
      ].sort()
    );
  });

  it("re-exports the module bindings unchanged", () => {
    expect(pkg.useScuteAuthFlow).toBe(useScuteAuthFlow);
    expect(pkg.useUserProfile).toBe(useUserProfile);
    expect(pkg.useSessions).toBe(useSessions);
    expect(pkg.useAlternatePhones).toBe(useAlternatePhones);
    expect(pkg.useSecureAccount).toBe(useSecureAccount);
    expect(pkg.ScuteAuthGate).toBe(ScuteAuthGate);
    expect(pkg.ScuteSignIn).toBe(ScuteSignIn);
    expect(pkg.useScuteSignInStep).toBe(useScuteSignInStep);
    expect(pkg.useElementUserRoles).toBe(useElementUserRoles);
    expect(pkg.useElementAccessRequests).toBe(useElementAccessRequests);
    expect(pkg.useElementDecisionLog).toBe(useElementDecisionLog);
  });
});
