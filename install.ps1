<#
usage-guard 설치/업데이트 스크립트 (Windows PowerShell 5.1 이상)

사용법 (이 파일이 있는 폴더에서):
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -AddClaudeMd   # 사용자 CLAUDE.md에 사용량 규칙도 추가

이 폴더가 그대로 로컬 마켓플레이스가 됩니다. 설치 뒤 이 폴더를 지우거나 옮기지 마세요.
권장 위치: %USERPROFILE%\.claude\local-plugins\usage-guard
#>
param([switch]$AddClaudeMd)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$pluginId = 'usage-guard@local-mods'

function Invoke-Claude {
    param([string[]]$ArgList)
    $out = & claude @ArgList
    if ($LASTEXITCODE -ne 0) { throw "claude $($ArgList -join ' ') 실패 (exit $LASTEXITCODE)`n$out" }
    return $out
}

# Windows PowerShell 5.1의 파이프(|)는 claude가 stdin JSON으로 읽지 못하므로 파일로 넘긴다.
function Set-PluginValues {
    param([string]$Json)
    $file = Join-Path $env:TEMP "usage-guard-values-$PID.json"
    [IO.File]::WriteAllText($file, $Json, (New-Object Text.UTF8Encoding $false))
    try {
        $p = Start-Process -FilePath (Get-Command claude).Source `
            -ArgumentList 'plugin', 'configure', $pluginId, '--values-stdin' `
            -RedirectStandardInput $file -NoNewWindow -Wait -PassThru
        if ($p.ExitCode -ne 0) { throw "claude plugin configure 실패 (exit $($p.ExitCode))" }
    } finally {
        Remove-Item $file -ErrorAction SilentlyContinue
    }
}

if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Write-Host 'claude CLI를 찾지 못했습니다.' -ForegroundColor Red
    Write-Host '  - CLI를 설치한 뒤 다시 실행하거나,'
    Write-Host '  - 데스크톱 앱에서 메시지 입력창의 + > Plugins > Add marketplace 에 이 폴더 경로를 넣고 usage-guard를 추가하세요.'
    Write-Host "    폴더 경로: $root"
    exit 1
}

$recommended = Join-Path $env:USERPROFILE '.claude\local-plugins\usage-guard'
if ((Resolve-Path $root).Path.TrimEnd('\') -ne $recommended.TrimEnd('\')) {
    Write-Host "참고: 이 폴더($root)가 마켓플레이스로 등록됩니다. 권장 위치는 $recommended 입니다." -ForegroundColor Yellow
}

Write-Host '1/3 마켓플레이스 등록'
$markets = (& claude plugin marketplace list) -join "`n"
if ($markets -match 'local-mods') {
    Invoke-Claude @('plugin', 'marketplace', 'update', 'local-mods') | Out-Host
} else {
    Invoke-Claude @('plugin', 'marketplace', 'add', $root) | Out-Host
}

Write-Host '2/3 플러그인 설치(사용자 범위)'
$plugins = (& claude plugin list) -join "`n"
if ($plugins -match [regex]::Escape($pluginId)) {
    Invoke-Claude @('plugin', 'update', $pluginId) | Out-Host
} else {
    Invoke-Claude @('plugin', 'install', $pluginId, '--scope', 'user') | Out-Host
}

Write-Host '3/3 설정값 저장(이미 정한 값은 그대로 둠)'
$current = (& claude plugin configure $pluginId --json) -join "`n"
$defaults = [ordered]@{
    fiveHourPercent    = '90'
    weeklyPercent      = '95'
    hardStopPercent    = '99'
    blockHeavyTools    = 'true'
    autoResume         = 'true'
    resumeDelayMinutes = '3'
}
$unset = [ordered]@{}
$unconfigured = @(($current | ConvertFrom-Json).unconfigured)
foreach ($k in $defaults.Keys) {
    if ($unconfigured -contains $k) { $unset[$k] = $defaults[$k] }
}
if ($unset.Count -gt 0) {
    $json = ($unset.GetEnumerator() | ForEach-Object { '"{0}":"{1}"' -f $_.Key, $_.Value }) -join ','
    Set-PluginValues ('{' + $json + '}')
} else {
    Write-Host '   모든 설정값이 이미 있습니다.'
}

if ($AddClaudeMd) {
    $claudeMd = Join-Path $env:USERPROFILE '.claude\CLAUDE.md'
    $snippet = [IO.File]::ReadAllText((Join-Path $root 'claude-md-snippet.md'), [Text.Encoding]::UTF8)
    $existing = if (Test-Path $claudeMd) { [IO.File]::ReadAllText($claudeMd, [Text.Encoding]::UTF8) } else { '' }
    if ($existing -match 'usage-guard') {
        Write-Host 'CLAUDE.md에 이미 usage-guard 규칙이 있어 건너뜁니다.' -ForegroundColor Yellow
    } else {
        if (Test-Path $claudeMd) {
            Copy-Item $claudeMd "$claudeMd.bak" -Force
            Write-Host "기존 CLAUDE.md를 $claudeMd.bak 으로 백업했습니다."
        }
        if ($existing.Length -eq 0) { $prefix = "# 모든 세션 공통 규칙`n`n" }
        elseif ($existing.EndsWith("`n")) { $prefix = "`n" }
        else { $prefix = "`n`n" }
        [IO.File]::AppendAllText($claudeMd, $prefix + $snippet, (New-Object Text.UTF8Encoding $false))
        Write-Host "CLAUDE.md에 사용량 규칙을 추가했습니다: $claudeMd"
    }
}

Write-Host ''
Write-Host '완료. Claude 앱(또는 claude)을 다시 시작하면 적용됩니다. 새 세션에서 /usage-guard 로 확인하세요.' -ForegroundColor Green
