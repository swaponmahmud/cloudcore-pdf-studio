[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('Configure', 'Remove', 'RollbackConfigure', 'RollbackRemove')]
    [string] $Action,
    [Parameter(Mandatory, Position = 1)]
    [guid] $ProductCode
)

$ErrorActionPreference = 'Stop'
$queueName = 'CloudCore PDF Printer'
$driverName = 'Microsoft Print To PDF'
$portName = 'PORTPROMPT:'
$featureName = 'Printing-PrintToPDFServices-Features'
$legacyPrefix = 'Managed by CloudCoreSoft CloudCorePdfPrinter Setup '
$studioOwner = 'Managed by CloudCoreSoft CloudCorePdfStudio Setup'
$legacyProductPattern = '\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}'
$legacyOwnerPattern = '^' + [regex]::Escape($legacyPrefix) + '(' + $legacyProductPattern + ')$'
$studioOwnerPattern = '^' + [regex]::Escape($studioOwner) + '(?:; (' + $legacyProductPattern + '))?$'
$journalKey = 'HKLM:\SOFTWARE\CloudCoreSoft\CloudCorePdfStudio\PrinterSetup\' + $ProductCode.ToString('B')

function Find-Queue {
    Get-Printer -Full | Where-Object Name -eq $queueName
}

function Test-QueueDriver($Queue) {
    $null -ne $Queue -and $Queue.DriverName -eq $driverName -and $Queue.PortName -eq $portName
}

function Add-PdfQueue([string] $Comment) {
    Add-Printer -Name $queueName -DriverName $driverName -PortName $portName -Comment $Comment
    $created = Find-Queue
    if (-not (Test-QueueDriver $created) -or $created.Comment -cne $Comment) {
        throw "Windows did not register the '$queueName' print queue."
    }
}

function Install-PdfDriver {
    if (Get-PrinterDriver | Where-Object Name -eq $driverName) {
        return
    }

    Import-Module (Join-Path $PSHOME 'Modules\Dism\Dism.psd1')
    $feature = Get-WindowsOptionalFeature -Online -FeatureName $featureName
    if ([string] $feature.State -match 'Pending$') {
        throw 'Restart Windows to finish configuring Microsoft Print to PDF, then run Setup again.'
    }
    if ($feature.State -ne 'Enabled') {
        $enabled = Enable-WindowsOptionalFeature -Online -FeatureName $featureName -All -NoRestart
        if ($enabled.RestartNeeded) {
            throw 'Restart Windows to finish enabling Microsoft Print to PDF, then run Setup again.'
        }
    }
    if (-not (Get-PrinterDriver | Where-Object Name -eq $driverName)) {
        Add-PrinterDriver -Name $driverName
    }
}

function Clear-Journal {
    if (Test-Path -LiteralPath $journalKey) {
        Remove-Item -LiteralPath $journalKey
    }
}

function Write-Journal([hashtable] $Entry) {
    $null = New-Item -Path $journalKey -Force
    $serialized = ConvertTo-Json -InputObject $Entry -Compress
    $null = New-ItemProperty -LiteralPath $journalKey -Name Pending -PropertyType String -Value $serialized -Force
}

function Undo-QueueChange($Queue, [string] $Operation) {
    if (-not (Test-Path -LiteralPath $journalKey)) {
        return
    }
    $serialized = Get-ItemPropertyValue -LiteralPath $journalKey -Name Pending
    $entry = ConvertFrom-Json -InputObject $serialized
    if ($entry.operation -ne $Operation) {
        return
    }

    switch ($entry.change) {
        'Create' {
            if ((Test-QueueDriver $Queue) -and $Queue.Comment -ceq $entry.after) {
                Remove-Printer -InputObject $Queue
            }
        }
        'Remove' {
            if (-not $Queue) {
                Add-PdfQueue $entry.before
            }
        }
        'Comment' {
            if ((Test-QueueDriver $Queue) -and $Queue.Comment -ceq $entry.after) {
                Set-Printer -InputObject $Queue -Comment $entry.before
            }
        }
    }
    Clear-Journal
}

function Configure-Queue($Queue) {
    if ($Queue) {
        if (-not (Test-QueueDriver $Queue)) {
            throw "A different printer named '$queueName' is already present. Rename that printer in Windows, then run Setup again."
        }
        if ($Queue.Comment -cmatch $legacyOwnerPattern) {
            $newComment = "$studioOwner; $($Matches[1])"
            Write-Journal @{ operation = 'Configure'; change = 'Comment'; before = $Queue.Comment; after = $newComment }
            Set-Printer -InputObject $Queue -Comment $newComment
            Write-Output "Transferred the existing '$queueName' queue to PDF Studio."
        }
        return
    }

    Install-PdfDriver
    if (-not (Get-PrinterPort | Where-Object Name -eq $portName)) {
        Add-PrinterPort -Name $portName
    }
    Write-Journal @{ operation = 'Configure'; change = 'Create'; after = $studioOwner }
    Add-PdfQueue $studioOwner
    Write-Output "Registered '$queueName' using '$driverName'."
}

function Remove-OwnedQueue($Queue) {
    if (-not (Test-QueueDriver $Queue) -or $Queue.Comment -cnotmatch $studioOwnerPattern) {
        return
    }

    $legacyProduct = $Matches[1]
    if ($legacyProduct) {
        $legacyRegistration = Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$legacyProduct" -ErrorAction SilentlyContinue
        if ($legacyRegistration.DisplayName -eq $queueName -and $legacyRegistration.WindowsInstaller -eq 1) {
            $newComment = $legacyPrefix + $legacyProduct
            Write-Journal @{ operation = 'Remove'; change = 'Comment'; before = $Queue.Comment; after = $newComment }
            Set-Printer -InputObject $Queue -Comment $newComment
            Write-Output "Returned the '$queueName' queue to the standalone Printer installation."
            return
        }
    }

    Write-Journal @{ operation = 'Remove'; change = 'Remove'; before = $Queue.Comment }
    Remove-Printer -InputObject $Queue
    Write-Output "Removed the Studio-owned '$queueName' queue."
}

try {
    Import-Module (Join-Path $PSHOME 'Modules\PrintManagement\PrintManagement.psd1')
    if ($Action -in 'Configure', 'Remove') {
        Clear-Journal
    }
    $existing = Find-Queue
    switch ($Action) {
        'Configure' { Configure-Queue $existing }
        'Remove' { Remove-OwnedQueue $existing }
        'RollbackConfigure' { Undo-QueueChange $existing 'Configure' }
        'RollbackRemove' { Undo-QueueChange $existing 'Remove' }
    }
}
catch {
    $message = $_.Exception.Message
    if ($Action -eq 'Configure') {
        try {
            Undo-QueueChange (Find-Queue) 'Configure'
        }
        catch {
            Write-Warning "Could not undo the printer queue change. $($_.Exception.Message)"
        }
    }
    Write-Error "CloudCore PDF Printer queue setup failed. Check that Print Spooler and Microsoft Print to PDF are available, then retry. $message" -ErrorAction Continue
    exit 1
}
