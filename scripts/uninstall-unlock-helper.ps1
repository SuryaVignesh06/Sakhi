<#
  uninstall-unlock-helper.ps1  —  removes the Sakhi remote-unlock service.
  Run as administrator (right-click -> Run with PowerShell).
#>
$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
         ).IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)
if (-not $admin) {
  Start-Process powershell "-ExecutionPolicy Bypass -File `"$PSCommandPath`"" -Verb RunAs
  return
}
$svc = 'SakhiUnlock'
if (Get-Service $svc -ErrorAction SilentlyContinue) {
  & sc.exe stop   $svc | Out-Null
  & sc.exe delete $svc | Out-Null
  Write-Host "Removed the $svc service." -ForegroundColor Green
} else {
  Write-Host "The $svc service is not installed."
}
Remove-Item (Join-Path $env:ProgramData 'Sakhi\SakhiUnlock.exe') -ErrorAction SilentlyContinue
