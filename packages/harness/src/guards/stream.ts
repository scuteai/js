import { detect, kindKey, redact, type DetectConfig, type Span } from "./detect";

const PEM_FOOTER = /-----END [A-Z ]{0,40}PRIVATE KEY-----/;

export type OutputScannerOptions = {
  /**
   * Characters held back before text is released, so a credential split
   * across chunks is seen whole; the same number of released characters is
   * kept as context for labelled detectors ("password=" in one chunk, the
   * value in the next). Default 512.
   */
  lookbehind?: number;
  /** The most text held while a finding is still growing (a long key block). Default 32768. */
  maxBuffer?: number;
};

/**
 * Redacts text that arrives in pieces. `push` returns what is safe to
 * release so far, `end` the rest. A finding is never split: text is held
 * from where a finding starts until it's complete. Memory is bounded: when a
 * finding grows past `maxBuffer`, its placeholder is released and the rest
 * of that token (or key block) is dropped as it arrives.
 */
export class OutputScanner {
  /** Counts per kind ("secret:jwt": 1) of what was redacted so far. */
  readonly kinds: Record<string, number> = {};
  private buffer = "";
  /** Leading characters of `buffer` already released, kept as context. */
  private done = 0;
  private swallow?: "token" | "pem";
  private tail = "";
  private readonly hold: number;
  private readonly max: number;

  constructor(private readonly config: DetectConfig & { detailed?: boolean }, options: OutputScannerOptions = {}) {
    this.hold = Math.max(64, options.lookbehind ?? 512);
    this.max = Math.max(this.hold * 2, options.maxBuffer ?? 32768);
  }

  /** Whether anything was redacted so far. */
  get found(): boolean {
    return Object.keys(this.kinds).length > 0;
  }

  push(delta: string): string {
    let text = delta;
    if (this.swallow === "token") {
      const at = text.search(/\s/);
      if (at < 0) return "";
      text = text.slice(at);
      this.swallow = undefined;
    } else if (this.swallow === "pem") {
      const joined = this.tail + text;
      const footer = PEM_FOOTER.exec(joined);
      if (!footer) {
        this.tail = joined.slice(-64);
        return "";
      }
      text = joined.slice(footer.index + footer[0].length);
      this.tail = "";
      this.swallow = undefined;
    }
    this.buffer += text;
    return this.drain(false);
  }

  end(): string {
    return this.drain(true);
  }

  private drain(final: boolean): string {
    const { buffer, done } = this;
    const { spans, openFrom } = detect(buffer, this.config);
    let found = spans.filter((s) => s.end > done);
    let cut = final ? buffer.length : Math.max(done, buffer.length - this.hold);
    let reset = false;

    if (!final) {
      // Hold from the first finding that isn't complete yet, and from a key block still open.
      const growing = found.find((s) => s.start < cut && s.end > cut);
      if (growing) cut = Math.max(growing.start, done);
      if (openFrom >= 0 && openFrom < cut) cut = Math.max(openFrom, done);

      if (buffer.length - cut > this.max) {
        // Too long to keep holding: release the placeholder, drop what follows as it comes.
        cut = buffer.length;
        reset = true;
        const last = found[found.length - 1];
        if (openFrom >= 0) {
          found = [...found.filter((s) => s.end <= openFrom), { kind: "secret", sub: "private_key", start: openFrom, end: buffer.length }];
          this.swallow = "pem";
          this.tail = buffer.slice(-64);
        } else if (last && last.end === buffer.length) {
          this.swallow = "token";
        }
      }
    }

    const released: Span[] = [];
    for (const span of found) {
      if (span.end > cut) continue;
      const key = kindKey(span);
      this.kinds[key] = (this.kinds[key] ?? 0) + 1;
      // A finding that began in text already released is redacted from here on.
      released.push({ ...span, start: Math.max(span.start, done) - done, end: span.end - done });
    }
    const out = redact(buffer.slice(done, cut), released, this.config.detailed);

    if (reset || final) {
      this.buffer = "";
      this.done = 0;
    } else {
      const keep = Math.max(0, cut - this.hold);
      this.buffer = buffer.slice(keep);
      this.done = cut - keep;
    }
    return out;
  }
}
