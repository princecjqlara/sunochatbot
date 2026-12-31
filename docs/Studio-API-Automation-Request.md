# Studio API change request for Suno chatbot orders

> Historical request for Studio 0.2.0. See [Studio orders](suno-studio.md) for the current Order API setup and rollout instructions.

**Priority** • Blocks live order testing and preview delivery
**Date** • 29 December 2026
**Status** • Reproduced against Studio 0.2.0. Implementation and live acceptance are pending.

## What must work

A chatbot should be able to submit a new fictional contact and song brief, receive reviewable lyrics, approve or revise that exact draft, and get a playable trimmed MP3 from Drive using API calls alone. The Studio service owns enrollment, generation, selection, rendering, verification and filing. The caller must never need to open a browser, run a desktop command or search a Drive directory.

For the explicitly delegated rehearsal, the test caller may approve the fictional client's draft. For real orders, require an explicit reply from the correct customer to the latest delivered version. The bot asks for payment only after the customer approves the preview.

## Reproduced on the live service

The endpoint accepts HTTP POST at `/rest/v1/rpc/studio_api`. The methods below are the logical verb and route inside its JSON envelope. These are sanitized results from the API-only rehearsal. No production customer was used.

| Step | Observed result | Required change |
| --- | --- | --- |
| GET /health and /worker | Version 0.2.0, valid owner role and a recent worker heartbeat | Report enabled capabilities, prerequisites and whether a job can run unattended. |
| POST /songs with a fictional brief and a unique request ID | HTTP 404, unknown_route | Implement new order intake, automatic enrollment and a first draft job. |
| GET /songs | One enrolled local demo, SG-79A6FF01 | Return the new order's own song ID. Never substitute the demo. |
| POST /sessions and GET /jobs/{id} on that demo | Start completed, session idle at version 1 | Preserve successful session creation and version checks. |
| POST /sessions/{id}/turns with suggest_lyrics | Accepted and queued. Worker reported awaitingLocal = 1 after a subsequent heartbeat. No lyrics returned at that checkpoint. | Expose the hold on this exact job and support a separately authorized automated worker. |
| POST /songs/{id}/drive-plan on the demo | Job completed with offline = true and files = [] | A local-only project cannot satisfy the live preview acceptance test. |
| GET /songs/{id}/drive and /artifacts | Both returned HTTP 404, not_found | Expose verified filing status, artifact metadata and a customer-safe preview link. |

The new order request ID was `abb6a070-c0f3-4b1d-a267-b662e47df876`. The separate demo lyric job was `f614b6e9-b01e-4eb7-ad1e-3c72c471dbda`. The demo Drive plan job was `ae59d53d-2fa9-4ace-b640-14685a12171b`. These IDs are for diagnostics only. Do not release, bill or promote the demo as the new order. No lyrics approval, production submission or customer delivery was verified.

## Implementation plan

1. **Publish one accurate contract.** Compare `api/openapi.json` with `api/cloud/live.openapi.json`, `003_gateway.sql`, `002_jobs.sql`, the worker and the deployed endpoint. The broader design lists operations absent from 0.2.0. Ship a versioned capability list and runnable examples for the actual deployment. Prefer the existing RPC envelope for compatibility. If a separate service is required, supply its base URL, authentication, schema, supported methods and migration guide.
2. **Provision an authorized worker.** Support a private service identity with an explicit allowlist of operations, eligible Pages, test mode and spending limits. Keep desktop credentials and provider sessions inside Studio. Preserve existing manual approvals on the legacy path. Do not silently release held jobs, share individual credentials or treat an online heartbeat as generation readiness. If an action cannot run, return its specific blocker and the owner responsible for resolving it.
3. **Create a scoped order.** Map the CRM order ID, source Page ID and contact ID to an immutable Studio song ID. Keep an existing Drive folder ID distinct from the source Page ID. Resolve a unique configured destination before writing. Never guess a numbered Page or create a replacement Page. Keep fictional orders isolated from live customers, CRM sales, commissions, Messenger sends and reminders. Provide a designated Drive test destination that permits real rehearsal output.
4. **Generate and persist the draft.** Pass the approved creative fields, including business, products, message, language, voice, style, audience, duration, pronunciation, requested changes and approved artwork reference when present. Exclude credentials, receipts and unrelated conversation history. Store proposal text and structure in Studio with a revision, draft number and immutable review ID. A suggestion string alone cannot serve as a production approval record.
5. **Produce once.** The server must accept approval only for the current review. One authorized approval with proceed enabled starts one production job. Collect the saved provider submission, choose a complete take, retain its take ID, make the highlight, verify it, package it and file the outputs. Where policy requires listening, artwork or human review, expose a waiting state and an operator task. Do not fabricate a review or silently buy an unlock, upgrade or more credits. Support an audio-only rehearsal without a logo if allowed. Otherwise report the missing artwork before generation.
6. **Publish a verified result.** Resolve exactly the latest approved song, revision, draft, take and cut. Verify that Drive holds the intended file and that a recipient can open the highlight without Studio credentials. Return only the single preview file in the customer-facing response. Keep full masters, folders, work files, previous cuts, internal instructions and ZIPs private. A shared parent folder can expose masters through inherited access. Use separate restricted storage for masters and a dedicated shareable preview file or scoped media endpoint. Do not change the entire folder's permissions.
7. **Connect the CRM.** Update the Studio client, workflow and queue to use the new contract behind a capability flag. Replace desktop enrollment and public folder traversal on the API-only path. Keep a scheduled server worker or authenticated callbacks active when nobody is using the dashboard. Reconcile missed callbacks by polling. The current desktop poll loop alone cannot support unattended API-only operation.

## Proposed request and result contract

These examples describe the target behavior. The new routes were not available in the tested live deployment. Use `apikey` and a scoped `x-studio-key` on the trusted server. Never put secrets in URLs, logs, documentation or browser code. The outer RPC may return HTTP 200 for a logically accepted job. Distinguish acceptance from completion by the job state.

### Create one fictional order

Generate a fresh UUID once per logical write. Store it before the first attempt. Supply an explicitly configured rehearsal Page and verify its binding. The example placeholders must be resolved before sending. The rehearsal flag and CRM order reference are proposed additions to the current Brief schema.

```json
{
  "verb": "POST",
  "route": "/songs",
  "request_id": "<stable UUID for intake>",
  "data": {
    "externalOrderId": "<unique test order reference>",
    "rehearsal": true,
    "pageName": "<exact configured test Page folder>",
    "pageId": "<test source ID>",
    "client": "Fictional Test Contact",
    "newClient": true,
    "business": "Example Morning Bakery",
    "title": "Before the Morning Rush",
    "audience": "Morning commuters",
    "benefit": "Fresh bread to share on the way to work",
    "action": "Visit the bakery before work",
    "language": "Taglish",
    "sound": "Acoustic pop with a clear female lead",
    "targetSeconds": 165,
    "clipSeconds": 30
  }
}
```

Return the song ID, job ID, state and suggested polling interval. Save the mapping and then poll `GET /jobs/{jobId}`. A draft-ready response must include or reference the exact `songId`, `revision`, `draft`, `reviewId`, `title`, `lyrics`, `styles`, `targetSeconds` and `clipSeconds`. Error responses need a stable code, retry guidance and a safe message.

### Approval and revisions

| Logical request | Required behavior |
| --- | --- |
| GET /songs/{id}/revisions/{revision}/drafts/{draft} | Retrieve a complete saved draft for review. |
| POST /songs/{id}/rewrites | Require revision, draft, reviewId and feedback. Save a new draft, clear old approval and return to lyric review. |
| POST /songs/{id}/approvals | Require revision, draft, reviewId, decision = approve and proceed. Reject stale or cross-order approvals with 409. Record the approving event and actor. |
| POST /songs/{id}/produce | Use only to release an approval saved with proceed = false. Never call it again for an approval that already started generation. |
| POST /songs/{id}/revisions | Require parentRevision, parentTakeId and changes. Preserve the selected parent. Ask what to change when the client only says REVISE. Require fresh approval for changed lyrics or a new generation. |
| GET /songs/{id}/drive and /artifacts | Return private filing status and typed artifact records scoped to the authorized caller. |
| POST /songs/{id}/artifacts/{artifactId}/link | Return a file-specific preview URL and expiry where applicable. Enforce the artifact role and order binding on the server. |

Keep technical state separate from customer approval. A completed upload is never a customer approval. For a timing-only edit, cut the selected source again without regenerating music. Every updated preview needs a new client decision.

### Preview-ready result

```json
{
  "jobId": "<production job UUID>",
  "songId": "<same Studio song ID>",
  "state": "completed",
  "stage": "preview_ready",
  "revision": 1,
  "draft": 1,
  "reviewId": "<approved review ID>",
  "takeId": "<selected take ID>",
  "cut": 1,
  "filing": { "state": "confirmed", "confirmed": 5, "planned": 5 },
  "preview": {
    "artifactId": "<verified highlight artifact ID>",
    "type": "highlight_mp3",
    "mimeType": "audio/mpeg",
    "durationSeconds": 30,
    "sizeBytes": 480000,
    "sha256": "<actual digest of verified audio>",
    "url": "https://drive.google.com/file/d/<highlight-file-id>/view"
  }
}
```

Counts, sizes and placeholder IDs above illustrate the schema. Use real measured values. Require a nonzero plan and matching confirmations. Validate bytes, audio decoding, expected duration, non-silence, the selected source and the correct file role. A folder URL, sign-in page, empty array, unverified full MP3 or merely successful HTTP response must never count as a playable teaser. If a link expires, refresh it against the same verified artifact ID.

## Reliability, handoff and payment

- Return per-job states such as queued, running, waiting_for_user, waiting_for_desktop, completed, failed, cancelled and needs_reconciliation. Include the stage, last progress time, safe reason and next action. Flag a held job immediately. Never leave a caller guessing from a global queue count.
- Persist request IDs and provider submission IDs. Replaying the identical request returns the original job. Changed data with the same ID returns 409. On timeout, reconcile the existing attempt before any further submission. Respect rate limits and use bounded backoff. Stop retries on invalid approval, account access failure or an uncertain paid operation.
- Authenticate callbacks, reject replay, scope events to their order and ignore out-of-order updates. Check the current version before any send. Preserve Messenger delivery acknowledgements and distinguish a sent message from a confirmed download.
- After preview approval, the CRM sends the agreed amount, approved payment details and an optional coffee tip. A receipt image moves the order to verification. Only verified song payments net of refunds cover the song balance. Tips stay separate. Never remind a paid client or a client under receipt review.
- Default unpaid reminders occur at 4 and 12 hours, subject to the channel window and opt-out rules. Stop the bot after the last reminder, manual takeover or opt-out. Prevent queued work from restarting customer messages after handoff. Track verified payment, preview sent, final delivery and staff takeover independently.
- Full-song delivery stays with staff by default. If the owner enables automated delivery, recheck the verified balance, latest approved version and delivery eligibility immediately before releasing the full file. Never expose the master through a preview credential.

## Acceptance tests and release evidence

| Test | Pass condition |
| --- | --- |
| Clean API-only rehearsal | A fresh synthetic contact produces a distinct enrolled order, reviewable lyrics, one approved generation and a playable 30-second Drive teaser. No caller-side browser, local release or folder search. |
| Duplicate intake and interrupted production | Same write ID returns the same resource. A dropped response does not create a second order, charge, generation or message. |
| Lyric and recording edits | Revision requests preserve feedback. An old review ID fails. The newest preview points at a new verified cut for the correct parent. |
| Held worker and missing prerequisites | A stopped worker, missing logo, unavailable credits or blocked filing produces an actionable status and no false success. |
| File isolation | Wrong Page, client, song, take, cut, full file, duplicate file or inaccessible URL prevents sending. A preview recipient cannot access the master or another client. |
| Payment and handoff | Simulated partial payment, tip, verified settlement, refund, opt-out and staff takeover give the expected filters and reminder behavior. No real payment or customer message is created. |

Return the deployed API version, updated OpenAPI file, sanitized example requests and responses, test order and job IDs, review and revision identifiers, confirmation of one provider submission, measured teaser duration and the verification result for recipient playback. Deliver the actual teaser link privately to the authorized requester. Keep credentials and private media off this board.

The release is ready only after the first row passes on the deployed service and the remaining tests pass. If any step remains manual, list it and its owner. The separate CRM deployment also needs to be reachable before a Messenger pilot can run.
