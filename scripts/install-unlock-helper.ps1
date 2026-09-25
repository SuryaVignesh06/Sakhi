<#
  install-unlock-helper.ps1  —  one-time setup for Sakhi remote unlock.

  Remote unlock types your sign-in password into the Windows lock screen from
  your phone. Windows only lets a program with SYSTEM rights reach the lock
  screen (the "secure desktop"), so this installs a tiny local service that does
  exactly that and nothing else. See scripts/unlock-helper/SakhiUnlock.cs.

  RUN AS ADMINISTRATOR:
    Right-click this file  ->  Run with PowerShell   (accept the admin prompt)
  or from an elevated PowerShell:
    powershell -ExecutionPolicy Bypass -File scripts\install-unlock-helper.ps1

  Smart App Control (Windows Security -> App & browser control) blocks unsigned
  programs from running as a service. If it is ON, this helper will not start
  until you turn it off — the same limitation that slows screen mirroring.

  To remove it later:  scripts\uninstall-unlock-helper.ps1
#>

$ErrorActionPreference = 'Stop'

# Re-launch elevated if we are not already admin.
$admin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
         ).IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)
if (-not $admin) {
  Write-Host "Requesting administrator rights..."
  Start-Process powershell "-ExecutionPolicy Bypass -File `"$PSCommandPath`"" -Verb RunAs
  return
}

$here    = Split-Path -Parent $MyInvocation.MyCommand.Path
$src     = Join-Path $here 'unlock-helper\SakhiUnlock.cs'
$cppSrc  = Join-Path $here 'unlock-helper\SakhiInject.cpp'
$destDir = Join-Path $env:ProgramData 'Sakhi'
$exe     = Join-Path $destDir 'SakhiUnlock.exe'
$injExe  = Join-Path $destDir 'SakhiInject.exe'
$svc     = 'SakhiUnlock'

if (-not (Test-Path $src)) { throw "Cannot find $src" }
New-Item -ItemType Directory -Force -Path $destDir | Out-Null

# Compile with the .NET Framework C# compiler that ships in every Windows.
$csc = Get-ChildItem 'C:\Windows\Microsoft.NET\Framework64\v4*\csc.exe' -ErrorAction SilentlyContinue |
       Sort-Object FullName -Descending | Select-Object -First 1
if (-not $csc) {
  $csc = Get-ChildItem 'C:\Windows\Microsoft.NET\Framework\v4*\csc.exe' -ErrorAction SilentlyContinue |
         Sort-Object FullName -Descending | Select-Object -First 1
}
if (-not $csc) { throw "No C# compiler (csc.exe) found under C:\Windows\Microsoft.NET." }

# The running service holds the exe open, so it goes first; it is recreated below.
if (Get-Service $svc -ErrorAction SilentlyContinue) {
  Write-Host "Stopping the existing service..."
  & sc.exe stop   $svc | Out-Null
  & sc.exe delete $svc | Out-Null
  Start-Sleep -Seconds 2
}

Write-Host "Compiling the unlock service..."
# UI Automation is reached through the native COM API (no reference assembly
# needed), so the only extra reference is the service framework.
& $csc.FullName -nologo -optimize -target:exe "-out:$exe" -reference:System.ServiceProcess.dll $src
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $exe)) { throw "Compile failed." }

# The NATIVE inject stub is what actually types into the lock screen — a managed
# process cannot load on the secure desktop, so the service launches this
# instead. It needs a C++ compiler (MinGW g++). Without it, remote unlock cannot
# work, so this is a hard requirement, not a nicety.
$gpp = (Get-Command g++ -ErrorAction SilentlyContinue).Source
if (-not $gpp) {
  foreach ($p in @('C:\MinGW\bin\g++.exe', 'C:\msys64\mingw64\bin\g++.exe', 'C:\mingw64\bin\g++.exe', 'C:\ProgramData\mingw64\mingw64\bin\g++.exe')) {
    if (Test-Path $p) { $gpp = $p; break }
  }
}
if (-not $gpp) {
  Write-Warning "No C++ compiler (g++/MinGW) found. The native inject stub is REQUIRED for remote unlock."
  Write-Warning "Install MinGW or MSYS2 (so g++ is available) and run this script again."
} elseif (Test-Path $cppSrc) {
  Write-Host "Compiling the native inject stub..."
  # g++ writes warnings to stderr; with -ErrorActionPreference Stop that would
  # abort the whole install, so this call is isolated and never fatal. -w
  # silences the warnings outright.
  $prevEAP = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $gpp $cppSrc -o $injExe -lole32 -loleaut32 -luser32 -std=c++11 -static -O2 -s -w 2>&1 | ForEach-Object { "  $_" } } catch { Write-Warning "g++ error: $_" }
  $ErrorActionPreference = $prevEAP
  if (Test-Path $injExe) { Write-Host "Native inject stub compiled." }
  else { Write-Warning "The native inject stub failed to compile; remote unlock will not work until it does." }
}

# Runs as LocalSystem so it can reach the lock screen.


# binPath must quote the exe and pass --service. Note the space after '='.
& sc.exe create $svc binPath= "`"$exe`" --service" start= auto obj= LocalSystem DisplayName= "Sakhi Remote Unlock" | Out-Null
& sc.exe description $svc "Lets a paired Sakhi device unlock this computer by typing the sign-in password. Local only." | Out-Null
& sc.exe start $svc | Out-Null

$state = (Get-Service $svc).Status
Write-Host ""
if ($state -eq 'Running') {
  Write-Host "Done. Sakhi remote unlock is installed and running." -ForegroundColor Green
  Write-Host "You can now unlock this computer from your phone."
} else {
  Write-Warning "The service was installed but is '$state', not Running."
  Write-Warning "If Smart App Control is ON, turn it off (Windows Security -> App & browser control) and run this again."
}
