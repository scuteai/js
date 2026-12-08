"use client";

// The signed-in person's consents (terms and optional purposes): a thin
// React-state wrapper over ScuteClient.getMyConsents / updateMyConsents.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScuteConsentState, ScuteConsentUpdate } from "@scute/js-core";
import { useAuth, useScuteClient } from "./AuthContext";

type ScuteError = { message: string; code?: string } | null;

/**
 * The signed-in person's consents, loaded for the signed-in user and
 * cleared on sign-out.
 *
 * Usage:
 *
 *     const { consents, loading, update } = useConsents();
 *     consents?.terms.up_to_date;                       // accepted the current terms?
 *     await update({ purposes: { marketing_email: false } });
 *     await update({ acceptTerms: true });
 */
export function useConsents() {
  const client = useScuteClient();
  const { isAuthenticated, user } = useAuth();
  const [consents, setConsents] = useState<ScuteConsentState | null>(null);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<ScuteError>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!isAuthenticated) {
      // Signed out: nothing to load, and no request.
      setConsents(null);
      setLoading(false);
      setError(null);
      return { data: null, error: null };
    }
    setLoading(true);
    setError(null);
    const { data, error: err } = await client.getMyConsents();
    if (!mountedRef.current) return { data: null, error: null };
    setLoading(false);
    if (err || !data) {
      setError((err as any) ?? null);
      return { data: null, error: err ?? null };
    }
    setConsents(data);
    return { data, error: null };
    // Reload when the signed-in user changes (sign in, sign out, switch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, isAuthenticated, user?.id]);

  /** Accept the current terms and/or grant or withdraw purposes; keeps the new state. */
  const update = useCallback(
    async (changes: ScuteConsentUpdate) => {
      setUpdating(true);
      setError(null);
      const { data, error: err } = await client.updateMyConsents(changes);
      if (!mountedRef.current) return { data, error: err };
      setUpdating(false);
      if (err || !data) {
        setError((err as any) ?? null);
        return { data: null, error: err ?? null };
      }
      setConsents(data);
      return { data, error: null };
    },
    [client]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  return {
    consents,
    /** Whether the person has accepted the app's current terms (null until loaded). */
    termsUpToDate: consents ? consents.terms.up_to_date : null,
    loading,
    updating,
    error,
    refresh,
    update,
  };
}
