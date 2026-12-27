// Pattern detectors for the content guard: credentials and personal data in
// a piece of text, as spans. The Python and Ruby SDKs carry the same rules;
// the shared vectors in __tests__/fixtures/content-vectors.json keep the
// three aligned.
//
// Every pattern starts only where a token starts (the lookbehinds) or at a
// literal, and has bounded repeats without nested quantifiers, so matching
// stays linear on hostile input.

export type PiiKind = "ssn" | "card" | "email" | "phone" | "iban" | "ip" | "dob";

export const PII_KINDS: readonly PiiKind[] = ["ssn", "card", "email", "phone", "iban", "ip", "dob"];

/** One detection in a text: `kind` is "secret" or a PII kind, `sub` names the detector. */
export type Span = { kind: string; sub?: string; start: number; end: number };

export type DetectConfig = { secrets: boolean; pii: readonly PiiKind[] };

type Rule = {
  sub?: string;
  re: RegExp;
  /** The finding is capture group 1, which always ends the match. */
  group?: boolean;
  /** Keeps the match, or the leading part of it that this returns. */
  fit?: (value: string) => boolean | string;
};

// ── Checks ──────────────────────────────────────────────────────────────────

const luhn = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
};

const card = (m: string) => {
  const digits = m.replace(/\D/g, "");
  return digits.length >= 13 && digits.length <= 19 && luhn(digits);
};

/** Shannon entropy, in bits per character. */
export function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const n = value.length;
  let h = 0;
  for (const c of counts.values()) h -= (c / n) * Math.log2(c / n);
  return h;
}

const PLACEHOLDER =
  /^(?:\$\{?[A-Za-z_][A-Za-z0-9_]{0,63}\}?|<[^<>]{1,64}>|\{\{?[^{}]{1,64}\}\}?|\[[^\[\]]{1,64}\]|%[sd]|x{3,}|\*{3,}|\.{3,}|pass(?:word|wd|w0rd)?|pwd|secret|token|redacted|placeholder|null|none|nil|true|false|undefined|(?:your|my|change|example|test|dummy|sample|fake)[A-Za-z0-9_-]{0,40})$/i;

const notPlaceholder = (value: string) => !PLACEHOLDER.test(value);

const count = (value: string, re: RegExp) => (value.match(re) ?? []).length;

/**
 * A value after a label ("password=", "Bearer ") that reads as a credential,
 * not a word, an identifier or a path: a digit and a letter, then either
 * three character classes or a long single-case token, and enough entropy.
 */
export function looksSecret(value: string): boolean {
  if (value.length < 8 || PLACEHOLDER.test(value)) return false;
  if (value[0] === "/" || value[0] === "~") return false;
  const digits = count(value, /[0-9]/g);
  const lower = count(value, /[a-z]/g);
  const upper = count(value, /[A-Z]/g);
  const symbols = count(value, /[^A-Za-z0-9_-]/g);
  if (!digits || !(lower + upper)) return false;
  const classes = (digits ? 1 : 0) + (lower ? 1 : 0) + (upper ? 1 : 0) + (symbols ? 1 : 0);
  if (classes < 3) {
    const token = value.length >= 16 && digits >= 4 && lower + upper >= 4 && digits + lower + upper === value.length;
    if (!token) return false;
  }
  return entropy(value) >= 3.0;
}

const mixed = (value: string) => /[0-9]/.test(value) && /[A-Za-z]/.test(value);

// Country code and total length, from the IBAN registry.
const IBAN_LENGTHS =
  "AD24AE23AL28AT20AZ28BA20BE16BG22BH22BR29BY28CH21CR22CY28CZ24DE22DK18DO28EE20EG29ES24FI18FO18FR27GB22GE22GI23GL18GR27GT28HR21HU28IE22IL23IQ23IS26IT27JO30KW30KZ20LB28LC32LI21LT20LU20LV21MC27MD24ME22MK19MR27MT31MU30NL18NO15PK24PL28PS29PT25QA29RO24RS22SA24SC31SE24SI19SK24SM27ST25SV28TL23TN24TR26UA29VA22VG24XK20";

const ibanLength = (country: string): number => {
  for (let i = 0; i < IBAN_LENGTHS.length; i += 4) {
    if (IBAN_LENGTHS.slice(i, i + 2) === country) return Number(IBAN_LENGTHS.slice(i + 2, i + 4));
  }
  return 0;
};

/** ISO 13616: the right length for the country, and mod 97 of the rearranged number is 1. */
export function ibanValid(compact: string): boolean {
  if (compact.length !== ibanLength(compact.slice(0, 2))) return false;
  const moved = compact.slice(4) + compact.slice(0, 4);
  let rem = 0;
  for (let i = 0; i < moved.length; i++) {
    const code = moved.charCodeAt(i);
    const n = code >= 65 ? code - 55 : code - 48;
    rem = n > 9 ? (rem * 100 + n) % 97 : (rem * 10 + n) % 97;
  }
  return rem === 1;
}

/** The leading part of a candidate that is a valid IBAN (the pattern can run into the next word). */
const iban = (m: string): boolean | string => {
  let candidate = m;
  for (;;) {
    if (ibanValid(candidate.replace(/ /g, ""))) return candidate;
    const cut = candidate.lastIndexOf(" ");
    if (cut < 15) return false;
    candidate = candidate.slice(0, cut);
  }
};

/** A full or "::"-compressed IPv6 address; hex-only words like "ab::cd" need a digit or a third colon. */
const ipv6 = (m: string): boolean => {
  const groups = m.split(":");
  const colons = groups.length - 1;
  if (colons < 2 || colons > 7) return false;
  if (groups.some((g) => g.length > 4)) return false;
  const compressed = m.includes("::");
  if (m.indexOf("::") !== m.lastIndexOf("::") || m.includes(":::")) return false;
  if (!compressed) return colons === 7 && groups.every((g) => g.length > 0);
  if ((m.startsWith(":") && !m.startsWith("::")) || (m.endsWith(":") && !m.endsWith("::"))) return false;
  return colons >= 3 || /[0-9]/.test(m);
};

// ── Rules ───────────────────────────────────────────────────────────────────

const B = "(?<![A-Za-z0-9_-])";
const rx = (source: string, flags = "g") => new RegExp(source, flags);

/** Credentials, most specific first: on overlap the earlier rule keeps the span. */
const SECRET_RULES: Rule[] = [
  { sub: "jwt", re: rx("(?<![A-Za-z0-9_.-])eyJ[A-Za-z0-9_-]{10,4096}\\.eyJ[A-Za-z0-9_-]{10,8192}\\.[A-Za-z0-9_-]{10,4096}") },
  { sub: "anthropic_api_key", re: rx(`${B}sk-ant-[A-Za-z0-9_-]{20,256}`) },
  { sub: "openai_api_key", re: rx(`${B}sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,256}`) },
  // A digit somewhere: hyphenated names ("sk-button-primary-large-rounded") are not keys.
  { sub: "sk_api_key", re: rx(`${B}sk-[A-Za-z0-9_-]{20,256}`), fit: (value) => /[0-9]/.test(value) },
  { sub: "stripe_key", re: rx(`${B}[sr]k_live_[A-Za-z0-9]{16,256}`) },
  { sub: "stripe_webhook_secret", re: rx(`${B}whsec_[A-Za-z0-9]{24,256}`) },
  { sub: "aws_secret_key", group: true, re: rx("(?:AKIA|ASIA)[0-9A-Z]{16}[^A-Za-z0-9/+]{1,40}([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])") },
  {
    sub: "aws_secret_key",
    group: true,
    re: rx("secret[_-]?access[_-]?key[\"']?[ \\t]{0,3}(?::|=>?)[ \\t]{0,3}[\"']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])", "gi"),
  },
  { sub: "aws_access_key", re: rx(`${B}(?:AKIA|ASIA)[0-9A-Z]{16}`) },
  { sub: "github_token", re: rx(`${B}(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})`) },
  { sub: "gitlab_token", re: rx(`${B}glpat-[A-Za-z0-9_-]{20,64}`) },
  { sub: "slack_token", re: rx(`${B}xox[abprs]-[A-Za-z0-9-]{10,255}`) },
  { sub: "slack_webhook", re: rx("https://hooks\\.slack\\.com/(?:services|workflows|triggers)/[A-Za-z0-9_/-]{20,200}") },
  { sub: "scute_key", re: rx(`${B}(?:sct|scak)_[A-Za-z0-9_-]{16,256}`) },
  { sub: "google_api_key", re: rx(`${B}AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])`) },
  { sub: "google_oauth_secret", re: rx(`${B}GOCSPX-[A-Za-z0-9_-]{24,64}`) },
  { sub: "azure_access_key", group: true, re: rx("(?:AccountKey|SharedAccessKey)=([A-Za-z0-9+/]{43,128}={0,2})") },
  {
    sub: "azure_sas",
    group: true,
    re: rx("(?<![A-Za-z0-9])sv=[0-9]{4}-[0-9]{2}-[0-9]{2}[A-Za-z0-9%&=:.+/_-]{0,400}?&sig=([A-Za-z0-9%+/_-]{43,100}={0,2})"),
  },
  {
    sub: "azure_sas",
    group: true,
    re: rx("[?&;]sig=([A-Za-z0-9%+/_-]{43,100}={0,2})(?=&[A-Za-z0-9%&=:.+/_-]{0,400}?sv=[0-9]{4}-[0-9]{2}-[0-9]{2})"),
  },
  { sub: "npm_token", re: rx(`${B}npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])`), fit: mixed },
  { sub: "pypi_token", re: rx(`${B}pypi-Ag[A-Za-z0-9_-]{60,512}`) },
  { sub: "sendgrid_key", re: rx(`${B}SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])`) },
  { sub: "twilio_key", re: rx(`${B}SK[0-9a-f]{32}(?![A-Za-z0-9])`) },
  {
    sub: "url_credentials",
    group: true,
    re: rx("(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{1,20}://[^ \\t\\r\\n:@/?#]{0,128}:([^ \\t\\r\\n@/?#]{1,256})(?=@[A-Za-z0-9\\[])"),
    fit: notPlaceholder,
  },
  {
    sub: "authorization",
    group: true,
    re: rx(`${B}(?:bearer|basic)[ \\t]{1,3}([A-Za-z0-9._~+/-]{16,4096}={0,2})(?![A-Za-z0-9._~+/=-])`, "gi"),
    fit: looksSecret,
  },
  {
    sub: "assignment",
    group: true,
    re: rx(
      "(?:passwd|password|passphrase|secret|api[_-]?key|(?:access|refresh|auth|bearer|session|id|api)[_-]?token|(?<![A-Za-z0-9_-])token|access[_-]?key|private[_-]?key|secret[_-]?key)" +
        "[\"']?[ \\t]{0,3}(?::|=>?)[ \\t]{0,3}[\"']?([A-Za-z0-9_+/=!@#%^*~-]{8,256})(?![^ \\t\\r\\n\"',;&)}\\]])",
      "gi"
    ),
    fit: looksSecret,
  },
];

const DATE =
  "(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[/.-][0-9]{1,2}[/.-](?:[0-9]{4}|[0-9]{2})|[0-9]{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]{0,6} [0-9]{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]{0,6} [0-9]{1,2},? [0-9]{4})";

const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";

const PII_RULES: Record<PiiKind, Rule[]> = {
  ssn: [{ re: /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g }],
  card: [{ re: /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d])/g, fit: card }],
  email: [{ re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}(?![A-Za-z0-9-])/g }],
  phone: [{ re: /(?<![\d+])(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g }],
  iban: [{ re: rx("(?<![A-Za-z0-9])[A-Z]{2}[0-9]{2}(?: ?[A-Z0-9]){11,30}(?![A-Za-z0-9])"), fit: iban }],
  ip: [
    { re: rx(`(?<![A-Za-z0-9.])${OCTET}(?:\\.${OCTET}){3}(?![0-9])(?!\\.[0-9])`) },
    { re: rx("(?<![A-Za-z0-9:.])[0-9A-Fa-f:]{2,39}(?![A-Za-z0-9:.])"), fit: ipv6 },
  ],
  // Only a date that follows a birth label: a bare date is not a date of birth.
  dob: [
    {
      group: true,
      re: rx(`(?<![A-Za-z])(?:date[ _-]?of[ _-]?birth|birth[ _-]?date|birthday|dob|born(?: on)?)["']?[ \\t]{0,3}[:=]?[ \\t]{0,3}["']?(${DATE})(?![0-9])`, "gi"),
    },
  ],
};

const PEM_HEADER = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/g;
const PEM_FOOTER = /-----END [A-Z ]{0,40}PRIVATE KEY-----/g;
/** The longest key body redacted as one block; past this only the header line is. */
const PEM_MAX = 16384;

/**
 * Private key blocks, header through footer. Footers are searched once,
 * left to right, so a text full of headers stays linear. A header with no
 * footer in reach is reported alone (and as `openFrom`, for streams).
 */
function pemBlocks(text: string): { spans: Span[]; openFrom: number } {
  const spans: Span[] = [];
  let openFrom = -1;
  if (!text.includes("-----BEGIN ")) return { spans, openFrom };
  const footers = text.matchAll(new RegExp(PEM_FOOTER.source, "g"));
  let footer = footers.next();
  let last = 0;
  for (const header of text.matchAll(new RegExp(PEM_HEADER.source, "g"))) {
    const start = header.index!;
    const bodyStart = start + header[0].length;
    if (start < last) continue;
    while (!footer.done && footer.value.index! < bodyStart) footer = footers.next();
    const before = text.slice(Math.max(0, start - 32), start).replace(/[ \t\\]/g, "");
    const sub = before.endsWith('"private_key":"') ? "gcp_service_account_key" : "private_key";
    if (!footer.done && footer.value.index! - bodyStart <= PEM_MAX) {
      last = footer.value.index! + footer.value[0].length;
      spans.push({ kind: "secret", sub, start, end: last });
    } else {
      if (footer.done && openFrom < 0) openFrom = start;
      last = bodyStart;
      spans.push({ kind: "secret", sub, start, end: bodyStart });
    }
  }
  return { spans, openFrom };
}

type Ranked = Span & { rank: number };

function matches(text: string, rule: Rule, kind: string, rank: number, out: Ranked[]) {
  for (const m of text.matchAll(rule.re)) {
    let value = rule.group ? m[1] : m[0];
    // A group always ends its match, so its start follows from the end.
    const start = m.index! + m[0].length - value.length;
    if (rule.fit) {
      const fitted = rule.fit(value);
      if (fitted === false) continue;
      if (typeof fitted === "string") value = fitted;
    }
    if (!value) continue;
    out.push(rule.sub ? { kind, sub: rule.sub, start, end: start + value.length, rank } : { kind, start, end: start + value.length, rank });
  }
}

/** Left to right; where two start together the lower rank wins, and anything overlapping a kept span is dropped. */
function sweep(found: Ranked[]): Ranked[] {
  found.sort((a, b) => a.start - b.start || a.rank - b.rank);
  const kept: Ranked[] = [];
  let end = 0;
  for (const span of found) {
    if (span.start < end) continue;
    kept.push(span);
    end = span.end;
  }
  return kept;
}

/**
 * Everything the configured detectors find in a text, left to right and
 * without overlaps. Credentials win over personal data; among credentials
 * the more specific rule wins, among PII kinds the one asked for first.
 */
export function detect(text: string, config: DetectConfig): { spans: Span[]; openFrom: number } {
  let openFrom = -1;
  if (!text) return { spans: [], openFrom };
  let secrets: Ranked[] = [];
  if (config.secrets) {
    const pem = pemBlocks(text);
    openFrom = pem.openFrom;
    secrets = pem.spans.map((s) => ({ ...s, rank: 0 }));
    SECRET_RULES.forEach((rule, i) => matches(text, rule, "secret", i + 1, secrets));
    secrets = sweep(secrets);
  }
  const pii: Ranked[] = [];
  config.pii.forEach((kind, i) => {
    for (const rule of PII_RULES[kind]) matches(text, rule, kind, i, pii);
  });

  const spans: Ranked[] = [...secrets];
  let s = 0;
  for (const span of sweep(pii)) {
    while (s < secrets.length && secrets[s].end <= span.start) s++;
    if (s < secrets.length && secrets[s].start < span.end) continue;
    spans.push(span);
  }
  spans.sort((a, b) => a.start - b.start);
  return { spans: spans.map(({ rank: _rank, ...span }) => span), openFrom };
}

/** "[secret removed]", or "[secret:aws_access_key removed]" when detailed. */
export const placeholder = (kind: string, sub: string | undefined, detailed: boolean) =>
  `[${detailed && sub ? `${kind}:${sub}` : kind} removed]`;

/** The text with each span replaced by its placeholder. Spans are sorted and don't overlap. */
export function redact(text: string, spans: Span[], detailed = false): string {
  if (!spans.length) return text;
  let out = "";
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start) + placeholder(span.kind, span.sub, detailed);
    at = span.end;
  }
  return out + text.slice(at);
}

/** The key a finding is counted under: "ssn", "secret:aws_access_key". */
export const kindKey = (finding: { kind: string; sub?: string }) => (finding.sub ? `${finding.kind}:${finding.sub}` : finding.kind);
