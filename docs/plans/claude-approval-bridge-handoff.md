# Delegated Hermes approval bridge — draft PR handoff

## Scope and status

Opt-in delegated approve-once/deny authority, not a general arbitrary-command approval UX. This bridge does **not** yet satisfy the Home Assistant general-action approval goal. No deployment, live approvals/denials, token scope changes, or run restarts were performed. Parent owns merge/deploy. The broader speculative connector plan is deliberately excluded from this PR.

## Implemented contract

- `atlas_list_approvals` / `atlas_get_approval`: cached metadata only; no commands or upstream discovery fan-out.
- `atlas_inspect_approval {runId,requestId?}`: explicit `approvals.read`, one owner/visibility-scoped run lookup followed by authoritative status. Missing, foreign, private, archived and AI-excluded runs fail before upstream lookup. Stale local status or null/malformed `pendingApproval` no longer blocks this exact-run inspection. No run-cache reconciliation or execution side effects. A locally unknown run remains unavailable; this is not unbounded upstream discovery.
- Inspection issues a five-minute, token-bound review receipt and fingerprint of the full prompt, owner/run/session/profile/authority URL/generation. Omit requestId only for a single pending approval. Arbitrary free-text fields are withheld.
- `atlas_respond_approval {reviewId,fingerprintSha,choice:"once"|"deny"}`: explicit, non-default, risky `approvals.respond`; no owner's broad Hermes capability restoration. Validate receipt, current authority request and disclosure policy first.
- **Dispatch fence:** `approveBound` takes an interactive transport slot, then invokes a required synchronous guard. That guard rechecks persisted token scope/revocation/ownership, run/session visibility, session/profile and resolved connection (including credential rotation), and receipt expiry. It inserts the unique delivery claim only after these checks. There is no await or another local queue between guard/claim and fetch. Pre-dispatch rejection sends nothing, releases the slot, preserves its actual error and creates no delivery claim.
- Namespaced `idempotency` rows hold receipts and unique owner/run/session/generation/request delivery claims. Claims arbitrate across tokens, receipts and processes. **Never clear a delivery claim after uncertainty**, including crash, timeout, 429 or malformed acknowledgement. Keep claims while request identities can be replayed; expired review receipts can be pruned separately.
- `approveBound` sends exactly `{choice,request_id,execution_generation}` once, bypassing busy retries. A matching `resolved` acknowledgement is required. `already_resolved`/409 are rejections, not success. Never restart or overwrite the run cache.

## Security boundary and limitations

The token delegates approval authority; it is **not proof of a human tap**. MCP confirmation annotations cannot supply that proof. A real Claude/Duet per-tool confirmation test remains necessary. Existing `work.read` alone does not expose these tools; the owner must explicitly grant approval scopes.

Arbitrary shell text cannot be reliably credential-redacted. Fully disclosed commands remain restricted to exact forms: `pwd`, `git status`, `git status --short`, `git diff`, `git diff --stat`, `git log -1 --oneline`, without edits. All other actions are **deny-only** through this bridge; use Atlas for inspection/approval. The allowlist is a disclosure restriction, not a claim that aliases, wrappers or Git configuration make those commands harmless.

Minimal next extension for Home Assistant: an authority-produced, versioned structured action (for example `ha.service.v1`) with an allowlisted domain/service, exact entity targets, and a typed bounded non-secret service-data schema. Generate the disclosure from the same immutable execution payload, bind the entire action to request ID/generation/fingerprint, reject unknown fields and undisclosable values, and enforce that exact action at the native resolver. Credentials stay in integration configuration and never enter the public action. Add schema/disclosure/mutation/replay tests plus the real client confirmation test before offering `once`. Do not infer this action from shell regexes, expand general shell disclosure, or invent confirmation evidence. This extension is **not implemented** here.

The dispatch fence closes the local queue TOCTOU; it is not distributed cancellation. Revocation after HTTP handoff cannot cancel a request already at Hermes. Native authority must atomically bind immutable request identity and execution generation. Legacy runtimes without that contract fail closed. Cross-process changes after the final synchronous local read are not represented as a distributed transaction with Hermes.

## Upstream contract from the earlier implementation review

Local-source inspection (not deployed proof) identified:

- Atlas `integrations/hermes/service.ts`: `pendingApprovalPrompt`, `approvalBody`, `respondApproval`; the run approval route and HTTP client.
- Hermes `gateway/platforms/api_server_authority_runs.py`: exact body fields and matching started admission generation.
- `gateway/session_authority.py`: generation check and controls under session event lock.
- `gateway/session_pending_controls.py`: named pending prompt resolution under locks; `resolved` / `already_resolved`.
- `tools/approval.py`: exact request ID under the tools lock; no fallback to next FIFO request.

Verify these contracts on each intended deployed authority before enabling the scope. A GET-then-POST preflight alone is insufficient.

## Validation on this revision

Existing worktree-local dependencies; no install. Shared host load was inspected and checks serialized with one Vitest worker.

- RED: real budget slot blocked the response, then token revocation/scope reduction, expiry, profile/session/connection changes, ownership removal, archival and AI exclusion were applied. All nine cases incorrectly dispatched on the previous implementation. Three stale-cache discovery cases also failed (12 expected failures total). Separate authority URL change between inspection and response reproduced a further receipt-binding failure.
- GREEN/regression: `node_modules/.bin/vitest run test/mcp-approval-response.test.ts test/mcp-approvals.test.ts test/hermes-approval.test.ts test/hermes-budget.test.ts test/agent-access.test.ts test/agent-token-scopes.test.ts --maxWorkers=1` — **101 passed, six files**.
- Focused ESLint on all seven changed TypeScript files — passed. Prettier on changed source/tests and `git diff --check` — passed.
- `node_modules/.bin/tsc --noEmit --incremental false` — **blocked/fails**: `test/eslint-ui-rules.test.ts(2,22): TS2307 Cannot find module 'typescript-eslint'`. That test and package manifests are unchanged from fetched `origin/main` (`9902caa8`); no unrelated dependency patch included. This is not a passing typecheck.
- Full suite, full lint, production build and E2E were not run. Clean-checkout CI and fresh independent review of the dispatch-fence fix remain merge gates.

Tests use real temporary SQLite and the real transport budget/one-shot client, but mocked authoritative status and fetch. They prove queue rejection/no POST/no claim, slot release, visibility, request/generation binding, expiry, concurrent/replayed single delivery and uncertain-outcome handling, not a deployed Hermes contract or human confirmation UX.

## Rollout / rollback

No migration or default-scope change. Keep the PR draft until review/CI and deployment contract/client-confirmation gates are resolved. Enable only with explicit owner scope consent; `work.read` connection is not approval consent. Revoke/remove `approvals.respond` to stop future dispatches, without retrying or clearing uncertain claims. Retain idempotency records across rollback. Parent owns merge, redeploy, and post-deploy validation; this handoff does not authorize live test approvals.
