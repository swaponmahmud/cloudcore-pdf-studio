[CmdletBinding()]
param([Parameter(Mandatory)][string] $MsiPath)

$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $MsiPath).Path
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $installer, @($path, 0))

function Read-MsiRows([string] $Query, [int] $ColumnCount) {
    $view = $database.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $database, @($Query))
    try {
        $null = $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
        while ($row = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)) {
            $values = @(foreach ($column in 1..$ColumnCount) {
                $row.GetType().InvokeMember('StringData', 'GetProperty', $null, $row, $column)
            })
            ,$values
        }
    }
    finally {
        $null = $view.GetType().InvokeMember('Close', 'InvokeMethod', $null, $view, $null)
    }
}

# The script runs elevated and is installed under Program Files, outside the public app path.
$file = @(Read-MsiRows ('SELECT `Component_`, `FileName` FROM `File` WHERE `File` = ''StudioPrinterScript''') 2)
$directory = @(Read-MsiRows ('SELECT `Directory_` FROM `Component` WHERE `Component` = ''StudioPrinterSupport''') 1)
$feature = @(Read-MsiRows ('SELECT `Feature_` FROM `FeatureComponents` WHERE `Component_` = ''StudioPrinterSupport''') 1)
if ($file.Count -ne 1 -or $file[0][0] -cne 'StudioPrinterSupport' -or $file[0][1] -cnotmatch '(^|\|)PrinterQueue\.ps1$' -or
    $directory.Count -ne 1 -or $directory[0][0] -cne 'studioPrinterInstallerFolder' -or
    $feature.Count -ne 1 -or $feature[0][0] -cne 'MainFeature') {
    throw 'The built-in printer script is missing from the main MSI feature.'
}

$actions = @{}
foreach ($row in (Read-MsiRows 'SELECT `Action`, `Type`, `Source`, `Target` FROM `CustomAction`' 4)) {
    $actions[$row[0]] = @{ Type = [int] $row[1]; Source = $row[2]; Target = $row[3] }
}
$expectedScript = @{
    ConfigureStudioPrinter = 'Configure'
    RollbackConfigureStudioPrinter = 'RollbackConfigure'
    RemoveStudioPrinter = 'Remove'
    RollbackRemoveStudioPrinter = 'RollbackRemove'
}
foreach ($actionName in $expectedScript.Keys) {
    $action = $actions[$actionName]
    $setter = $actions["Set$actionName"]
    $expectedArguments = '"[#StudioPrinterScript]" ' + $expectedScript[$actionName] + ' "[ProductCode]"'
    $expectedType = if ($actionName.StartsWith('Rollback')) { 3393 } else { 3137 }
    if ($null -eq $action -or $action.Type -ne $expectedType -or $action.Target -cne 'WixQuietExec' -or
        $null -eq $setter -or $setter.Type -ne 51 -or $setter.Source -cne $actionName -or
        -not $setter.Target.StartsWith('"[System64Folder]WindowsPowerShell\v1.0\powershell.exe" ') -or
        -not $setter.Target.EndsWith($expectedArguments, [StringComparison]::Ordinal)) {
        throw "The compiled $actionName action or its quoted arguments are incorrect."
    }
}
if ($actions['ClearStudioPrinterJournal'].Type -ne 3649) {
    throw 'Printer queue journal cleanup must be a commit action.'
}

$sequence = @{}
foreach ($row in (Read-MsiRows 'SELECT `Action`, `Condition`, `Sequence` FROM `InstallExecuteSequence`' 3)) {
    $sequence[$row[0]] = @{ Condition = $row[1]; Number = [int] $row[2] }
}
$installCondition = 'NOT REMOVE AND (NOT Installed OR REINSTALL)'
$removeCondition = 'REMOVE = "ALL" AND NOT UPGRADINGPRODUCTCODE'
if ($sequence.RollbackConfigureStudioPrinter.Number -le $sequence.InstallFiles.Number -or
    $sequence.ConfigureStudioPrinter.Number -le $sequence.RollbackConfigureStudioPrinter.Number -or
    $sequence.RollbackRemoveStudioPrinter.Number -le $sequence.InstallInitialize.Number -or
    $sequence.RemoveStudioPrinter.Number -le $sequence.RollbackRemoveStudioPrinter.Number -or
    $sequence.RemoveStudioPrinter.Number -ge $sequence.RemoveFiles.Number -or
    $sequence.ClearStudioPrinterJournal.Number -ge $sequence.InstallFinalize.Number -or
    $sequence.ConfigureStudioPrinter.Condition -cne $installCondition -or
    $sequence.RollbackConfigureStudioPrinter.Condition -cne $installCondition -or
    $sequence.RemoveStudioPrinter.Condition -cne $removeCondition -or
    $sequence.RollbackRemoveStudioPrinter.Condition -cne $removeCondition) {
    throw 'The printer install, rollback or removal sequence is incorrect.'
}

Write-Output 'Verified the built-in printer payload and installer lifecycle.'
