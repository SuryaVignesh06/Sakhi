$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..\.test-temp\appearance-fixture'
New-Item -ItemType Directory -Path $root -Force | Out-Null
$env:LOCALAPPDATA = $root
$backupPath = Join-Path $root 'baseline.json'
if (Test-Path -LiteralPath $backupPath) { Remove-Item -LiteralPath $backupPath }
$global:fixtureColors = @{ EnableTransparency = 0; AppsUseLightTheme = 1; SystemUsesLightTheme = $null }
function Get-ItemPropertyValue { param($LiteralPath,$Name,$ErrorAction) return $global:fixtureColors[$Name] }
function New-ItemProperty { param($LiteralPath,$Name,$Value,$PropertyType,[switch]$Force) $global:fixtureColors[$Name] = $Value }
function Remove-ItemProperty { param($LiteralPath,$Name,$ErrorAction) $global:fixtureColors[$Name] = $null }
function New-Item { param($Path,$ItemType,[switch]$Force) if ($Path -notlike 'HKCU:*') { Microsoft.PowerShell.Management\New-Item -Path $Path -ItemType $ItemType -Force:$Force } }
function Get-AppxPackage { param($Name,$ErrorAction) return [pscustomobject]@{ PackageFullName='fixture'; PackageFamilyName='fixture' } }
function Get-AppxPackageManifest { param($Package) return [pscustomobject]@{ Package=@{ Applications=@{ Application=@([pscustomobject]@{Id='App'}) } } } }
function Start-Process { param($FilePath,$ArgumentList,$WindowStyle) }
$source = (Get-Content -Raw (Join-Path $PSScriptRoot '..\electron\windowsAppearance.ps1')).Replace('  Notify-Colors','  # No desktop notification in this fixture')
$script = [scriptblock]::Create($source)
function Run($action,$mode='dark',$transparency='on') { Write-Host ('Checking ' + $action); & $script -Action $action -Mode $mode -Transparency $transparency -BackupPath $backupPath | ConvertFrom-Json }
function Check($condition,$message) { if (!$condition) { throw $message } }
$status = Run 'apply'
Check ($status.mode -eq 'dark' -and $status.transparency -and $status.canRestore) 'Apply failed'
$null = Run 'apply' 'light' 'off'
$status = Run 'restore'
Check ($global:fixtureColors.EnableTransparency -eq 0 -and $global:fixtureColors.AppsUseLightTheme -eq 1 -and $null -eq $global:fixtureColors.SystemUsesLightTheme) 'Original/missing registry values were not restored'
Check (!$status.canRestore) 'Restore did not clear the baseline'
$config = Join-Path $root 'Packages\28017CharlesMilette.TranslucentTB_v826wp6bftszj\RoamingState\settings.json'
New-Item -ItemType Directory -Path (Split-Path -Parent $config) -Force | Out-Null
$original = '{"language":"en-US","desktop_appearance":{"accent":"normal"},"visible_window_appearance":{"rules":{"process_name":{"test.exe":{"accent":"opaque"}}}}}'
Set-Content -LiteralPath $config -Value $original
$null = Run 'taskbar'
$saved = Get-Content -Raw -LiteralPath $config | ConvertFrom-Json
Check ($saved.desktop_appearance.accent -eq 'acrylic') 'Taskbar preset failed'
Check ($saved.language -eq 'en-US' -and $saved.visible_window_appearance.rules.process_name.'test.exe'.accent -eq 'opaque') 'Unrelated taskbar preferences were lost'
$null = Run 'restore'
Check ((Get-Content -Raw -LiteralPath $config).Trim() -eq $original) 'Original taskbar configuration was not restored'
Write-Output 'PASS: apply/restore, repeated changes preserve baseline, missing values, acrylic preset and unrelated taskbar preferences. All registry and launch operations mocked.'

