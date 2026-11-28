param(
  [ValidateSet('status','apply','restore','taskbar')][string]$Action = 'status',
  [ValidateSet('dark','light')][string]$Mode = 'dark',
  [ValidateSet('on','off')][string]$Transparency = 'on',
  [Parameter(Mandatory=$true)][string]$BackupPath
)
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
$names = @('EnableTransparency','AppsUseLightTheme','SystemUsesLightTheme')
$configPath = Join-Path $env:LOCALAPPDATA 'Packages\28017CharlesMilette.TranslucentTB_v826wp6bftszj\RoamingState\settings.json'
function Read-Colors {
  $values = @{}
  foreach ($name in $names) { $values[$name] = Get-ItemPropertyValue -LiteralPath $key -Name $name -ErrorAction SilentlyContinue }
  return $values
}
function Save-Baseline {
  if (Test-Path -LiteralPath $BackupPath) { return }
  $backup = @{ registry = (Read-Colors); taskbar = $null; taskbarCaptured = $false }
  $backup | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $BackupPath -Encoding UTF8
}
function Notify-Colors {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SakhiAppearanceNotify {
 [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,UIntPtr w,string l,uint f,uint t,out UIntPtr r);
}
'@
  $result = [UIntPtr]::Zero
  [void][SakhiAppearanceNotify]::SendMessageTimeout([IntPtr]0xffff,0x1a,[UIntPtr]::Zero,'ImmersiveColorSet',2,1000,[ref]$result)
}
$package = $null
try { $package = Get-AppxPackage -Name '28017CharlesMilette.TranslucentTB' -ErrorAction Stop | Select-Object -First 1 } catch { }
if ($Action -eq 'apply') {
  Save-Baseline
  New-Item -Path $key -Force | Out-Null
  $light = [int]($Mode -eq 'light')
  New-ItemProperty -LiteralPath $key -Name 'EnableTransparency' -Value ([int]($Transparency -eq 'on')) -PropertyType DWord -Force | Out-Null
  foreach ($name in @('AppsUseLightTheme','SystemUsesLightTheme')) { New-ItemProperty -LiteralPath $key -Name $name -Value $light -PropertyType DWord -Force | Out-Null }
  Notify-Colors
}
if ($Action -eq 'taskbar') {
  if (!$package) { throw 'Install TranslucentTB from the Microsoft Store, open it once, then try again.' }
  Save-Baseline
  $backup = Get-Content -Raw -LiteralPath $BackupPath | ConvertFrom-Json
  if (!$backup.taskbarCaptured) {
    $backup.taskbar = if (Test-Path -LiteralPath $configPath) { [System.IO.File]::ReadAllText($configPath) } else { $null }
    $backup.taskbarCaptured = $true
    $backup | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $BackupPath -Encoding UTF8
  }
  # Preserve unrelated preferences and application-specific rules.
  $config = if (Test-Path -LiteralPath $configPath) { Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json } else { [pscustomobject]@{} }
  foreach ($name in @('desktop_appearance','visible_window_appearance','maximized_window_appearance')) {
    $appearance = $config.$name
    if (!$appearance) { $appearance = [pscustomobject]@{} }
    $appearance | Add-Member -NotePropertyName accent -NotePropertyValue 'acrylic' -Force
    $appearance | Add-Member -NotePropertyName color -NotePropertyValue '#10203660' -Force
    $appearance | Add-Member -NotePropertyName show_line -NotePropertyValue $false -Force
    if ($name -ne 'desktop_appearance') { $appearance | Add-Member -NotePropertyName enabled -NotePropertyValue $true -Force }
    $config | Add-Member -NotePropertyName $name -NotePropertyValue $appearance -Force
  }
  New-Item -ItemType Directory -Path (Split-Path -Parent $configPath) -Force | Out-Null
  $config | ConvertTo-Json -Depth 40 | Set-Content -LiteralPath $configPath -Encoding UTF8
  $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
  $appId = @($manifest.Package.Applications.Application)[0].Id
  Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\' + $package.PackageFamilyName + '!' + $appId) -WindowStyle Hidden
}
if ($Action -eq 'restore' -and (Test-Path -LiteralPath $BackupPath)) {
  $backup = Get-Content -Raw -LiteralPath $BackupPath | ConvertFrom-Json
  foreach ($name in $names) {
    $value = $backup.registry.$name
    if ($null -eq $value) { Remove-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue }
    else { New-ItemProperty -LiteralPath $key -Name $name -Value ([int]$value) -PropertyType DWord -Force | Out-Null }
  }
  if ($backup.taskbarCaptured) {
    if ($null -eq $backup.taskbar) { if (Test-Path -LiteralPath $configPath) { Remove-Item -LiteralPath $configPath } }
    else { Set-Content -LiteralPath $configPath -Value $backup.taskbar -Encoding UTF8 }
  }
  Notify-Colors
  Remove-Item -LiteralPath $BackupPath
}
$colors = Read-Colors
@{ supported=$true; mode=$(if ($colors.SystemUsesLightTheme -eq 1) {'light'} else {'dark'}); transparency=($colors.EnableTransparency -eq 1); canRestore=(Test-Path -LiteralPath $BackupPath); taskbarInstalled=[bool]$package } | ConvertTo-Json -Compress
