"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth, useScuteClient } from "@scute/react-hooks";
import type { ScuteMfaStatus } from "@scute/js-core";

const DISMISS_KEY = "scute:mfa-setup-prompt-dismissed";

const dismissKey = (userId: unknown) => `${DISMISS_KEY}:${String(userId ?? "")}`;

function readDismissed(userId: unknown): boolean {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(dismissKey(userId)) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(userId: unknown) {
  try {
    window.sessionStorage.setItem(dismissKey(userId), "1");
  } catch {
    // Storage blocked (a private window, a sandboxed frame): dismissed for this page only.
  }
}

export type UseMfaSetupPromptResult = {
  /**
   * Show the "Secure your account with 2FA" prompt: the app asks people
   * without a second factor to set one up (`setup_prompt`), this person
   * has none (`mfa_enabled` false), and they have not dismissed it in this
   * browser session.
   */
  shouldPrompt: boolean;
  /** True while the MFA status loads. */
  loading: boolean;
  /** The MFA status (GET /mfa/status), or null while signed out or not loaded. */
  status: ScuteMfaStatus | null;
  /** Hide the prompt for the rest of this browser session (sessionStorage, per user). */
  dismiss: () => void;
  /** Read the MFA status again (after the person set a factor up elsewhere). */
  refresh: () => Promise<void>;
};

/**
 * Whether to show the 2FA setup prompt to the signed-in person, for
 * integrators who run their own sign-in or show the prompt elsewhere (a
 * settings page, after their own login). Reads GET /mfa/status; nothing is
 * shown while signed out.
 *
 * @example
 * ```tsx
 * const prompt = useMfaSetupPrompt();
 * if (prompt.shouldPrompt) {
 *   return <ScuteSecureAccountPrompt onComplete={prompt.refresh} onSkip={prompt.dismiss} />;
 * }
 * ```
 */
export function useMfaSetupPrompt(): UseMfaSetupPromptResult {
  const client = useScuteClient();
  const { isAuthenticated, isLoading, user } = useAuth();
  const userId = (user as any)?.id ?? null;
  const [status, setStatus] = useState<ScuteMfaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(readDismissed(userId));
  }, [userId]);

  const refresh = useCallback(async () => {
    if (!isAuthenticated) {
      setStatus(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { data } = await client.getMfaStatus();
      setStatus(data ?? null);
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, [client, isAuthenticated]);

  useEffect(() => {
    if (isLoading) return;
    void refresh();
  }, [isLoading, refresh, userId]);

  const dismiss = useCallback(() => {
    writeDismissed(userId);
    setDismissed(true);
  }, [userId]);

  const shouldPrompt = isAuthenticated && !loading && !dismissed &&
    status?.setup_prompt === true && status.mfa_enabled !== true;

  return { shouldPrompt, loading: loading || isLoading, status, dismiss, refresh };
}
