# Studio orders

The maintained Messenger handler owns customer intake, holds and opt-outs. A signed webhook records new eligible song briefs and client replies. The CRM deduplicates Page and message IDs and keeps the order, review, job, acknowledgement and delivery history. Enabling the feature does not import old conversations.

## Order API

Set `orderApi` on each participating Page. Studio handles drafting, production, highlight selection and Drive filing. These orders never enter the desktop enrollment or local approval queues. The Studio provider still needs a paired and authorized worker. The CRM does not release held jobs.

1. The Page, CRM contact and approved single-song price must match. The agreed package must identify both one song and the amount, for example "1 song for PHP 399". Custom staff quotes, bundles and unknown prices remain outside automated intake.
2. After the customer replies YES to the offer, the server posts the creative brief to `/songs`. It binds the CRM order UUID, Page ID and exact folder name to the Studio song. Client identity is separate from the creative fields. Each write keeps a stable request UUID on transport retries.
3. The server compares the completed OrderDraft result with the saved revision and draft. It sends the full lyrics, style and duration. Only a later explicit approval of the displayed review can start production. Specific lyric changes use `/rewrites`. Recording changes go to staff.
4. The approval sends `proceed=true` once for the current review. Studio runs OrderProduce. The CRM polls for up to 45 minutes and stops for manual review on a hold, failure or binding mismatch. Never resubmit production to recover a missing file.
5. A confirmed Drive count, approved revision, selected take, cut, 30-second highlight metadata and four distinct file URLs are required. Only the highlight MP3 is sent for review. Messenger acknowledgement confirms the send, not playback.
6. With `staffBilling` enabled, preview approval stops the bot. Use Sales to record a matching PHP song sale for the same client, Page, assignee and price. In the Studio queue, link that sale. After verified payment net of refunds, choose **Verify Drive files** to recheck the approved recording and obtain full audio and video links. Send the files to the client and only then record manual delivery. Staff takeover never automatically resumes.
7. Optional automated billing requires approved payment instructions, a valid payee and `staffBilling=false`. The bot issues an invoice only on preview approval. Verified payment and `autoDeliver=true` are both required for automatic full MP3 delivery. Keep both billing and delivery with staff until the payee and payment method are confirmed.

## Deployment

- Before a first install, review only migrations 202612290101 and 202612290102. Run `node scripts/preflight-suno-studio.mjs` for a rollback rehearsal and verify a private encrypted CRM backup. Install only those two migrations and their workspace receipts once. The preflight expects an uninstalled database.
- Keep the retained runtime enabled. Require a signed Facebook webhook, a working Page token, a qualified chatbot intake with completed details, an open messaging window and no hold. Enable only Pages whose exact Facebook ID and folder name are authorized by Studio. Each Page needs a distinct Drive folder below the shared root. Confirm access for the assignee.
- Set server-only SUNO_STUDIO_AUTOMATION_KEY, SUNO_STUDIO_PUBLISHABLE_KEY, SUNO_STUDIO_PAGES and a random SUNO_STUDIO_TICK_SECRET of at least 32 characters. Use the same tick secret on the scheduler. Replace previously shared keys before live use. Never put credentials in a browser bundle or Git.
- Keep SUNO_STUDIO_ENABLED=false during deployment. Verify the retained runtime, release tests, typecheck and production build before promoting to the existing sunoworkspace project.
- The scheduler sends an authenticated empty POST to /api/studio/tick each minute. It cannot choose an order or approve a draft. Use `node scripts/studio-heartbeat.mjs --check` for a local configuration check without dispatch. On Windows, `scripts/install-studio-heartbeat.ps1` prepares a disabled Suno-Studio-Heartbeat task for the signed-in user. It uses the local .env.local and fixed production URL. Only after deployment and live authorization, enable the flag on both sides and enable the task. Use one scheduler. Polling pauses while the PC is offline or signed out.
- To pause, disable the scheduled task and server flag. Review outstanding jobs directly in Studio, since already accepted production can continue. Preserve Sales records, existing holds and Messenger reservations during rollback. Reconcile ambiguous sends with provider history before any further action.

Example Page configuration for staff billing

```json
{
  "<CRM Page UUID>": {
    "pageId": "<Facebook Page ID>",
    "driveFolderId": "<Page folder ID>",
    "pageName": "<Page name> [<Facebook Page ID>]",
    "assigneeId": "<authorized user UUID>",
    "amountMinor": 39900,
    "orderApi": true,
    "staffBilling": true,
    "autoDeliver": false,
    "payment": "",
    "reminders": []
  }
}
```

## Legacy desktop orders

Pages without orderApi retain the [desktop bridge](studio-desk.md) and its separate SUNO_STUDIO_DESK_SECRET. Keep that bridge available for existing desktop orders.

| Checkpoint | What advances the order |
| --- | --- |
| Intake and offer | A fresh song brief and the client's YES. An existing custom staff quote stays with staff. The Page price is disclosed before consent. |
| Lyrics | The Studio session receives the normalized creative brief, excluding the customer identity field. Release the Send job. The client sees the complete proposal, sound and duration. |
| Revision | REVISE asks for specifics. A specific edit goes back to the same session. A recording revision uses its previous selected take as parent. Each new proposal requires explicit approval. |
| Production | APPROVE on the current lyrics creates the local approval task. Release the matching SunoSubmit and SunoCollect jobs. Select the take, listen, render, verify and package locally. |
| Trimmed preview | When needed, release DriveSync. The bot checks confirmed counts, the file plan and exact Page, client, project, revision and cut. It sends the highlight MP3 file link only. Missing, duplicate or inconsistent results go to staff. |
| Sales | APPROVE on the current preview opens a PHP song sale for the configured Makata and sends payment instructions plus an optional coffee tip request. Receipt claims and images pause reminders for human verification. Record actual payments and tips separately in Sales. |
| Follow-up | Reminders default to 4 and 12 hours after the request. The last reminder ends automation. STOP, holds, access changes and unresolved errors also stop automation. A pending receipt goes to staff after 12 hours. |
| Delivery | A fully covered song charge, net of refunds, is required. The default is staff delivery. With automatic delivery enabled, the app checks the exact approved files and payment again before sending the full MP3. A staff takeover never auto-resumes. |
