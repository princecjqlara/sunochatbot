# Studio desktop bridge

The existing Studio 0.2 service accepts jobs for locally enrolled projects. The bridge creates and enrolls one project after the client accepts the offer. After client approval it records the exact lyric draft, style and duration using the Studio review ID. Song revisions start from the previous selected take. If a binding, draft or approval conflicts with local work, the order goes to staff.

## Operator setup

1. Use the trusted Studio Windows PC and an interactive Studio session. Confirm the existing shared Drive root and exact Page folder spelling, including numbers. Leave the shared root active in list view. Keep the existing worker configured for that Studio installation.
2. Verify the CRM migrations, Page assignments, prices and payment instructions before enabling the feature. Provision the same random secret of at least 32 characters as `SUNO_STUDIO_DESK_SECRET` on the server and in the operator process. Keep the Studio owner credential on the server and the existing Studio PC only.
3. Run the following from the CRM checkout. Use the actual trusted HTTPS origin and Studio installation path. Check for an existing watcher first and start one only if it is missing.

```powershell
$studio = 'C:\path\to\sunogenerate'
& "$studio\api\Cloud.ps1" WatchStatus
# If needed
& "$studio\api\Cloud.ps1" StartWatch
.\scripts\studio-desk.ps1 -StudioRoot $studio -Origin https://sunoworkspace.vercel.app -Watch
```

The desk polls every 30 seconds and schedules the CRM worker after each successful claim request, including an empty claim. Omitting `-Watch` performs one pass. Keep one bridge running on the same PC and checkout. The ignored `.private/studio-desk` directory holds initial brief hashes used to detect edits. Stop the desk with Ctrl+C. If the bridge or PC is offline, both intake processing and reminders wait for the next poll.

## Release and delivery

In **Song work**, check the Studio queue for the job ID, song ID and operation. In another PowerShell session on the Studio PC, check the exact pending operation before releasing it. Only release current jobs for active orders. For paid production, confirm the latest client approval and matching project, revision and draft before proceeding. A staff takeover stops CRM automation. Reconcile any already queued Studio actions separately.

```powershell
$tool = 'C:\path\to\sunogenerate\api\Cloud.ps1'
$jobId = Read-Host 'Job ID from the queue'
$job = & $tool Call -Route "/jobs/$jobId"
$job | Select-Object jobId,songId,kind,state
# After checking against the order and the local record
& $tool RunHeld -JobId $jobId -SongId $job.songId -Kind $job.kind
```

The local operator releases each held `Send`, `SunoSubmit`, `SunoCollect` and `DriveSync` request. The bridge never releases these jobs. For a lost submission acknowledgment, reconcile the saved attempt before considering another submission.

At the package stage, follow the existing Studio workflow with the same song and revision. Select the exact take, download the source, listen, render the full track and highlight, verify, and package. Keep the correct logo and Drive folder active. The CRM waits for the confirmed Drive plan, then looks up the matching highlight and full MP3. Only the highlight is shared during preview. The shared folder itself is never sent. Verify the payment in Sales before final delivery and record a manual delivery only after sending the full track.
