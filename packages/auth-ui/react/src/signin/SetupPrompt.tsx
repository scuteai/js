"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, ErrorBox, Icon, TextButton, useInPreview } from "./parts";

// The "Secure your account with 2FA" card: ScuteSignIn's setup prompt (view
// "mfa_enroll_suggest" with `mfaSetupPrompt`) and ScuteSecureAccountPrompt.
// Drawn from props only; the caller starts the enrollment.

/** A factor the prompt can start: what the app allows, in its order. */
export type PromptMethod = "totp" | "sms" | "email";

export const PROMPT_METHODS: readonly string[] = ["totp", "sms", "email"];

export const PROMPT_TITLE = "Secure your account with 2FA";

const PRIMARY_LABELS: Record<PromptMethod, string> = {
  totp: "Set up authenticator app",
  sms: "Set up text message codes",
  email: "Set up email codes",
};

/** Who the prompt is for: drawn as their picture or their initials. */
export type PromptPerson = { email?: string | null; phone?: string | null; meta?: Record<string, unknown> | null } | null | undefined;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Up to two initials: from the name in the user's meta, else the email's first letter. */
export function initialsOf(person: PromptPerson): string {
  const meta = person?.meta ?? {};
  const name = text(meta.name) ?? text(meta.full_name) ??
    ([text(meta.first_name), text(meta.last_name)].filter(Boolean).join(" ") || null);
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2)).toUpperCase();
  }
  const email = text(person?.email);
  if (email) return email[0].toUpperCase();
  return "";
}

/** An https picture from the user's meta (avatar_url, avatar, picture, image), else null. */
export function avatarOf(person: PromptPerson): string | null {
  const meta = person?.meta ?? {};
  for (const key of ["avatar_url", "avatar", "picture", "image"]) {
    const v = text(meta[key]);
    if (v && /^https:\/\//i.test(v)) return v;
  }
  return null;
}

function Avatar({ person }: { person: PromptPerson }) {
  const src = avatarOf(person);
  const [broken, setBroken] = useState(false);
  const initials = initialsOf(person);
  return (
    <span className="scute-nudge__avatar" aria-hidden="true">
      {src && !broken ? <img src={src} alt="" onError={() => setBroken(true)} /> : initials || <Icon name="user" size={28} />}
      <span className="scute-nudge__badge">
        <Icon name="shield" size={14} />
      </span>
    </span>
  );
}

/** The heading, focused when it opens (not in a preview). */
function PromptTitle({ children, focus }: { children: ReactNode; focus: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const preview = useInPreview();
  useEffect(() => {
    if (focus && !preview) ref.current?.focus({ preventScroll: true });
    // Once, when the card opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <h1 ref={ref} tabIndex={-1} className="scute-nudge__title" data-scute-title>
      {children}
    </h1>
  );
}

function Row({ icon, title, children }: { icon: string; title: string; children: ReactNode }) {
  return (
    <div className="scute-nudge__row">
      <span className="scute-nudge__tile" aria-hidden="true">
        <Icon name={icon} size={18} />
      </span>
      <div>
        <p className="scute-nudge__row-title">{title}</p>
        <p className="scute-nudge__row-body">{children}</p>
      </div>
    </div>
  );
}

function SecondRow({ method, appName, backupCodes }: { method: PromptMethod | null; appName: string | null; backupCodes: boolean }) {
  if (method === "sms") {
    return <Row icon="smartphone" title="Have your phone ready">We&apos;ll text a 6-digit code to the number you add.</Row>;
  }
  if (method === "email") {
    return <Row icon="mail" title="Check your inbox">We&apos;ll email a 6-digit code to the address you add.</Row>;
  }
  if (method === "totp") {
    return (
      <Row icon="smartphone" title="Have an authenticator ready">
        Use an app like 1Password or Google Authenticator. You&apos;ll add {appName ?? "this account"} to the app
        {backupCodes ? " and save your recovery codes" : ""}.
      </Row>
    );
  }
  return null;
}

export type SetupPromptCardProps = {
  person: PromptPerson;
  appName: string | null;
  /** The factor the primary button starts; null when none can be set up here. */
  method: PromptMethod | null;
  /** The app takes backup codes: they are offered after the factor. */
  backupCodes: boolean;
  onPrimary: () => void;
  /** Other factors the app allows: "Use another method". */
  onOtherMethods?: () => void;
  onSkip?: () => void;
  skippable: boolean;
  skipLabel?: string;
  busy?: boolean;
  error?: string | null;
  title?: ReactNode;
  description?: ReactNode;
  /** Focus the heading when the card opens. */
  focus?: boolean;
};

/** The setup prompt itself. @internal */
export function SetupPromptCard({
  person,
  appName,
  method,
  backupCodes,
  onPrimary,
  onOtherMethods,
  onSkip,
  skippable,
  skipLabel = "Skip setup",
  busy,
  error,
  title,
  description,
  focus = true,
}: SetupPromptCardProps) {
  const preview = useInPreview();
  return (
    <section className="scute-nudge" data-scute-setup-prompt>
      <Avatar person={person} />
      <PromptTitle focus={focus}>{title ?? PROMPT_TITLE}</PromptTitle>
      {description && <p className="scute-nudge__lead">{description}</p>}
      <div className="scute-nudge__rows">
        <Row icon="lock" title="Add a second check">
          Helps protect your account if your sign-in details are stolen.
        </Row>
        <SecondRow method={method} appName={appName} backupCodes={backupCodes} />
      </div>
      <p className="scute-nudge__foot">A second factor may be required in the future.</p>
      {error && <ErrorBox>{error}</ErrorBox>}
      {method ? (
        <>
          <Button variant="primary" busy={busy} onClick={onPrimary} data-scute-setup-primary>
            {PRIMARY_LABELS[method]}
          </Button>
          {onOtherMethods && <TextButton onClick={onOtherMethods} disabled={busy}>Use another method</TextButton>}
          {skippable && onSkip && <TextButton onClick={onSkip} disabled={busy}>{skipLabel}</TextButton>}
        </>
      ) : (
        // Nothing the app allows can be set up here: only go on.
        onSkip && <Button variant="primary" autoFocus={!preview} onClick={onSkip}>Continue</Button>
      )}
    </section>
  );
}

/**
 * The recovery codes, shown once after a factor was set up. Copy puts them
 * on the clipboard; Continue means they were saved. @internal
 */
export function BackupCodesPanel({ codes, onDone, doneLabel = "I saved my codes" }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section className="scute-nudge" data-step="setup" data-scute-backup-codes>
      <PromptTitle focus>Save your recovery codes</PromptTitle>
      <p className="scute-nudge__lead">
        If you lose your authenticator, sign in with one of these. Each code works once, and they won&apos;t be shown again.
      </p>
      <ul className="scute-codes" aria-label="Recovery codes">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <Button onClick={copy}>{copied ? "Copied" : "Copy codes"}</Button>
      <Button variant="primary" onClick={onDone} className="scute-signin__mt-12">{doneLabel}</Button>
    </section>
  );
}

/** The first factor the prompt can start, from what the app allows (in its order). */
export const firstPromptMethod = (methods: ReadonlyArray<string>): PromptMethod | null =>
  (methods.find((m) => PROMPT_METHODS.includes(m)) as PromptMethod | undefined) ?? null;
