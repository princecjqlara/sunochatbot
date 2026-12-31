# Offline Windows PowerShell test. Load only the pure identity validator.
$ErrorActionPreference='Stop'
$errors=$null
$tokens=$null
$tree=[System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot 'studio-desk.ps1'),[ref]$tokens,[ref]$errors)
if ($errors) { throw $errors }
$definition=$tree.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-DeskDraft'
},$true)
$validate=$definition.Body.GetScriptBlock()
function Test-DeskIdentity($Record,$Data,$Revision,[bool]$Expected) {
    $accepted=$true
    try { & $validate }
    catch { $accepted=$false }
    if ($accepted -ne $Expected) { throw 'Unexpected approval decision.' }
}
$data=@{
    proposal=@{title='Test';lyrics='Original';styles='Style';targetSeconds=165;benefit='Benefit';action='Action'}
    songId='SG-000000001011';pageId='001';clientId='C-'+('A'*32);pageName='Sample'
}
$record=@{
    project=$data.songId;rev=1;draftVersion=1;state='draft'
    account=@{pageId=$data.pageId;pageName=$data.pageName;clientId=$data.clientId}
    brief=$data.proposal.Clone();lyrics='Original';styles='Style'
}
Test-DeskIdentity $record $data 1 $true
$record.rev=2
$data.revision=1
$record.parent=@{rev=1;changes='feedback'}
$data.feedback='feedback'
Test-DeskIdentity $record $data 2 $true
foreach ($field in 'lyrics','styles','state','project','draftVersion') {
    $wrong=$record.Clone()
    $wrong[$field]='changed'
    Test-DeskIdentity $wrong $data 2 $false
}
$record.parent.changes='other changes'
Test-DeskIdentity $record $data 2 $false
$record.parent.changes=$data.feedback
$record.account.pageId='002'
Test-DeskIdentity $record $data 2 $false
Write-Output 'Studio desk syntax and approval checks passed.'
