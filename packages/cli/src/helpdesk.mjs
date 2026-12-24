// Helpdesk from the terminal: verify the person, then act. The same steps as
// the dashboard: an action that needs a verification or an approval says so,
// and the command walks through it and goes on.
import { UsageError } from "./args.mjs";
import { ApiError } from "./api.mjs";
import { ask, clean, confirm, interactive, note, print, sleep, table } from "./io.mjs";

const METHODS = ["push", "approve", "code", "duo", "duo_passcode"];
// command -> what it is on each provider, and what to say.
const ACTIONS = {
  unlock: { entra: "entra_unlock", google: "google_unsuspend", doing: "Unlock", done: "can sign in again" },
  lock: { entra: "entra_lock", google: "google_suspend", doing: "Lock", done: "is locked" },
  "sign-out": { entra: "entra_revoke_sessions", google: "google_revoke_sessions", doing: "Sign out", done: "is signed out everywhere" },
  "reset-password": { entra: "entra_reset_password", google: "google_reset_password", doing: "Reset the password of", done: "sets a new password at the next sign-in" },
};
const VERIFY_FIRST = new Set(["verification_required", "verification_invalid", "verification_expired", "verification_consumed", "verification_wrong_user",
  "verification_wrong_action", "verification_wrong_workspace", "verification_method_not_accepted"]);
const POLL = Number(process.env.SCUTE_POLL_MS) || 2000;

export async function verify(api, user, flags) {
  const method = flags.method ?? "push";
  if (!METHODS.includes(method)) throw new UsageError(`--method is one of ${METHODS.join(", ")}`);
  const sent = await api.helpdesk("helpdesk_verify_user", { user, method });
  if (method === "code" || method === "duo_passcode") {
    const code = await ask(`The code ${clean(user)} reads out: `);
    const { outcome, error } = await api.helpdesk("helpdesk_submit_code", { challenge_id: sent.challenge_id, code });
    const now = await api.helpdesk("helpdesk_check_verification", { challenge_id: sent.challenge_id });
    if (!now.completed) throw new UsageError(`Not verified: ${clean(error ?? outcome ?? "the code is wrong")}`);
  } else {
    note(`Sent to ${clean(user)}'s phone.${sent.number ? ` They pick the number ${sent.number}.` : ""}`);
    let number = sent.number;
    for (;;) {
      await sleep(POLL);
      const now = await api.helpdesk("helpdesk_check_verification", { challenge_id: sent.challenge_id });
      if (now.completed) break;
      if (now.number && now.number !== number) note(`They type the number ${(number = now.number)}.`);
      if (!["pending", "processing", "sent"].includes(String(now.status))) throw new UsageError(`Not verified: ${clean(now.status)}`);
    }
  }
  print(`${clean(user)} is verified.`);
  return sent.challenge_id;
}

async function approval(api, tool, args, flags) {
  const reason = flags.reason ?? (await ask("This needs an approval. Why: "));
  if (!reason) throw new UsageError("An approval needs a reason");
  const asked = await api.helpdesk("helpdesk_request_approval", { tool, arguments: args, reason });
  note("Asked for approval. Waiting (Ctrl-C stops waiting, not the request).");
  for (;;) {
    await sleep(POLL);
    const { status } = await api.helpdesk("helpdesk_approval_status", { approval_id: asked.approval_id });
    if (status === "approved") return asked.approval_id;
    if (status !== "pending") throw new UsageError(`The request was ${clean(status)}`);
  }
}

async function act(api, name, user, flags) {
  const action = ACTIONS[name];
  const provider = flags.provider ?? "entra";
  const tool = action[provider];
  if (!tool || !["entra", "google"].includes(provider)) throw new UsageError("--provider is entra or google");
  const args = { user, ...(name === "reset-password" ? { mode: flags.temporary ? "reset" : "force_change" } : {}) };
  if (!(await confirm(`${action.doing} ${clean(user)}?`, { yes: flags.yes }))) return note("Nothing was done.");
  const proof = {};
  for (;;) {
    try {
      const data = await api.helpdesk(tool, { ...args, ...proof });
      const password = data.temporary_password ?? data.password;
      print(password ? `Temporary password for ${clean(user)}, shown once: ${password}` : `${clean(user)} ${action.done}.`);
      return;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      // Each step once: a second refusal of the same kind is the answer.
      if (VERIFY_FIRST.has(e.code) && !proof.challenge_id) proof.challenge_id = await verify(api, user, flags);
      else if (e.code === "approval_required" && !proof.approval_id) proof.approval_id = await approval(api, tool, args, flags);
      else throw e;
    }
  }
}

export async function helpdesk(sub, words, flags, api) {
  if (sub === "clients") {
    const { workspaces } = await api.helpdesk("helpdesk_workspaces");
    if (flags.json) return print(JSON.stringify(workspaces, null, 2));
    if (!workspaces.length) return note("No client has helpdesk actions switched on.");
    return table(["CLIENT", "NAME", "PROVIDERS"], workspaces.map((w) => [w.slug, w.name, w.providers.join(", ")]));
  }
  if (words.length !== 1) throw new UsageError(`Name one person: scute helpdesk ${sub ?? "find"} pat@contoso.com`);
  if (sub === "find") {
    const { users } = await api.helpdesk("helpdesk_find_user", { query: words[0] });
    if (flags.json) return print(JSON.stringify(users, null, 2));
    if (!users.length) return note("Nobody matches that.");
    return table(["NAME", "SIGN-IN NAME", "EMAIL"], users.map((u) => [u.name, u.upn, u.email]));
  }
  if (sub === "verify") return void (await verify(api, words[0], flags));
  if (ACTIONS[sub]) return act(api, sub, words[0], flags);
  throw new UsageError(`scute helpdesk clients, find, verify, ${Object.keys(ACTIONS).join(", ")}`);
}

// ---- Approvals -----------------------------------------------------------------

export async function approvals(sub, words, flags, api) {
  if (!sub || sub === "ls") {
    const { approvals: all } = await api.approvals();
    const rows = flags.all ? all : all.filter((a) => a.can_decide);
    if (flags.json) return print(JSON.stringify(rows, null, 2));
    if (!rows.length) return note(flags.all ? "Nothing is waiting." : "Nothing is waiting for you. See everyone's: scute approvals --all");
    return table(["ID", "WHO", "WANTS TO", "WHY"], rows.map((a) => [a.id.slice(0, 8), a.requester_email, a.label ?? a.action, a.reason]));
  }
  if (sub !== "approve" && sub !== "deny") throw new UsageError("scute approvals, scute approvals approve <id>, scute approvals deny <id>");
  if (words.length !== 1) throw new UsageError(`Name one request: scute approvals ${sub} <id>`);
  const { approvals: all } = await api.approvals();
  const found = all.filter((a) => a.id.startsWith(words[0].toLowerCase()));
  if (found.length !== 1) throw new UsageError(found.length ? "More than one request starts like that" : "No waiting request has that id");
  const [a] = found;
  note(`${clean(a.requester_email)} wants to ${clean(a.label ?? a.action)}`);
  for (const [k, v] of Object.entries(a.target ?? {})) note(`  ${clean(k)}: ${clean(typeof v === "string" ? v : JSON.stringify(v))}`);
  note(`  why: ${clean(a.reason)}`);
  if (a.risk?.signals?.length) note(`  risk: ${a.risk.signals.map((s) => clean(s.detail ?? s.signal)).join("; ")}`);
  if (!(await confirm(sub === "approve" ? "Approve it?" : "Deny it?", { yes: flags.yes }))) return note("Nothing was decided.");
  const after = await api.decide(a.id, sub, { comment: flags.comment, window_minutes: flags["for-an-hour"] ? 60 : undefined });
  print(sub === "deny" ? "Denied." : after.status === "approved" ? "Approved." : `Your approval is in. ${after.approvals} of ${after.required_approvals} so far.`);
}

// ---- Logs ------------------------------------------------------------------------

const line = (e) => [String(e.created_at ?? "").replace("T", " ").slice(0, 19), e.slug, e.metadata?.changed_by ?? e.user?.email ?? e.user?.user?.email ?? "",
  e.note === e.slug?.replaceAll(".", " ") ? "" : e.note ?? "", e.ip_address ?? ""];

export async function logs(flags, api) {
  const limit = Math.min(Math.max(Number.parseInt(flags.limit ?? "20", 10) || 20, 1), 50);
  const query = { limit, category: flags.category };
  const show = (events) => {
    for (const e of events) print(flags.json ? JSON.stringify(e) : line(e).map(clean).filter(Boolean).join("  "));
  };
  const first = (await api.logs(query)).events;
  show([...first].reverse());
  if (!flags.follow) return first.length || flags.json ? undefined : note("No events yet.");
  if (interactive()) note("Following. Ctrl-C stops.");
  const seen = new Set(first.map((e) => e.id));
  for (;;) {
    await sleep(POLL);
    let events;
    try {
      events = (await api.logs({ ...query, limit: 50 })).events;
    } catch (e) {
      // A dropped connection isn't the end of following; being signed out is.
      if (e instanceof ApiError && (e.status === 0 || e.status >= 500 || e.status === 429)) continue;
      throw e;
    }
    show(events.filter((e) => !seen.has(e.id) && seen.add(e.id)).reverse());
  }
}
