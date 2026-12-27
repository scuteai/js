import { ScuteHarnessError, type AgentPlan, type Approval, type FindingReport, type Verification, type Whoami } from "./client";
import { resourceRef } from "./convention";
import { Call, describeCall, runs } from "./decisions";
import {
  aiSdkOutputMiddleware,
  aiSdkPrepareStep,
  aiSdkToolApproval,
  aiSdkTools,
  MODEL_OUTPUT,
  type AiSdkApprovalStatus,
  type OutputMiddlewareOptions,
} from "./adapters/ai-sdk";
import { content, type ContentGuard, type ContentOptions, type Finding } from "./guards/content";
import { OutputScanner, type OutputScannerOptions } from "./guards/stream";
import { reportKinds, reportTool } from "./report";
import { humanTools, type JsonSchemaFn } from "./adapters/human-tools";
import type { Harness } from "./harness";
import type { Args, Decision, EngineDecision, Tier, ToolCall, Verdict } from "./types";

export type RunOptions = {
  /**
   * Where this run's state lives (task token, verifications, approvals,
   * counters). Reuse one id per conversation or call so a later request
   * picks up where the last one stopped.
   */
  id?: string;
  /** The app user the agent works for. Omit for an agent working on its own. */
  actsFor?: string;
  /** Narrow the task: permission slugs, objects ("invoice:42" or "invoice"), lifetime, your reference. */
  task?: { actions?: string[]; resources?: string[]; ttl?: number; ref?: string };
  /** Who asked, when it isn't the person the agent acts for (a helpdesk caller). */
  requester?: { email?: string; phone?: string; app_user_id?: string; name?: string };
  /** The run that started this one (orchestrator to sub-agent). The child can't outlive it. */
  parent?: Run;
  /** A task token minted elsewhere (your backend), for an agent that runs without the secret key. */
  token?: string;
  /** Session details for voice and chat channels. */
  session?: { channel?: string; externalRef?: string; caller?: Record<string, unknown> };
  /** Sent with every check, for policy conditions on `context.*`. */
  context?: Record<string, unknown>;
};

type RunState = {
  token?: string;
  taskId?: string;
  expiresAt?: string;
  actsFor?: string | null;
  minted?: boolean;
  closed?: boolean;
  sessionId?: string;
  verifiedAt?: number;
  pending?: { token: string; permission?: string };
  /** permission -> completed challenge token */
  challenges: Record<string, string>;
  /** "permission|object" -> the access request filed for one exact call */
  approvals: Record<string, { id: string; call: string }>;
  /** The plan this run filed (RB-45): its approved steps run once each. */
  planId?: string;
  /** Calls the person confirmed in your UI (tool + arguments), each good once. */
  confirmed?: string[];
  calls: number;
  usd: number;
};

type CheckOptions = {
  id?: string;
  messages?: unknown[];
  approvedByUser?: boolean;
  /** @internal false: a call that may run isn't charged to the budgets yet (it waits on the person's approval). */
  reserve?: boolean;
};

const HOUR = 3600_000;

export const randomId = () =>
  (globalThis as any).crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
    ? Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])])
    : value;

const fingerprint = (tool: string, args: Args) => JSON.stringify([tool, canonical(args ?? {})]);

const approvalKey = (call: ToolCall) => `${call.permission}|${resourceRef(call.resource)}`;

/** Short, stable, not reversible: keys run state for a token run without storing the token in the key. */
const tag = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
};

const KEPT_MAX = 256;

/** Content detections go to Scute in batches of this many, this long after the first one queued. */
const FINDINGS_BATCH = 50;
const FINDINGS_DELAY_MS = 1000;
const FINDINGS_KEPT = 500;

/** A detection waiting to be sent. `retried`: it came back throttled once already. */
type QueuedFinding = { report: Omit<FindingReport, "task">; retried?: boolean };

/** One job an agent does: a Scute task, its session, and what the guards remember about it. */
export class Run {
  readonly id: string;
  private state?: RunState;
  private loading?: Promise<RunState>;
  private minting?: Promise<string>;
  private opening?: Promise<string>;
  private me?: Promise<Whoami>;
  private kept = new Map<string, { verdict: Verdict; call: string }>();
  private queue: Promise<unknown> = Promise.resolve();
  private grounded = new Set<string>();
  private identified = new Set<string>();
  private findings: QueuedFinding[] = [];
  private findingsSentAt = 0;
  private findingsHeldUntil = 0;
  private findingsTimer?: ReturnType<typeof setTimeout>;
  private findingsOff = false;
  private sending: Promise<void> = Promise.resolve();
  private knownTask?: string;
  private ownContent?: ContentGuard;
  /** Tool names seen through tools(); prepareStep narrows these. */
  toolNames: string[] = [];
  /** @internal humanTools() names, always offered to the model. */
  humanToolNames: string[] = [];
  /** @internal the last verification a guard asked for, for the verify_person tool. */
  lastVerify?: Decision["verify"];

  constructor(readonly harness: Harness, readonly options: RunOptions = {}) {
    this.id = options.id ?? randomId();
  }

  // Keyed by who the run is for too: one id reused for someone else never
  // sees the first person's task, verification or approvals.
  private get key() {
    const who = this.options.actsFor ?? (this.options.token ? `token-${tag(this.options.token)}` : "self");
    return `scute:run:${this.harness.agent}:${who}:${this.id}`;
  }

  /** One evaluation at a time per run, so budgets and single-use proofs aren't raced by parallel tool calls. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * A call with the task token. When Scute says the token is dead before its
   * expiry (revoked, completed, the agent suspended), the run is closed for
   * good and never quietly replaced.
   */
  private async agent<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const token = await this.token();
    try {
      return await fn(token);
    } catch (e) {
      if (e instanceof ScuteHarnessError && e.status === 401 && e.code === "invalid_task_token") {
        const s = await this.load();
        if (this.options.token || (s.expiresAt && Date.parse(s.expiresAt) > Date.now())) {
          s.closed = true;
          await this.save();
        }
      }
      throw e;
    }
  }

  private async load(): Promise<RunState> {
    if (this.state) return this.state;
    this.loading ??= (async () => {
      const raw = await this.harness.store.get(this.key);
      this.state = raw ? (JSON.parse(raw) as RunState) : { challenges: {}, approvals: {}, calls: 0, usd: 0 };
      return this.state;
    })();
    return this.loading;
  }

  private async save() {
    const s = await this.load();
    const until = s.expiresAt ? Math.ceil((Date.parse(s.expiresAt) - Date.now()) / 1000) : 0;
    // Keep state a day past the task, so a conversation resumed later still has its counters.
    await this.harness.store.set(this.key, JSON.stringify(s), Math.max(until, 0) + 86400);
  }

  /** A copy of what this run remembers (task, verification, counters). */
  async snapshot(): Promise<Readonly<RunState>> {
    return JSON.parse(JSON.stringify(await this.load()));
  }

  // ── Task ──

  /** The task token, starting the task on first use. */
  async token(): Promise<string> {
    const s = await this.load();
    if (s.closed) throw new ScuteHarnessError("This run's task is closed; start a new run", 409, "task_closed");
    if (this.options.token) return this.options.token;
    if (s.token && !(s.expiresAt && Date.parse(s.expiresAt) <= Date.now() + 5000)) return s.token;
    this.minting ??= this.mint().finally(() => {
      this.minting = undefined;
    });
    return this.minting;
  }

  private async mint(): Promise<string> {
    const { harness, options } = this;
    if (!harness.client.canManage) {
      throw new ScuteHarnessError(
        "A run needs SCUTE_SECRET to start a task, or a task token (run({ token })) minted by your backend",
        401,
        "no_credentials"
      );
    }
    const parent = options.parent ? await options.parent.taskId() : undefined;
    const minted = await harness.client.mintTask(harness.agent, {
      acts_for: options.actsFor,
      actions: options.task?.actions,
      resources: options.task?.resources,
      ttl_seconds: options.task?.ttl,
      ref: options.task?.ref,
      requester: options.requester,
      parent_task_id: parent,
    });
    const s = await this.load();
    Object.assign(s, {
      token: minted.token,
      taskId: minted.id,
      expiresAt: minted.expires_at,
      actsFor: minted.acts_for ?? null,
      minted: true,
      sessionId: undefined,
    });
    this.me = undefined;
    await this.save();
    // Detections that waited for a task token can go out now.
    this.scheduleFindings();
    return minted.token;
  }

  async taskId(): Promise<string> {
    if (this.options.token) return (await this.whoami()).task;
    await this.token();
    return (await this.load()).taskId!;
  }

  /** Who the agent works for, what the task allows and its ceiling. Cached per run. */
  whoami(): Promise<Whoami> {
    this.me ??= this.agent((t) => this.harness.client.whoami(t));
    this.me.then(
      (me) => {
        this.knownTask = me.task;
      },
      () => {
        this.me = undefined;
      }
    );
    return this.me;
  }

  /**
   * A secret the app keeps in Scute (RB-42), read at call time inside a
   * tool. Only listed agents can read it, only while the task is live (and
   * allowed the property's permission, when it names one). Use it, don't
   * return it: never put it in the model's context.
   *
   *     execute: async (args) => stripe(await run.property("stripe")).refunds.create(args)
   */
  async property(name: string): Promise<string> {
    return (await this.agent((t) => this.harness.client.property(t, name))).value;
  }

  /**
   * Sign with one of the app's key pairs (RB-42): claims come back as a
   * compact JWS, bytes (base64url) as a signature. The private key never
   * leaves Scute; the public keys are at /v1/auth/:app_id/properties/:name/jwks.json.
   */
  sign(name: string, input: { claims: Record<string, unknown> } | { data: string }) {
    return this.agent((t) => this.harness.client.signWithProperty(t, name, input));
  }

  /**
   * The job is done: close the task (and its session). For a run on a task
   * token from your backend, closing the task needs SCUTE_SECRET here too;
   * without it the run still stops, and this throws `no_credentials` so you
   * know your backend has to close the task.
   */
  complete() {
    return this.close("complete");
  }

  /**
   * Stop this run now: the task token stops working everywhere. On a task
   * token from your backend without SCUTE_SECRET, the run stops but the
   * token stays live until your backend revokes it: this throws
   * `no_credentials` so that isn't missed.
   */
  revoke() {
    return this.close("revoke");
  }

  private async close(verb: "complete" | "revoke") {
    // Detections still queued go out while the task token works.
    await this.flushFindings();
    const s = await this.load();
    const token = this.options.token ?? s.token;
    let taskId = s.taskId;
    let lookup: unknown;
    if (this.options.token && !taskId && this.harness.client.canManage) {
      // A backend token: its task id comes from Scute. Asked with the token
      // directly: a run already stopped here may still hold a live token.
      try {
        taskId = (await this.harness.client.whoami(this.options.token)).task;
      } catch (e) {
        lookup = e;
      }
    }
    if (s.sessionId && token) await this.harness.client.endSession(token, s.sessionId).catch(() => undefined);
    // Closed here first: this run makes no more calls, whatever Scute answers next.
    const alreadyDead = lookup instanceof ScuteHarnessError && lookup.status === 401 && lookup.code === "invalid_task_token";
    s.closed = true;
    await this.save();
    if (taskId) {
      await this.harness.client.closeTask(this.harness.agent, taskId, verb);
      return;
    }
    if (!this.options.token || alreadyDead) return;
    if (lookup) throw lookup;
    throw new ScuteHarnessError(
      `This run is stopped, but the task can't be ${verb === "revoke" ? "revoked" : "completed"} without SCUTE_SECRET: have your backend ${verb} it`,
      401,
      "no_credentials"
    );
  }

  // ── Session and verification ──

  /** The run's session (created on first use). Verification and "trust for this task" live on it. */
  async session(): Promise<string> {
    const s = await this.load();
    if (s.sessionId) return s.sessionId;
    this.opening ??= (async () => {
      const created = await this.agent((token) =>
        this.harness.client.createSession(token, {
          channel: this.options.session?.channel ?? "chat",
          external_ref: this.options.session?.externalRef ?? this.id,
          caller: this.options.session?.caller,
        })
      );
      s.sessionId = created.id;
      await this.save();
      return created.id;
    })().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  /**
   * Send the person a verification for this run: a code by email or text,
   * their authenticator app, or a push. Pass the verdict that asked for it,
   * or a method and permission. Works with the task token alone; the answer
   * has a `say` line for the person.
   */
  async startVerification(options: { verdict?: Pick<Verdict, "decision">; method?: string; permission?: string } = {}): Promise<Verification> {
    const asked = options.verdict?.decision.verify ?? this.lastVerify;
    const permission = options.permission ?? asked?.permission;
    const methods = [options.method, asked?.method, ...(asked?.methods ?? [])].filter((m): m is string => !!m && m !== "any");
    if (!methods.length) {
      throw new ScuteHarnessError("Pick a verification method (email_otp, sms_otp, totp, entra_push...)", 422, "method_required");
    }
    const sessionId = await this.session();
    const verification = await this.agent((token) =>
      this.harness.client.startVerification(token, { method: methods[0], permission, session_id: sessionId })
    );
    const s = await this.load();
    s.pending = { token: verification.token, permission };
    await this.save();
    return verification;
  }

  /** The person read out the code they got. A wrong code comes back with status "pending" and a `say` line. */
  async submitCode(code: string, challengeToken?: string): Promise<Verification> {
    const token = challengeToken ?? (await this.load()).pending?.token;
    if (!token) throw new ScuteHarnessError("No verification in progress", 422, "no_challenge");
    let verification: Verification;
    try {
      verification = await this.agent((t) => this.harness.client.submitCode(t, token, code));
    } catch (e) {
      if (e instanceof ScuteHarnessError && e.status === 422 && (e.body as Verification | undefined)?.status) return e.body as Verification;
      throw e;
    }
    if (verification.status === "completed") await this.recordVerified(token);
    return verification;
  }

  /** Where a verification stands (poll this for pushes). Recorded once it's complete. */
  async verificationStatus(challengeToken?: string): Promise<Verification> {
    const token = challengeToken ?? (await this.load()).pending?.token;
    if (!token) throw new ScuteHarnessError("No verification in progress", 422, "no_challenge");
    const verification = await this.agent((t) => this.harness.client.verification(t, token));
    if (verification.status === "completed") await this.recordVerified(token);
    return verification;
  }

  /**
   * Record a finished verification. For one this run started, Scute reports
   * it; for a challenge your backend started, Scute checks it's the person's,
   * completed and fresh. Throws when it isn't done yet.
   */
  async completeVerification(challengeToken?: string) {
    const s = await this.load();
    const token = challengeToken ?? s.pending?.token;
    if (!token) throw new ScuteHarnessError("No verification to complete", 422, "no_challenge");
    if (s.pending?.token === token) {
      const verification = await this.verificationStatus(token);
      if (verification.status !== "completed") {
        throw new ScuteHarnessError(`Not verified yet (${verification.status})`, 409, "not_verified");
      }
      return;
    }
    const sessionId = await this.session();
    await this.agent((t) => this.harness.client.verifySession(t, sessionId, token));
    await this.recordVerified(token);
  }

  private async recordVerified(token: string) {
    const s = await this.load();
    s.verifiedAt = Date.now();
    if (s.pending?.token === token) {
      if (s.pending.permission) s.challenges[s.pending.permission] = token;
      s.pending = undefined;
    }
    await this.save();
  }

  /** The person confirmed this exact call in your UI; guards.approval() lets it through once. */
  async confirm(tool: string, args: Args) {
    const s = await this.load();
    (s.confirmed ??= []).push(fingerprint(tool, args));
    await this.save();
  }

  /** @internal */
  async consumeConfirmation(call: ToolCall): Promise<boolean> {
    const s = await this.load();
    const at = (s.confirmed ?? []).indexOf(fingerprint(call.tool, call.args));
    if (at < 0) return false;
    s.confirmed!.splice(at, 1);
    await this.save();
    return true;
  }

  /** When the person last verified in this run (ms), if they have. */
  async verifiedAt(): Promise<number | undefined> {
    return (await this.load()).verifiedAt;
  }

  // ── Engine ──

  /**
   * Ask Scute about a call (agent roles, the human, the task). Used by
   * guards.permissions(). Tool arguments go as `context.args`, never as the
   * object's attributes. `proofs`: send this run's completed verification and
   * the approval filed for this exact call; they're single-use, so only on
   * the pass where nothing else stops the call.
   */
  async engineCheck(call: ToolCall, context?: Record<string, unknown>, options: { proofs?: boolean } = {}): Promise<EngineDecision> {
    const s = await this.load();
    const permission = call.permission!;
    const filed = s.approvals[approvalKey(call)];
    const approval = options.proofs && filed?.call === fingerprint(call.tool, call.args) ? filed.id : undefined;
    const plan = options.proofs && !approval ? s.planId : undefined;
    const decision = await this.agent((token) =>
      this.harness.client.check(token, {
        action: call.spec.action!,
        resource: call.resource,
        context: { ...this.options.context, ...context, args: call.args },
        challenge: options.proofs ? s.challenges[permission] : undefined,
        approval,
        plan,
        details: approval || plan ? call.args : undefined,
        session_id: s.sessionId,
      })
    );
    // budget_exceeded: Scute paused the agent and ended its tasks (RB-45).
    if (decision.reason === "task_closed" || decision.reason === "budget_exceeded") {
      s.closed = true;
      await this.save();
    } else if (approval && decision.decision === "allow") {
      delete s.approvals[approvalKey(call)]; // spent
      await this.save();
    }
    return decision;
  }

  /**
   * File (or find) the access request a reviewer approves for this exact
   * call: the arguments go with it, reviewers see them, and the approval
   * only counts for the same arguments. Safe to repeat.
   */
  async requestApproval(call: ToolCall): Promise<Approval | undefined> {
    if (!call.permission || !call.spec.action) return undefined;
    const approval = await this.agent((token) =>
      this.harness.client.requestApproval(token, {
        action: call.spec.action!,
        resource: call.resource,
        reason: describeCall(call),
        context: this.options.context,
        details: call.args,
      })
    );
    if (!approval.id) return undefined;
    const s = await this.load();
    s.approvals[approvalKey(call)] = { id: approval.id, call: fingerprint(call.tool, call.args) };
    await this.save();
    return approval;
  }

  /**
   * File a plan: every call the agent means to make, for one review. Once a
   * reviewer approves it, each call that needed approval runs once, with
   * exactly these arguments, through the usual checks (RB-45).
   */
  async requestPlan(calls: { tool: string; args: Args }[], reason?: string): Promise<AgentPlan> {
    const steps = calls
      .map(({ tool, args }) => new Call(this, randomId(), tool, args, this.harness.spec(tool), [], false))
      .filter((call) => call.permission && call.spec.action)
      .map((call) => ({ action: call.spec.action!, resource: call.resource, context: { ...this.options.context, args: call.args }, details: call.args }));
    const plan = await this.agent((token) => this.harness.client.requestPlan(token, { steps, reason }));
    if (plan.id) {
      const s = await this.load();
      s.planId = plan.id;
      await this.save();
    }
    return plan;
  }

  /**
   * Report the tools this agent has, so Scute notices when one changes
   * later (tool drift, a known prompt injection route). Pass what the model
   * sees: name, description and input schema. Only a hash of each leaves
   * this process. The first report is the baseline.
   */
  async reportTools(definitions: { name: string; description?: string; inputSchema?: unknown }[]) {
    const tools = await Promise.all(
      definitions.map(async (d) => ({ name: d.name, hash: await definitionHash(d) }))
    );
    return this.agent((token) => this.harness.client.reportTools(token, tools));
  }

  /**
   * @internal guards.decoy: the agent called a decoy tool. Scute pauses it,
   * so the run is over; it closes here even if the report fails.
   */
  async reportDecoy(tool: string) {
    try {
      return await this.agent((token) => this.harness.client.decoy(token, tool));
    } finally {
      const s = await this.load();
      s.closed = true;
      await this.save();
    }
  }

  /** Where this run's plan stands, and which steps ran. */
  async planStatus(): Promise<AgentPlan | undefined> {
    const s = await this.load();
    if (!s.planId) return undefined;
    return this.agent((token) => this.harness.client.plan(token, s.planId!));
  }

  /**
   * What Scute would answer for this call right now, without counting it
   * toward budgets or spending a verification or approval (a dry run).
   */
  async preview(tool: string, args: Args): Promise<EngineDecision> {
    const call = new Call(this, randomId(), tool, args, this.harness.spec(tool), [], false);
    if (!call.permission || !call.spec.action) return { decision: "allow", allowed: true, reason: "no_permission" } as EngineDecision;
    return this.agent((token) =>
      this.harness.client.check(token, {
        action: call.spec.action!,
        resource: call.resource,
        context: { ...this.options.context, args: call.args },
        details: call.args,
        session_id: undefined,
        dry_run: true,
      })
    );
  }

  /** Where an approval this run filed stands, with a `say` line. */
  async approvalStatus(id: string): Promise<Approval> {
    return this.agent((token) => this.harness.client.approval(token, id));
  }

  // ── Checking calls ──

  /** Run the guards on a call before it happens. */
  async check(tool: string, args: Args, options: CheckOptions = {}): Promise<Verdict> {
    const call = new Call(this, options.id ?? randomId(), tool, args, this.harness.spec(tool), options.messages ?? [], !!options.approvedByUser);
    return this.serial(async () => {
      const verdict = await this.harness.evaluate(call);
      // A call that may run takes its share of the budgets now, before
      // the next check in line looks at them.
      if (runs(verdict) && options.reserve !== false) await this.reserve(call);
      return verdict;
    });
  }

  private async reserve(call: ToolCall) {
    const s = await this.load();
    s.calls += 1;
    await this.save();
    await this.harness.recordExecution(await this.budgetKey(), call.tier);
  }

  /** Run the after-guards on a call's result. Returns what the model should see. */
  async after(tool: string, args: Args, result: unknown, options: CheckOptions = {}) {
    const call = new Call(this, options.id ?? randomId(), tool, args, this.harness.spec(tool), options.messages ?? [], !!options.approvedByUser);
    return this.harness.evaluateAfter(call, result);
  }

  /** Guard a plain function: when a call doesn't run, it returns the message for the model instead. */
  wrap<A extends Args, R>(tool: string, fn: (args: A) => R | Promise<R>) {
    return async (args: A): Promise<R | string> => {
      const verdict = await this.check(tool, args);
      if (!runs(verdict)) return verdict.message ?? "Not allowed.";
      const result = await fn(verdict.args as A);
      return (await this.after(tool, verdict.args, result)).result as R;
    };
  }

  /** @internal a proceed verdict from the approval step, reused when the same call executes. */
  keep(verdict: Verdict, input: Args) {
    if (!runs(verdict)) return;
    this.kept.set(verdict.callId, { verdict, call: fingerprint(verdict.tool, input) });
    if (this.kept.size > KEPT_MAX) this.kept.delete(this.kept.keys().next().value!);
  }

  /** @internal only for the same call id, tool and arguments. */
  take(callId: string | undefined, tool: string, input: Args): Verdict | undefined {
    if (!callId) return undefined;
    const kept = this.kept.get(callId);
    this.kept.delete(callId);
    return kept && kept.call === fingerprint(tool, input) ? kept.verdict : undefined;
  }

  // ── Content: model output and detections ──

  /**
   * Check text the model wrote before it leaves your app: credentials and
   * the PII kinds of the harness's content guard come back replaced
   * ("[secret removed]"), with what was found. Pass options to scan with
   * other settings than the guard's. Without a content guard, credentials
   * only.
   *
   *     const { text } = await run.scan(result.text);
   */
  async scan(text: string, options?: ContentOptions): Promise<{ text: string; findings: Finding[]; kinds: Record<string, number> }> {
    const guard = this.contentGuard(options);
    const scanned = await guard.scan(text, "output");
    if (scanned.findings.length && guard.reports) this.reportFinding({ tool: MODEL_OUTPUT, where: "output", action: "redacted", kinds: scanned.kinds });
    return { text: scanned.value as string, findings: scanned.findings, kinds: scanned.kinds };
  }

  /**
   * The same check for text that arrives in pieces: `push(delta)` returns
   * what is safe to show so far, `end()` the rest. Text is held back a
   * little (`lookbehind`) so a credential split across chunks is caught.
   * Built-in detectors only; providers are not called on a stream.
   */
  scanStream(options: OutputScannerOptions & { content?: ContentOptions } = {}) {
    const guard = this.contentGuard(options.content);
    const scanner = new OutputScanner(guard.detectors, options);
    return {
      push: (delta: string) => scanner.push(delta),
      end: () => {
        const rest = scanner.end();
        if (scanner.found && guard.reports) this.reportFinding({ tool: MODEL_OUTPUT, where: "output", action: "redacted", kinds: { ...scanner.kinds } });
        return rest;
      },
      /** Counts per kind of what was redacted so far. */
      kinds: scanner.kinds,
    };
  }

  /** @internal the harness's content guard, one made from `options`, or the default one. */
  contentGuard(options?: ContentOptions): ContentGuard {
    if (options) return content(options);
    const own = this.harness.guards.find((g): g is ContentGuard => g.name === "content" && typeof (g as ContentGuard).scan === "function");
    return own ?? (this.ownContent ??= content());
  }

  /**
   * @internal a detection to tell Scute about: counts per kind, never the
   * text. Queued and sent a moment later in one request, off the tool
   * call's path. Reporting never starts a task: without a live task token
   * the detection waits in the queue (the oldest are dropped past
   * FINDINGS_KEPT) and goes out once the run has one.
   */
  reportFinding(entry: Pick<FindingReport, "tool" | "where" | "action" | "kinds">) {
    if (this.findingsOff || this.harness.findingsUnsupported) return;
    if (!this.harness.client.canManage && !this.options.token) return;
    const kinds = reportKinds(entry.kinds);
    if (!Object.keys(kinds).length) return;
    this.findings.push({ report: { tool: reportTool(entry.tool), where: entry.where, action: entry.action, kinds, at: new Date().toISOString() } });
    this.capFindings();
    // A full batch doesn't wait for the timer, unless this run sent a request less than a delay ago.
    if (this.findings.length >= FINDINGS_BATCH && Date.now() - this.findingsSentAt >= FINDINGS_DELAY_MS) {
      this.findingsSentAt = Date.now(); // now, not when the request leaves: the next detection must not start another
      void this.sendFindings(false);
    } else {
      this.scheduleFindings();
    }
  }

  private capFindings() {
    if (this.findings.length > FINDINGS_KEPT) this.findings.splice(0, this.findings.length - FINDINGS_KEPT);
  }

  private scheduleFindings() {
    if (this.findingsTimer || !this.findings.length) return;
    this.findingsTimer = setTimeout(() => void this.sendFindings(false), FINDINGS_DELAY_MS);
    // Never keeps a process alive on its own.
    (this.findingsTimer as { unref?: () => void }).unref?.();
  }

  /** The task token this run already holds, if it's live. Never starts a task. */
  private async heldToken(): Promise<string | undefined> {
    const s = await this.load();
    if (s.closed) return undefined;
    if (this.options.token) return this.options.token;
    return s.token && !(s.expiresAt && Date.parse(s.expiresAt) <= Date.now() + 5000) ? s.token : undefined;
  }

  /**
   * Send the content detections still queued for Scute now, batch after
   * batch. On their own they go out one request a second at most, starting
   * a second after the first one queued; call this before a serverless
   * function returns. Never throws: a report that fails is dropped, and a
   * throttled one (429) is kept and tried once more a second later. Without
   * a task token (the run hasn't started its task yet) nothing is sent and
   * the queue is kept.
   */
  flushFindings(): Promise<void> {
    return this.sendFindings(true);
  }

  /** all: every batch now (flushFindings). Otherwise one batch, and the timer again while entries remain. */
  private sendFindings(all: boolean): Promise<void> {
    if (this.findingsTimer) {
      clearTimeout(this.findingsTimer);
      this.findingsTimer = undefined;
    }
    this.sending = this.sending.then(async () => {
      while (this.findings.length && !this.findingsOff && !this.harness.findingsUnsupported) {
        if (Date.now() < this.findingsHeldUntil) break; // throttled a moment ago: the timer tries again
        let token: string | undefined;
        try {
          token = await this.heldToken();
        } catch {
          token = undefined;
        }
        if (!token) return;
        const batch = this.findings.splice(0, FINDINGS_BATCH);
        this.findingsSentAt = Date.now();
        try {
          const task = this.state?.taskId ?? this.knownTask ?? null;
          await this.harness.client.reportFindings(token, batch.map((f) => ({ ...f.report, task })));
        } catch (e) {
          const status = e instanceof ScuteHarnessError ? e.status : undefined;
          // 404: an API without this endpoint. 401, 403: this run's token can't report.
          // 429: kept and tried once more after the delay. Anything else costs that batch only.
          if (status === 404) this.harness.findingsUnsupported = true;
          else if (status === 401 || status === 403) this.findingsOff = true;
          else if (status === 429) {
            this.findingsHeldUntil = Date.now() + FINDINGS_DELAY_MS;
            const again = batch.filter((f) => !f.retried);
            for (const f of again) f.retried = true;
            this.findings.unshift(...again);
            this.capFindings();
            break;
          }
        }
        if (!all) break;
      }
      if (this.findingsOff || this.harness.findingsUnsupported) this.findings.length = 0;
      else this.scheduleFindings();
    });
    return this.sending;
  }


  // ── Grounding, usage, budgets ──

  /** Values you know are true for this run (the verified caller's email, an account id), for guards.grounding(). */
  ground(...values: unknown[]) {
    for (const v of values) if (v !== undefined && v !== null && v !== "") this.grounded.add(String(v).toLowerCase());
  }

  /** Who is asking, once you know (the verified caller's email or phone). For guards.requesterOnly(); also grounds them. */
  identify(...values: unknown[]) {
    for (const v of values) if (v !== undefined && v !== null && v !== "") this.identified.add(String(v).toLowerCase());
  }

  /** @internal the requester's details and what identify() added. */
  identities(): string[] {
    const requester = Object.values(this.options.requester ?? {}).filter(Boolean).map((v) => String(v).toLowerCase());
    return Array.from(new Set([...requester, ...this.identified]));
  }

  /** @internal */
  groundedValues(): string[] {
    return Array.from(new Set([...this.grounded, ...this.identities()]));
  }

  /** Model spend for budgets (harness.model() will report this itself). */
  async recordUsage(usage: { usd?: number }) {
    const s = await this.load();
    s.usd += usage.usd ?? 0;
    await this.save();
  }

  /** @internal hourly budgets count per agent and person, across runs. */
  async budgetKey() {
    let who = this.options.actsFor ?? (await this.load()).actsFor;
    if (!who && this.options.token) {
      const me = await this.whoami();
      who = me.acts_for ?? `task-${me.task}`;
    }
    return `scute:hour:${this.harness.agent}:${who ?? "none"}`;
  }

  /** Executions in the last hour for this agent and person, by tier. */
  async recentExecutions(): Promise<{ at: number; tier: Tier }[]> {
    return this.harness.executions(await this.budgetKey(), HOUR);
  }

  /** True when a run budget (calls or spend, from guards.budget()) is used up. */
  async budgetExhausted(): Promise<boolean> {
    for (const guard of this.harness.guards) {
      const exhausted = (guard as { exhausted?: (run: Run) => Promise<boolean> }).exhausted;
      if (exhausted && (await exhausted(this))) return true;
    }
    return false;
  }

  /** Tools the task could ever use (its ceiling). Tools without a permission always count. */
  async allowedTools(names: string[] = this.toolNames): Promise<string[]> {
    const { ceiling } = await this.whoami();
    const allowed = names.filter((n) => {
      if (this.humanToolNames.includes(n)) return true;
      const permission = this.harness.spec(n).permission;
      return !permission || ceiling.includes(permission);
    });
    return Array.from(new Set([...allowed, ...this.humanToolNames]));
  }

  // ── Vercel AI SDK (v7) ──

  /**
   * Tools the model calls to bring the person in (verify, pass on a code,
   * check a push or an approval, whoami). Pass `jsonSchema` from "ai".
   */
  humanTools(jsonSchema: JsonSchemaFn, options: { methods?: string[] } = {}) {
    return humanTools(this, jsonSchema, options);
  }

  /** Wrap AI SDK tools: guards run before each call, after-guards on the result. */
  tools<T extends Record<string, any>>(tools: T): T {
    return aiSdkTools(this, tools);
  }

  /** For `toolApproval`: verify and confirm become 'user-approval'; deny and guide become 'denied' with the reason. */
  get toolApproval(): (options: {
    toolCall: { toolName: string; toolCallId: string; input: unknown };
    tools?: Record<string, unknown>;
    messages?: unknown[];
  }) => Promise<AiSdkApprovalStatus> {
    return aiSdkToolApproval(this);
  }

  /** For `prepareStep`: hides tools outside the task's ceiling from the model. */
  get prepareStep() {
    return aiSdkPrepareStep(this);
  }

  /**
   * A language model middleware for `wrapLanguageModel` that checks the
   * text the model writes, streamed or not: findings are redacted, or with
   * `onFinding: "block"` the text is withheld.
   *
   *     const model = wrapLanguageModel({ model: openai("gpt-5"), middleware: run.outputMiddleware() });
   */
  outputMiddleware(options: OutputMiddlewareOptions = {}) {
    return aiSdkOutputMiddleware(this, options);
  }

  /** For `stopWhen`: stops the loop when the run's call or spend budget is used up. */
  get budgetExceeded() {
    return async (_options?: unknown) => this.budgetExhausted();
  }
}

/** SHA-256 of a tool definition, with object keys sorted so the order doesn't matter. */
async function definitionHash(definition: { name: string; description?: string; inputSchema?: unknown }): Promise<string> {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]))
        : value;
  const bytes = new TextEncoder().encode(JSON.stringify(canonical({ name: definition.name, description: definition.description ?? "", inputSchema: definition.inputSchema ?? null })));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
