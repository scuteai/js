import { guards, PII_KINDS, type ContentOptions, type Guard, type Mode, type PiiKind } from "@scute/harness";

type Env = Record<string, string | undefined>;

const on = (value: string | undefined) => !!value && ["1", "true", "on", "yes"].includes(value.toLowerCase());
const off = (value: string | undefined) => !!value && ["0", "false", "off", "no"].includes(value.toLowerCase());

function oneOf<T extends string>(env: Env, name: string, allowed: readonly T[]): T | undefined {
  const value = env[name]?.trim().toLowerCase();
  if (!value) return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`${name} has to be one of: ${allowed.join(", ")}`);
  return value as T;
}

/**
 * The content guard's options from the environment, for the CLI:
 *
 *   MCP_CONTENT=1                         turn the guard on (off by default)
 *   MCP_CONTENT_PII=ssn,card              PII kinds to redact (ssn, card, email, phone, iban, ip, dob)
 *   MCP_CONTENT_ARGS=redact               PII in tool arguments: allow (default), redact, block
 *   MCP_CONTENT_SECRETS_IN_ARGS=redact    credentials in tool arguments: block (default), redact
 *   MCP_CONTENT_SECRETS=0                 don't look for credentials
 *   MCP_CONTENT_INJECTION=flag            instructions in results: block (default), flag, off
 *   MCP_CONTENT_PLACEHOLDERS=detailed     "[secret:aws_access_key removed]" instead of "[secret removed]"
 *   MCP_CONTENT_REPORT=0                  don't send detection counts to Scute
 *   MCP_CONTENT_MODE=monitor              observe, monitor or enforce (default)
 *
 * Returns undefined when MCP_CONTENT isn't on; a value that isn't understood throws.
 */
export function contentOptionsFromEnv(env: Env): ContentOptions | undefined {
  if (!on(env.MCP_CONTENT)) return undefined;
  const options: ContentOptions = {};

  const pii = (env.MCP_CONTENT_PII ?? "").split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
  const unknown = pii.filter((k) => !(PII_KINDS as readonly string[]).includes(k));
  if (unknown.length) throw new Error(`MCP_CONTENT_PII: unknown kind ${unknown.join(", ")} (use ${PII_KINDS.join(", ")})`);
  if (pii.length) options.pii = pii as PiiKind[];

  const args = oneOf(env, "MCP_CONTENT_ARGS", ["allow", "redact", "block"] as const);
  if (args) options.args = args;
  const secretsInArgs = oneOf(env, "MCP_CONTENT_SECRETS_IN_ARGS", ["block", "redact"] as const);
  if (secretsInArgs) options.secretsInArgs = secretsInArgs;
  if (off(env.MCP_CONTENT_SECRETS)) options.secrets = false;
  const injection = oneOf(env, "MCP_CONTENT_INJECTION", ["block", "flag", "off"] as const);
  if (injection) options.injection = injection === "off" ? false : injection;
  const placeholders = oneOf(env, "MCP_CONTENT_PLACEHOLDERS", ["kind", "detailed"] as const);
  if (placeholders) options.placeholders = placeholders;
  if (off(env.MCP_CONTENT_REPORT)) options.report = false;
  const mode = oneOf(env, "MCP_CONTENT_MODE", ["observe", "monitor", "enforce"] as const);
  if (mode) options.mode = mode as Mode;
  return options;
}

/** The gateway's guards from the environment: undefined (the default, permissions only) unless MCP_CONTENT is on. */
export function guardsFromEnv(env: Env): Guard[] | undefined {
  const content = contentOptionsFromEnv(env);
  return content ? [guards.permissions(), guards.content(content)] : undefined;
}
