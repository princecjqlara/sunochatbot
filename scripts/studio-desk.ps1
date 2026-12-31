# Run from the trusted Windows Studio PC. Only fixed Song commands are permitted.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$StudioRoot,
    [Parameter(Mandatory)][uri]$Origin,
    [switch]$Watch
)
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
if (!$Origin.IsAbsoluteUri -or $Origin.Scheme -ne 'https' -or $Origin.UserInfo -or
    $Origin.PathAndQuery -ne '/' -or $Origin.Fragment) { throw 'Provide the trusted CRM HTTPS origin.' }
if ($env:SUNO_STUDIO_DESK_SECRET.Length -lt 32) { throw 'Set SUNO_STUDIO_DESK_SECRET on the Studio PC.' }
$root = (Get-Item -LiteralPath $StudioRoot).FullName
$song = Join-Path $root 'Song.ps1'
$cloud = Join-Path $root 'api\Cloud.ps1'
$layout = Join-Path $root 'system\Test-DriveLayout.ps1'
foreach ($path in $song,$cloud,$layout) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Incomplete Studio installation.' }
}
$config = Get-Content -LiteralPath "$root\api\settings.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($config.onlineEnabled -or $config.driveRootId -cne '1UbWBIzz2wr-rv-0n2L_LIQpY_5dlfE9j') { throw 'Check Studio and Drive settings.' }
$endpoint = [uri]::new($Origin, '/api/studio/desk')
$utf8 = [Text.UTF8Encoding]::new($false)

function Invoke-DeskRequest([hashtable]$Payload) {
    $headers = @{Authorization = "Bearer $env:SUNO_STUDIO_DESK_SECRET"}
    $body = $utf8.GetBytes((ConvertTo-Json -InputObject $Payload -Depth 5 -Compress))
    Invoke-RestMethod -Method Post -Uri $endpoint -Headers $headers -Body $body -TimeoutSec 60 -MaximumRedirection 0 -ContentType 'application/json; charset=utf-8'
}

function Read-DeskFile([string]$Path) {
    if ((Get-Item -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected file link.' }
    [IO.File]::ReadAllText($Path) | ConvertFrom-Json
}

function Assert-DeskDraft($Record,$Data,[int]$Revision) {
    $p = $Data.proposal
    if ($Record.project -cne $Data.songId -or $Record.rev -ne $Revision -or $Record.draftVersion -ne 1 -or
        $Record.state -notin 'draft','review','approved' -or $Record.attempt -or
        $Record.brief.title -cne $p.title -or $Record.lyrics -cne $p.lyrics -or $Record.styles -cne $p.styles -or
        $Record.brief.targetSeconds -ne $p.targetSeconds -or $Record.brief.benefit -cne $p.benefit -or
        $Record.brief.action -cne $p.action -or $Record.account.clientId -cne $Data.clientId -or
        $Record.account.pageId -cne $Data.pageId -or $Record.account.pageName -cne $Data.pageName -or
        ($Revision -gt 1 -and ($Record.parent.rev -ne $Data.revision -or $Record.parent.changes -cne $Data.feedback))) {
        throw 'Draft changed. Review the local record.'
    }
}

function Invoke-DeskTask($Task) {
    $d = $Task.data
    if ($Task.stage -cnotin 'enroll','local_approval' -or $d.songId -cnotmatch '^SG-[0-9A-F]{12}$' -or
        $d.pageId -cnotmatch '^\d{1,64}$' -or $d.contactId -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
        ($d.clientId -cne $d.contactId -and $d.clientId -cne ('C-' + $d.contactId.Replace('-','').ToUpperInvariant())) -or
        !$d.pageName -or $d.pageName -match '[\\/\x00-\x1f]') { throw 'Invalid binding.' }
    $business = ([string]$d.details.'Business name').Trim() -replace '\s+',' '
    $client = ([string]$d.client).Trim() -replace '\s+',' '
    if (!$client) { $client = $business }
    if (!$business -or $client -match '[\\/\x00-\x1f]') { throw 'Check client and business.' }
    $route = @{Id=$d.songId;ClientId=$d.clientId;PageId=$d.pageId;PageName=$d.pageName;Client=$client;Business=$business}
    $known = @(& $song List | Where-Object { $_.Id -ceq $d.songId })
    $pins = Join-Path $PSScriptRoot '..\.private\studio-desk'
    $pin = Join-Path $pins ($d.songId + '.sha256')
    if ($Task.stage -ceq 'enroll') {
        $drive = & $layout -PageName $d.pageName
        if ($drive.Page -cne $d.pageName -or $drive.DriveFolderId -cnotmatch '^[0-9A-Za-z_-]{10,}$' -or
            $drive.DriveFolderId -cne $d.driveFolderId -or $drive.DriveFolderId -ceq $config.driveRootId) { throw 'Drive page mismatch.' }
        if (!$known.Count) {
            if (Test-Path -LiteralPath $pin) { throw 'Previously enrolled project missing.' }
            $null = & $song New @route -SongName 'Custom song'
        } elseif ($known.Count -ne 1 -or $known[0].Revision -ne 0 -or !(Test-Path -LiteralPath $pin)) {
            throw 'Check existing project.'
        }
    } elseif ($known.Count -ne 1) { throw 'Missing or ambiguous song.' }
    $folder = & $song Folder @route
    if (!$folder.StartsWith("$root\clients\",[StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected folder.' }
    $project = Read-DeskFile "$folder\project.json"
    if ($project.id -cne $d.songId -or $project.account.clientId -cne $d.clientId -or $project.liveTest -or
        $project.account.pageId -cne $d.pageId -or $project.account.pageName -cne $d.pageName) { throw 'Song mismatch.' }

    if ($Task.stage -ceq 'enroll') {
        $hash = (Get-FileHash -LiteralPath "$folder\brief.json").Hash
        if (!$known.Count) {
            $null = [IO.Directory]::CreateDirectory($pins)
            [IO.File]::WriteAllText($pin,$hash,$utf8)
        }
        if ([IO.File]::ReadAllText($pin) -cne $hash) { throw 'Brief changed.' }
        $result = & $cloud Enroll -SongId $d.songId
        if ($result.songId -cne $d.songId -or !$result.deviceEnabled) { throw 'Enrollment unconfirmed.' }
        return @{}
    }

    $p = $d.proposal
    $prior = [int]$d.revision
    $rev = $prior + 1
    if (!$d.approvalMid -or !$p -or $d.songRevision -ne $prior -or $rev -notin (1..999) -or
        $known[0].Revision -notin $prior,$rev -or ($prior -and !$d.feedback) -or
        $p.targetSeconds -notin (5..600) -or $p.title -match '[\r\n]') { throw 'Check approval.' }
    foreach ($field in 'lyrics','styles','benefit','action','title') {
        if ($p.$field -isnot [string] -or !$p.$field.Trim()) { throw 'Incomplete proposal.' }
    }
    $file = Join-Path $folder ('r{0:000}\record.json' -f $rev)
    if ($known[0].Revision -eq $prior) {
        $options = @{}
        if ($prior) {
            $work = & $song Prepare @route -From $prior
            if (!$work.StartsWith("$folder\edits\",[StringComparison]::OrdinalIgnoreCase)) { throw 'Edit folder mismatch.' }
            $options = @{From=$prior;Inputs=$work;Changes=$d.feedback}
        } else {
            $work = $folder
            if ((Get-FileHash -LiteralPath "$folder\brief.json").Hash -cne [IO.File]::ReadAllText($pin) -or
                (Get-Item -LiteralPath "$folder\lyrics.txt").Length -or (Get-Item -LiteralPath "$folder\styles.txt").Length) {
                throw 'Existing edits. Review before continuing.'
            }
        }
        $brief = Read-DeskFile "$work\brief.json"
        if ($brief.projectId -cne $d.songId -or $brief.clientId -cne $d.clientId -or
            $brief.pageId -cne $d.pageId -or $brief.pageName -cne $d.pageName) { throw 'Check brief binding.' }
        foreach ($field in 'title','benefit','action','targetSeconds') { $brief.$field = $p.$field }
        $brief.sound = $p.styles
        $brief.clipSeconds = if ($p.targetSeconds -ge 120) {30} elseif ($p.targetSeconds -gt 15) {15} else {[math]::Floor($p.targetSeconds * 0.6)}
        if ($d.details.'Lyrics language') { $brief.language = $d.details.'Lyrics language' }
        if ($d.details.'Target audience') { $brief.audience = $d.details.'Target audience' }
        foreach ($leaf in 'brief.json','styles.txt','lyrics.txt') {
            if ((Get-Item -LiteralPath "$work\$leaf").Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked input.' }
        }
        [IO.File]::WriteAllText("$work\brief.json",(ConvertTo-Json -InputObject $brief -Depth 12),$utf8)
        [IO.File]::WriteAllText("$work\lyrics.txt",$p.lyrics,$utf8)
        [IO.File]::WriteAllText("$work\styles.txt",$p.styles,$utf8)
        $null = & $song Draft @route @options
    }
    # Reclaiming a lease can reuse a matching draft or approval, never a changed one.
    Assert-DeskDraft (Read-DeskFile $file) $d $rev
    $null = & $song Review @route -Rev $rev
    $review = Read-DeskFile $file
    Assert-DeskDraft $review $d $rev
    if ($review.reviewId -cnotmatch '^[0-9A-F]{16}$') { throw 'Invalid review ID.' }
    if ($review.state -eq 'review') { $null = & $song Approve @route -Rev $rev -ReviewId $review.reviewId }
    $approved = Read-DeskFile $file
    Assert-DeskDraft $approved $d $rev
    if ($approved.state -ne 'approved' -or $approved.approval.reviewId -cne $review.reviewId) { throw 'Approval unconfirmed.' }
    return @{revision=$rev;draft=$approved.draftVersion;reviewId=$review.reviewId}
}

do {
    try {
        $task = (Invoke-DeskRequest @{action='claim'}).task
        if ($task) {
            $finish = @{action='finish';id=$task.id;lease=$task.lease;ok=$false}
            try {
                $receipt = Invoke-DeskTask $task
                $finish += $receipt
                $finish.ok = $true
            } catch {
                Write-Host 'Local Studio step needs staff review. Check the Studio queue.'
            }
            # A lost receipt is retried by reclaiming the same bound task after its lease expires.
            $null = Invoke-DeskRequest $finish
        }
    } catch {
        if (!$Watch) { throw 'Studio checkpoint unavailable. Check the desk connection.' }
        Write-Host 'Studio checkpoint unavailable. Retrying on the next poll.'
    }
    if ($Watch) { Start-Sleep -Seconds 30 }
} while ($Watch)
