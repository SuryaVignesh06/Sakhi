# Isolated native snapshot regression. Uses in-memory UIA-shaped objects;
# never inspects the desktop or invokes native screen/input methods.
$ErrorActionPreference = 'Stop'
$taskSourcePath = Join-Path $PSScriptRoot '..\server\src\tools\screenForm.ps1'
$taskSource = Get-Content -LiteralPath $taskSourcePath -Raw
$taskTokens = $null; $taskErrors = $null
$taskAst = [Management.Automation.Language.Parser]::ParseFile($taskSourcePath, [ref]$taskTokens, [ref]$taskErrors)
if ($taskErrors.Count) { throw ($taskErrors | Out-String) }
$taskPrefixEnd = $taskSource.IndexOf('[SakhiFormWindow]::EnableDpi()')
if ($taskPrefixEnd -lt 0) { throw 'Compilation boundary missing' }
Invoke-Expression $taskSource.Substring(0, $taskPrefixEnd)
$taskControlFunction = $taskAst.Find({ param($ast) $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq 'Control-Data' }, $true)
if (-not $taskControlFunction) { throw 'Control-Data is missing' }
Invoke-Expression $taskControlFunction.Extent.Text

$snapshotMode = $true
$p = @{ action = 'select' }
function Element-Info($e) { return $e.Info }
function Element-Parent($e) { return $e.Parent }
function Control-Key($e) { return $e.Id }
function Control-Context($e) { return 'Preferred Programming Languages' }
function Valid-Rect($rect) { return $rect.Width -gt 0 -and $rect.Height -gt 0 }
function Visible-Element($e) { return $true }
function Pattern-Info($pattern) { return $pattern }
function Element-Pattern($e, $kind) {
 if ($kind -eq [Windows.Automation.TogglePattern]::Pattern -and $e.Info.ControlType -eq [Windows.Automation.ControlType]::CheckBox) {
  return [pscustomobject]@{ ToggleState = $(if ($e.Checked) { [Windows.Automation.ToggleState]::On } else { [Windows.Automation.ToggleState]::Off }) }
 }
 return $null
}
function New-ChoiceFixture([string]$id, [string]$name, $kind, [bool]$checked) {
 $fixture = [pscustomobject]@{ Id = $id; Parent = $null; Checked = $checked; Children = @(); Info = [pscustomobject]@{
   Name = $name; ControlType = $kind; IsPassword = $false; IsEnabled = $true; BoundingRectangle = [Windows.Rect]::new(20, 20, 100, 30)
 } }
 $fixture | Add-Member -MemberType ScriptMethod -Name FindAll -Value {
  param($scope, $condition)
  if ($scope -ne [Windows.Automation.TreeScope]::Descendants) { throw 'Wrong scope' }
  $types = @($condition.GetConditions() | ForEach-Object { $_.Value })
  if ($types -notcontains [Windows.Automation.ControlType]::CheckBox.Id -or $types -notcontains [Windows.Automation.ControlType]::RadioButton.Id) {
   throw 'Native list inventory omitted actual choice types'
  }
  return $this.Children
 }
 return $fixture
}
$taskGroup = New-ChoiceFixture 'languages' 'Preferred Programming Languages' ([Windows.Automation.ControlType]::List) $false
$taskCpp = New-ChoiceFixture 'cpp' 'C++' ([Windows.Automation.ControlType]::CheckBox) $true
$taskPython = New-ChoiceFixture 'python' 'Python' ([Windows.Automation.ControlType]::CheckBox) $false
$taskCpp.Parent = $taskGroup; $taskPython.Parent = $taskGroup
$taskGroup.Children = @($taskCpp, $taskPython)
$taskResult = Control-Data $taskGroup
if (-not $taskResult.choiceGroup -or $taskResult.selectionSupported -ne $false -or -not $taskResult.multiple) { throw 'Question list incorrectly advertised native selection/multiplicity' }
if (($taskResult.optionIds -join ',') -ne 'cpp,python') { throw 'Missing child control IDs' }
if ($taskResult.options[0].selected -ne $true -or $taskResult.options[1].selected -ne $false) { throw 'Incorrect actual checkbox states' }
$taskChild = Control-Data $taskCpp
if ($taskChild.parentId -ne 'languages' -or $taskChild.checked -ne $true) { throw 'Incorrect child membership/state' }
$taskOuter = New-ChoiceFixture 'outer' 'All questions' ([Windows.Automation.ControlType]::List) $false
$taskOuter.Children = @($taskGroup, $taskCpp, $taskPython)
$taskOuterResult = Control-Data $taskOuter
if ($taskOuterResult.choiceGroup -or $taskOuterResult.optionIds.Count) { throw 'Outer list flattened a separate question group' }
if (-not $taskOuterResult.readOnly) { throw 'Structural outer list advertised itself as another unanswered question' }
# Validate cache/property constructors without touching an AutomationElement.
$taskCache = New-Object Windows.Automation.CacheRequest
$taskCache.Add([Windows.Automation.SelectionPattern]::Pattern)
$taskCache.Add([Windows.Automation.SelectionPattern]::CanSelectMultipleProperty)
Write-Output 'Native script parsed/compiled and real Control-Data passed isolated checkbox-group fixtures. No desktop observation or input executed.'
