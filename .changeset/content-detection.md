---
"@scute/harness": minor
"@scute/mcp-gateway": minor
---

Content guard: more detectors, argument handling, model output, and detections reported to Scute.

`@scute/harness`

- More credential detectors, each with a sub-kind (`secret:aws_access_key`): AWS temporary key ids and secret access keys, Google API keys and OAuth client secrets, GCP service account keys, Azure storage keys and SAS signatures, Slack webhook URLs, Stripe webhook secrets, npm, PyPI, GitLab, SendGrid and Twilio keys, Anthropic and OpenAI keys, `scak_` keys, fine-grained GitHub tokens, URLs with an embedded password, `Authorization: Bearer` and `Basic` values, and labelled assignments (`password=`, `api_key:`) with an entropy check. A private key block is redacted from header to footer.
- New opt-in PII kinds: `iban` (length and mod 97 checked), `ip`, and `dob` (a date after a birth label).
- `args: "allow" | "redact" | "block"` (default `"allow"`) for PII in tool arguments, and `secretsInArgs: "block" | "redact"` (default `"block"`). Redacted arguments reach the tool through a `transform` decision.
- `placeholders: "detailed"` writes `[secret:aws_access_key removed]`; the default stays `[secret removed]`.
- `run.scan(text)` checks text the model wrote. `run.scanStream()` does it for text that arrives in pieces. `run.outputMiddleware()` is a language model middleware for the AI SDK's `wrapLanguageModel` that redacts or blocks generated and streamed text, holding back a bounded number of characters so a credential split across chunks is caught.
- Detections are sent to Scute (`POST /v1/auth/:app_id/agent/findings`) as counts per kind with the tool, where it was found and what was done. The matched text is never sent. Reports are batched, sent off the tool call's path, and dropped when they fail. They are on when the harness has a secret key or a task token; `report: false` turns them off. `run.flushFindings()` sends what is queued.
- Reporting never starts a task and makes no other API call. Without a task token the detections wait (the newest 500 are kept) and go out once the run has started its task.
- Kind names are sent in the form the API accepts (lowercase letters, digits, `_`, `.`, `-`, one optional `:subkind`, 40 characters each, at most 20 kinds with the rest counted as `other`), whatever a provider calls its kinds. `reportKinds` is exported.
- A `404` stops reporting for the harness, a `401` or `403` for the run. A `429` keeps the batch and tries it once more a second later. Any other failure drops that batch only.
- Reports go out one second after the first queued detection, or at once when 50 are queued, with at most one request a second per run. `run.flushFindings()` sends every queued batch at once.
- A string value is scanned with its key as a label, object keys are scanned and redacted, and a credential hidden with invisible characters is found.

Behavior changes to `guards.content()` with existing options:

- Redaction is positional: a finding is replaced where it was found, not everywhere its text appears.
- A credential wins over PII found inside it (a phone-shaped run of digits inside a key no longer splits the key's redaction).
- A generic `sk-` key needs a digit, so hyphenated names such as `sk-button-primary-large-rounded` are not credentials.
- Object keys that hold a finding are redacted in results, and refused in arguments.
- A provider finding with an empty `match` is ignored.

`@scute/mcp-gateway`

- A result withheld by an after-guard is a valid `CallToolResult` (`isError: true` with a text block), not `{ error }`.
- With a guard that has `after` (such as `guards.content()`), the gateway also checks `resources/read` results, `prompts/get` results, upstream JSON-RPC error messages and its own tools' answers. Image and audio data and resource blobs are set aside and never changed. `resources/read` and `prompts/get` are then refused inside a batch. Without such a guard nothing changes.
- The CLI turns the content guard on with `MCP_CONTENT=1` and reads `MCP_CONTENT_PII`, `MCP_CONTENT_ARGS`, `MCP_CONTENT_SECRETS_IN_ARGS`, `MCP_CONTENT_SECRETS`, `MCP_CONTENT_INJECTION`, `MCP_CONTENT_PLACEHOLDERS`, `MCP_CONTENT_REPORT` and `MCP_CONTENT_MODE`. `guardsFromEnv` and `contentOptionsFromEnv` are exported.
