[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release')]
    [string] $Configuration = 'Release',
    [ValidateSet('Online', 'Lite', 'Full')]
    [string] $Edition = 'Online',
    [string] $OutputPath,
    [string] $WebView2Installer,
    [string[]] $PackageSource
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = $PSScriptRoot
$parentRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git')) -and
    -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.sdk\dotnet.exe')) -and
    (Test-Path -LiteralPath (Join-Path $parentRoot '.sdk\dotnet.exe'))) {
    $repositoryRoot = $parentRoot
}
$project = Join-Path $PSScriptRoot 'CloudCorePdfStudio.csproj'
$artifacts = Join-Path $repositoryRoot 'artifacts\cloudcore-pdf-studio'
$localSdk = Join-Path $repositoryRoot '.sdk\dotnet.exe'
$localPackages = Join-Path $repositoryRoot '.sdk\packages'
$dotnet = if (Test-Path -LiteralPath $localSdk) {
    $localSdk
} else {
    Get-Command dotnet.exe -CommandType Application | Select-Object -First 1 -ExpandProperty Source
}
[xml]$appMetadata = Get-Content -LiteralPath $project -Raw
$version = $appMetadata.Project.PropertyGroup.Version
$publisher = $appMetadata.Project.PropertyGroup.Company
if ($publisher -cne 'CloudCoreSoft' -or $appMetadata.Project.PropertyGroup.Authors -cne $publisher) {
    throw 'Application Company and Authors must both match the CloudCoreSoft publisher.'
}
switch ($Edition) {
    'Online' { $Edition = 'Online'; $setupLabel = 'Setup' }
    'Lite' { $Edition = 'Lite'; $setupLabel = 'Lite' }
    'Full' { $Edition = 'Full'; $setupLabel = 'Full-Offline' }
}
$setupName = "CloudCore-PDF-Studio-$setupLabel-$version-win-x64.exe"
$msiName = "CloudCore-PDF-Studio-$version-win-x64.msi"

$requiredFiles = @(
    'Assets\CloudCorePdfStudio.ico',
    'Assets\CloudCorePdfStudio.png',
    'Web\index.html',
    'Web\styles.css',
    'Web\app.js',
    'Web\reader.js',
    'Web\brand-icon.png',
    'Web\vendor\pdf.min.mjs',
    'Web\vendor\pdf.worker.min.mjs',
    'Web\vendor\pdf-lib.esm.js',
    'Web\fonts\NotoSansBengali-Variable.ttf'
)
foreach ($relativePath in $requiredFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $relativePath) -PathType Leaf)) {
        throw "Required application file is missing: $relativePath. For web dependencies, run pnpm install and pnpm run vendor."
    }
}

New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
$stage = Join-Path $artifacts ('installer-build\' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$publish = Join-Path $stage 'publish'
$msiOutput = Join-Path $stage 'msi'
$setupOutput = Join-Path $stage 'setup'

function Invoke-DotNet([string[]]$Arguments) {
    & $dotnet @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "dotnet $($Arguments[0]) failed with exit code $LASTEXITCODE."
    }
}

function Get-BuiltFile([string]$Directory, [string]$Name) {
    $files = @(Get-ChildItem -LiteralPath $Directory -Filter $Name -File -Recurse)
    if ($files.Count -ne 1) {
        throw "Expected exactly one $Name in $Directory."
    }
    return $files[0].FullName
}

function Assert-PackagedPublisher([string]$Application, [string]$Msi, [string]$Setup) {
    foreach ($path in $Application, $Setup) {
        if ((Get-Item -LiteralPath $path).VersionInfo.CompanyName -cne $publisher) {
            throw "Executable publisher must be $publisher in $path"
        }
    }

    $installer = New-Object -ComObject WindowsInstaller.Installer
    $database = $installer.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $installer, @($Msi, 0))
    $query = "SELECT Value FROM Property WHERE Property = 'Manufacturer'"
    $view = $database.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $database, @($query))
    try {
        $null = $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
        $record = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
        if (-not $record -or $record.GetType().InvokeMember('StringData', 'GetProperty', $null, $record, 1) -cne $publisher) {
            throw "MSI Manufacturer must be $publisher in $Msi"
        }
    }
    finally {
        $null = $view.GetType().InvokeMember('Close', 'InvokeMethod', $null, $view, $null)
    }
    Write-Output "Verified publisher metadata for the app, MSI, and setup: $publisher"
}

function Assert-MicrosoftRuntime([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
        throw "The WebView2 installer does not have a valid Microsoft signature: $Path"
    }
}

$runtimePath = ''
if ($Edition -eq 'Full') {
    if (-not $WebView2Installer) {
        # Official Microsoft Evergreen Standalone Installer for x64.
        $dependencyCache = Join-Path $artifacts 'installer-deps'
        New-Item -ItemType Directory -Path $dependencyCache -Force | Out-Null
        $WebView2Installer = Join-Path $dependencyCache 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
        if (-not (Test-Path -LiteralPath $WebView2Installer -PathType Leaf)) {
            $download = Join-Path $stage 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
            Write-Host 'Downloading the Microsoft WebView2 Evergreen x64 offline installer.'
            Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/?linkid=2124701' -OutFile $download
            Assert-MicrosoftRuntime $download
            Move-Item -LiteralPath $download -Destination $WebView2Installer
        }
    }
    $runtimePath = (Resolve-Path -LiteralPath $WebView2Installer).Path
    Assert-MicrosoftRuntime $runtimePath
}
elseif ($WebView2Installer) {
    throw 'The -WebView2Installer option applies to the Full edition only.'
}

# Use the repository cache when present and let callers provide offline NuGet feeds.
$previousPackageCache = $env:NUGET_PACKAGES
try {
    $restoreOptions = @('--ignore-failed-sources', '-p:NuGetAudit=false')
    if (-not $env:NUGET_PACKAGES -and (Test-Path -LiteralPath $localPackages -PathType Container)) {
        $env:NUGET_PACKAGES = $localPackages
        $userPackages = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.nuget\packages'
        if (-not $PackageSource -and (Test-Path -LiteralPath $userPackages -PathType Container)) {
            $restoreOptions += "-p:RestoreFallbackFolders=$userPackages"
        }
    }

    foreach ($source in $PackageSource) {
        $restoreOptions += @('--source', $source)
    }

    $appOptions = @('-r', 'win-x64')
    if ($Edition -eq 'Full') {
        $appOptions += @('-p:SelfContained=true', '-p:RuntimeFrameworkVersion=10.0.15')
    }
    else {
        $appOptions += '-p:SelfContained=false'
    }
    Invoke-DotNet (@('restore', $project) + $restoreOptions + $appOptions)
    Invoke-DotNet (@('publish', $project, '-c', $Configuration, '--no-restore', '-o', $publish,
        '-p:DebugType=None', '-p:DebugSymbols=false') + $appOptions)

    $msiProject = Join-Path $PSScriptRoot 'Packaging\CloudCorePdfStudio.Installer.wixproj'
    $msiOptions = @("-p:ReleaseVersion=$version", "-p:SetupEdition=$Edition",
        "-p:AppPayloadDirectory=$publish", "-p:IntermediateOutputPath=$stage/msi-obj/")
    Invoke-DotNet (@('restore', $msiProject) + $restoreOptions + $msiOptions)
    Invoke-DotNet (@('build', $msiProject, '-c', $Configuration, '--no-restore', '-o', $msiOutput) + $msiOptions)
    $msiPath = Get-BuiltFile $msiOutput $msiName

    $setupProject = Join-Path $PSScriptRoot 'Packaging\Setup\CloudCorePdfStudio.Setup.wixproj'
    $setupOptions = @("-p:ReleaseVersion=$version", "-p:AppInstaller=$msiPath", "-p:SetupEdition=$Edition",
        "-p:WebView2Installer=$runtimePath", "-p:IntermediateOutputPath=$stage/setup-obj/")
    Invoke-DotNet (@('restore', $setupProject) + $restoreOptions + $setupOptions)
    Invoke-DotNet (@('build', $setupProject, '-c', $Configuration, '--no-restore', '-o', $setupOutput) + $setupOptions)
    $setupPath = Get-BuiltFile $setupOutput $setupName
}
finally {
    $env:NUGET_PACKAGES = $previousPackageCache
}

$releaseSetup = Join-Path $artifacts $setupName
Assert-PackagedPublisher (Join-Path $publish 'CloudCorePdfStudio.exe') $msiPath $setupPath
& (Join-Path $PSScriptRoot 'Packaging\Verify-PrinterPackage.ps1') -MsiPath $msiPath
Copy-Item -LiteralPath $setupPath -Destination $releaseSetup -Force
if ($OutputPath) {
    $output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    Get-ChildItem -LiteralPath $publish | Copy-Item -Destination $output -Recurse -Force
    $publish = $output
}
Write-Output "Application: $(Join-Path $publish 'CloudCorePdfStudio.exe')"
Write-Output "$Edition installer: $releaseSetup"
