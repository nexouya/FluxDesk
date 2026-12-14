# Observe the test app's notification entry only; the operator makes all clicks.
param(
  [Parameter(Mandatory=$true)][ValidateSet('Icon','Menu')][string]$Mode,
  [Parameter(Mandatory=$true)][int]$AppProcess
)
$ErrorActionPreference = 'Stop'
if ($env:FLUX_DISPOSABLE_WINDOWS -ne '1') { throw 'Use a disposable Windows desktop.' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$scope = [System.Windows.Automation.TreeScope]
$ae = [System.Windows.Automation.AutomationElement]
$all = [System.Windows.Automation.Condition]::TrueCondition
$limit = [DateTime]::UtcNow.AddSeconds(55)
$process = Get-Process -Id $AppProcess
while ([DateTime]::UtcNow -lt $limit) {
  if ($process.HasExited) {throw 'Application exited before observing notification area.'}
  try {
    if ($Mode -eq 'Icon') {
      foreach ($tray in @('Shell_TrayWnd','NotifyIconOverflowWindow','TopLevelWindowForOverflowXamlIsland')) {
        $filter = [System.Windows.Automation.PropertyCondition]::new($ae::ClassNameProperty,$tray)
        $element = $root.FindFirst($scope::Children,$filter)
        if ($null -eq $element) {continue}
        foreach ($item in $element.FindAll($scope::Descendants,$all)) {
          $i=$item.Current
          if (-not $i.IsOffscreen -and $i.Name -match '^FluxDesk\s' -and
              $i.BoundingRectangle.Width -gt 0 -and
              ($i.ControlType.ProgrammaticName -eq 'ControlType.Button' -or
               $i.ClassName -match 'NotifyIcon|TrayIcon|SystemTray')) {
            Write-Output 'PASS visible FluxDesk notification item'
            exit 0
          }
        }
      }
    } else {
      $owned=[System.Windows.Automation.PropertyCondition]::new($ae::ProcessIdProperty,$AppProcess)
      foreach ($window in $root.FindAll($scope::Children,$owned)) {
        $c=$window.Current
        if ($c.IsOffscreen -or ($c.ClassName -ne '#32768' -and
            $c.ControlType.ProgrammaticName -ne 'ControlType.Menu')) {continue}
        $names=@(foreach ($item in $window.FindAll($scope::Descendants,$all)) {
          $i=$item.Current
          if ($i.IsEnabled -and -not $i.IsOffscreen) {$i.Name.Replace('&','').Trim()}
        })
        if ($names -contains 'Show FluxDesk' -and $names -contains 'Hide FluxDesk' -and
            $names -contains 'Exit FluxDesk') {
          Write-Output 'PASS Show/Hide/Exit in the native FluxDesk menu'
          exit 0
        }
      }
    }
  } catch [System.Windows.Automation.ElementNotAvailableException] {
    # Explorer can recreate the overflow flyout between UIA reads.
  }
  Start-Sleep -Milliseconds 250
}
throw "Windows UI Automation could not verify the FluxDesk $Mode within 55 seconds."
