"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { renderSVG } from "uqr";
import { useAuth } from "@scute/react-hooks";
import { useSecureAccount, type SecureMethodKey } from "./useSecureAccount";
import { Button, CodeBoxes, ErrorBox, FocusContext, Lead, TextButton, Title, Token, Waiting } from "./signin/parts";
import { BackupCodesPanel, PROMPT_METHODS, SetupPromptCard, type PromptMethod } from "./signin/SetupPrompt";
import { MFA_LABELS, MFA_SETUP_LABELS } from "./signin/messages";
import { useCode, VerifyButton } from "./signin/ScuteSignIn";
import { SIGN_IN_CSS } from "./signin/styles";
import { themeVars } from "./signin/theme";
import type { ScuteSignInAppearance } from "./signin/types";

/** How the prompt looks: the same theming as ScuteSignIn. */
export type ScuteSecureAccountPromptAppearance = Pick<
  ScuteSignInAppearance,
  "accentColor" | "theme" | "radius" | "fontFamily" | "className"
> & {
  /**
   * "inline" (default): the card alone, placed in your page. "page": the
   * card centered on a page of its own (the window's height). "fill": the
   * same, sized to its container (a modal, a panel).
   */
  layout?: "inline" | "page" | "fill";
};

export type ScuteSecureAccountPromptProps = {
  /** Called when a second factor is set up (and the recovery codes, if any, saved). */
  onComplete?: () => void;
  /** Called on "Skip setup". */
  onSkip?: () => void;
  /** Show "Skip setup". Default true. */
  skippable?: boolean;
  appearance?: ScuteSecureAccountPromptAppearance;
  /** The heading. Default "Secure your account with 2FA". */
  title?: ReactNode;
  /** A line under the heading. Default: none. */
  description?: ReactNode;
};

const isPromptMethod = (key: SecureMethodKey): key is PromptMethod => PROMPT_METHODS.includes(key);

/**
 * ScuteSecureAccountPrompt: the "Secure your account with 2FA" prompt on
 * its own, for a page that runs its own sign-in or shows the prompt
 * anywhere (a settings page, after its own login). Offers the second
 * factors the app allows (its Authentication page), sets the first one up
 * inline (an authenticator app: QR code, code, recovery codes), and
 * "Use another method" for the others. Needs a signed-in person and the
 * Scute AuthContextProvider above it; renders nothing while signed out.
 * Pair it with useMfaSetupPrompt() to show it only when the app asks.
 *
 * @example
 * ```tsx
 * const prompt = useMfaSetupPrompt();
 * {prompt.shouldPrompt && (
 *   <ScuteSecureAccountPrompt onComplete={prompt.refresh} onSkip={prompt.dismiss} />
 * )}
 * ```
 */
export function ScuteSecureAccountPrompt({
  onComplete,
  onSkip,
  skippable = true,
  appearance = {},
  title,
  description,
}: ScuteSecureAccountPromptProps) {
  const { theme = "light", radius = "medium", layout = "inline", className } = appearance;
  const vars = useMemo(() => themeVars({ accentColor: appearance.accentColor, fontFamily: appearance.fontFamily }), [appearance.accentColor, appearance.fontFamily]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusShown = useRef(false);
  return (
    <div
      data-scute-auth
      data-scute-signin
      data-scute-secure-account-prompt
      data-scute-theme={theme}
      data-scute-layout={layout}
      data-scute-radius={radius}
      className={`scute-signin${className ? ` ${className}` : ""}`}
      style={vars}
    >
      <style>{SIGN_IN_CSS}</style>
      <FocusContext.Provider value={focusShown}>
        <Prompt onComplete={onComplete} onSkip={onSkip} skippable={skippable} title={title} description={description} />
      </FocusContext.Provider>
    </div>
  );
}

function Prompt({ onComplete, onSkip, skippable, title, description }: Omit<ScuteSecureAccountPromptProps, "appearance">) {
  const sa = useSecureAccount();
  const { user } = useAuth();
  // Choosing among the allowed factors, or the address for a text or email code.
  const [choosing, setChoosing] = useState(false);
  const [destinationFor, setDestinationFor] = useState<"sms" | "email" | null>(null);
  const backupTried = useRef(false);

  const offered = sa.methods.filter((m) => m.allowed && isPromptMethod(m.key));
  const backupAllowed = sa.methods.some((m) => m.key === "backup_codes" && m.allowed);
  const backupEnrolled = sa.methods.some((m) => m.key === "backup_codes" && m.enrolled);
  const enrolled = offered.some((m) => m.enrolled);
  const active = sa.activeMethod;
  const factorActive = active !== null && isPromptMethod(active);
  const coding = factorActive && (sa.phase === "pending_verify" || sa.phase === "verifying" ||
    (sa.phase === "error" && sa.error?.code === "verify_failed"));
  const justVerified = factorActive && sa.phase === "verified";

  // A factor set up: make the recovery codes once, where the app takes them.
  useEffect(() => {
    if (!justVerified || backupTried.current) return;
    backupTried.current = true;
    if (backupAllowed && !backupEnrolled) void sa.startEnroll("backup_codes");
  }, [justVerified, backupAllowed, backupEnrolled, sa]);

  if (sa.loading && !active) return <Waiting center>Loading</Waiting>;
  if (!sa.isAuthenticated) return null;

  const start = (key: PromptMethod) => {
    setChoosing(false);
    if (key === "totp") {
      setDestinationFor(null);
      void sa.startEnroll("totp");
    } else {
      setDestinationFor(key);
    }
  };
  const backToStart = () => {
    sa.cancelEnroll();
    setDestinationFor(null);
    setChoosing(false);
  };
  const error = sa.error && sa.error.code !== "verify_failed" ? sa.error.message : null;

  if (sa.backupCodes) {
    return (
      <BackupCodesPanel
        codes={sa.backupCodes}
        onDone={() => {
          sa.clearBackupCodes();
          onComplete?.();
        }}
      />
    );
  }
  if (active === "backup_codes" && sa.phase === "enrolling") {
    return <section className="scute-nudge" data-step="setup"><Waiting center>Making your recovery codes</Waiting></section>;
  }
  if (coding) {
    return <CodeCard sa={sa} method={active as PromptMethod} onBack={backToStart} />;
  }
  if (justVerified && backupAllowed && !backupEnrolled && !backupTried.current) {
    return <section className="scute-nudge" data-step="setup"><Waiting center>Finishing up</Waiting></section>;
  }
  if (enrolled || justVerified || (active === "backup_codes" && (sa.phase === "verified" || sa.phase === "error"))) {
    return (
      <section className="scute-nudge" data-step="setup" data-scute-setup-done>
        <Title>Two-factor authentication is on</Title>
        <Lead>Next time you sign in, you&apos;ll be asked for your second factor.</Lead>
        {onComplete && (
          <Button variant="primary" onClick={onComplete} className="scute-signin__mt-24">Continue</Button>
        )}
      </section>
    );
  }
  if (destinationFor) {
    return <DestinationCard sa={sa} method={destinationFor} error={error} onBack={backToStart} />;
  }
  if (choosing) {
    return (
      <section className="scute-nudge" data-step="setup">
        <Title focus={false}>Choose a second factor</Title>
        <Lead>Pick how you want to confirm it&apos;s you when you sign in.</Lead>
        <div className="scute-signin__others-list scute-signin__mt-24" role="group" aria-label="Second factor">
          {offered.map((m) => (
            <Button key={m.key} align="start" onClick={() => start(m.key as PromptMethod)}>
              {MFA_SETUP_LABELS[m.key] ?? m.label}
            </Button>
          ))}
        </div>
        <TextButton onClick={() => setChoosing(false)}>Back</TextButton>
      </section>
    );
  }

  const first = (offered[0]?.key as PromptMethod | undefined) ?? null;
  return (
    <SetupPromptCard
      person={user}
      appName={sa.appName}
      method={first}
      backupCodes={backupAllowed}
      busy={sa.phase === "enrolling"}
      error={error}
      title={title}
      description={description}
      skippable={skippable !== false}
      onPrimary={() => first && start(first)}
      onOtherMethods={offered.length > 1 ? () => setChoosing(true) : undefined}
      onSkip={onSkip}
    />
  );
}

type SecureAccount = ReturnType<typeof useSecureAccount>;

function DestinationCard({ sa, method, error, onBack }: { sa: SecureAccount; method: "sms" | "email"; error: string | null; onBack: () => void }) {
  const phone = method === "sms";
  const busy = sa.phase === "enrolling";
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const value = String(new FormData(e.currentTarget).get("destination") ?? "").trim();
    if (value) void sa.startEnroll(method, { secret_data: value });
  };
  return (
    <form className="scute-nudge" data-step="setup" onSubmit={submit}>
      <Title focus={false}>{phone ? "Get codes by text message" : "Get codes by email"}</Title>
      <Lead>{phone ? "Enter the phone number to text your sign-in codes to." : "Enter the email to send your sign-in codes to."}</Lead>
      <label htmlFor="scute-prompt-destination" className="scute-signin__label">{phone ? "Phone number" : "Email"}</label>
      <input
        id="scute-prompt-destination"
        name="destination"
        type={phone ? "tel" : "email"}
        autoComplete={phone ? "tel" : "email"}
        autoFocus
        required
        placeholder={phone ? "+1 555 123 4567" : "name@company.com"}
        readOnly={busy}
        aria-invalid={!!error || undefined}
        className="scute-signin__input"
        data-scute-input
      />
      {error && <ErrorBox>{error}</ErrorBox>}
      <Button type="submit" variant="primary" busy={busy} className="scute-signin__mt-24">Send a code</Button>
      <TextButton onClick={onBack} disabled={busy}>Back</TextButton>
    </form>
  );
}

function CodeCard({ sa, method, onBack }: { sa: SecureAccount; method: PromptMethod; onBack: () => void }) {
  const wrongMessage = sa.error?.code === "verify_failed" ? sa.error.message : null;
  const c = useCode(6, sa.submitCode, wrongMessage);
  const link = sa.provisioningUri?.startsWith("otpauth://") ? sa.provisioningUri : null;
  const label = MFA_LABELS[method] ?? method;
  return (
    <form className="scute-nudge" data-step="setup" onSubmit={c.onSubmit}>
      <Title focus={false}>{method === "totp" ? "Set up your authenticator app" : "Enter the code"}</Title>
      {method === "totp" ? (
        <>
          <Lead>
            {link
              ? "Scan this QR code with your authenticator app, then enter the 6-digit code it shows."
              : "Add this account to your authenticator app, then enter the 6-digit code it shows."}
          </Lead>
          {link && (
            <>
              <div className="scute-signin__qr" role="img" aria-label="QR code for your authenticator app"
                   // An SVG made here from the otpauth link: paths only, no text from the server.
                   dangerouslySetInnerHTML={{ __html: renderSVG(link, { border: 2 }) }} />
              <p className="scute-signin__status">
                <a className="scute-signin__link" href={link}>Open in your authenticator app</a>
              </p>
            </>
          )}
          {sa.secret && (
            <p className="scute-signin__status">
              Or enter this key: <Token>{sa.secret}</Token>
            </p>
          )}
        </>
      ) : (
        <Lead>Enter the 6-digit code we sent {method === "sms" ? "to your phone" : "to your email"}.</Lead>
      )}
      <CodeBoxes label={label} value={c.code} disabled={c.busy} invalid={c.wrong} focusKey={c.focusKey}
                 onChange={c.onChange} describedBy={c.wrong ? "scute-prompt-code-error" : undefined} />
      {c.wrong && <ErrorBox id="scute-prompt-code-error">That code didn&apos;t work. Try again.</ErrorBox>}
      <VerifyButton busy={c.busy} full={c.full} />
      <TextButton onClick={onBack} disabled={c.busy}>Use another method</TextButton>
    </form>
  );
}
