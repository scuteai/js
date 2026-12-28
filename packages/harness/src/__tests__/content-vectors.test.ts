import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness, guards, reportKinds, type ContentOptions, type ContentWhere } from "../index";
import { base, fakeScute } from "./fake-scute";

const fixture = JSON.parse(readFileSync(join(__dirname, "fixtures", "content-vectors.json"), "utf8")) as { vectors: unknown[] };

// The vectors every SDK runs (scute-python and scute-ruby carry a copy of the
// JSON file). A vector that changes here has to change there.

type Vector = {
  name: string;
  where: ContentWhere;
  options: ContentOptions;
  input: unknown;
  expect: { kinds: Record<string, number>; output?: unknown; decision?: string; reason?: string };
};

/** The fixture keeps made-up credentials apart with {-} so secret scanners leave the file alone. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value).split("{-}").join(""));

const vectors = (fixture.vectors as unknown as Vector[]).map((v) => ({ ...v, input: plain(v.input), expect: plain(v.expect) as Vector["expect"] }));

describe("report kinds", () => {
  const cases = (fixture as unknown as { reportKinds: { name: string; input: Record<string, number>; expect: Record<string, number> }[] }).reportKinds;

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const out = reportKinds(c.input);
    expect(Object.entries(out)).toEqual(Object.entries(c.expect)); // same names, counts and order
    expect(Object.keys(out).length).toBeLessThanOrEqual(20);
    for (const name of Object.keys(out)) expect(name).toMatch(/^[a-z0-9][a-z0-9_.-]{0,39}(?::[a-z0-9][a-z0-9_.-]{0,39})?$/);
  });
});

describe("content vectors", () => {
  it("has vectors", () => {
    expect(vectors.length).toBeGreaterThan(60);
  });

  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const guard = guards.content({ ...v.options, report: false });
    const output = "output" in v.expect ? v.expect.output : v.input;

    const scanned = await guard.scan(v.input, v.where);
    expect(scanned.kinds).toEqual(v.expect.kinds);
    expect(scanned.value).toEqual(output);

    const run = createHarness({ ...base, fetch: fakeScute().fetch, guards: [guard] }).run({ actsFor: "user1" });
    if (v.where === "result") {
      // A result with nothing in it passes through as the same value.
      const after = await run.after("read_record", {}, v.input);
      expect(after.result).toEqual(output);
    } else if (v.where === "output") {
      const out = await run.scan(v.input as string);
      expect(out.text).toEqual(output);
      expect(out.kinds).toEqual(v.expect.kinds);
    } else {
      const verdict = await run.check("send_note", v.input as Record<string, unknown>);
      expect(verdict.kind).toBe(v.expect.decision);
      if (v.expect.reason) expect(verdict.decision.reason).toBe(v.expect.reason);
      if (verdict.kind === "transform") expect(verdict.args).toEqual(output);
      if (verdict.kind === "proceed") expect(verdict.args).toEqual(v.input);
    }
  });
});
