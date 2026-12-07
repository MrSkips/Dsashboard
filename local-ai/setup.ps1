# Sets up the WIT Dashboard AI gateway on this computer (Windows).
#  1. Starts the gateway now and at every sign-in (hidden, no console window).
#  2. If Tailscale is installed and signed in, publishes the gateway privately to
#     your own devices at https://<this-pc>.<tailnet>.ts.net
#  3. Prints the pairing link to open on each device.
# Safe to run again. Remove with: .\setup.ps1 -Remove
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$taskName = 'WIT Dashboard AI gateway'
$gateway = Join-Path $PSScriptRoot 'gateway.mjs'
$node = (Get-Command node -ErrorAction Stop).Source

if($Remove){
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*gateway.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  $ts = Get-Command tailscale -ErrorAction SilentlyContinue
  if($ts){ & $ts.Source serve --https=443 off 2>$null }
  Write-Output 'Gateway removed.'
  return
}

# conhost --headless keeps the gateway running without a visible window.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$gateway`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'Lets the WIT Dashboard on your devices use this PC''s Ollama models.' -Force | Out-Null

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*gateway.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 2
try { $health = Invoke-RestMethod http://127.0.0.1:11435/health -TimeoutSec 5; Write-Output "Gateway running: $($health.ok)" }
catch { Write-Output "Gateway did not answer yet. Log: $env:APPDATA\wit-ai-gateway\gateway.log" }

$ts = Get-Command tailscale -ErrorAction SilentlyContinue
if(-not $ts){ $ts = Get-Item 'C:\Program Files\Tailscale\tailscale.exe' -ErrorAction SilentlyContinue }
if($ts){
  $tsPath = if($ts.Source){ $ts.Source } else { $ts.FullName }
  $status = & $tsPath status --json | ConvertFrom-Json
  if($status.BackendState -eq 'Running'){
    & $tsPath serve --bg --https=443 http://127.0.0.1:11435 | Out-Null
    $url = 'https://' + $status.Self.DNSName.TrimEnd('.')
    & $node $gateway --url $url
    return
  }
  Write-Output 'Tailscale is installed but not signed in. Sign in, then run this script again.'
} else {
  Write-Output 'Tailscale is not installed, so only this PC can use the gateway for now.'
}
& $node $gateway --pair
