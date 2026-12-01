$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$dotnet = Join-Path $projectRoot '.sdk\dotnet.exe'
if (-not (Test-Path -LiteralPath $dotnet)) {
    $parentSdk = Join-Path (Split-Path -Parent $projectRoot) '.sdk\dotnet.exe'
    $dotnet = if (-not (Test-Path -LiteralPath (Join-Path $projectRoot '.git')) -and
        (Test-Path -LiteralPath $parentSdk)) {
        $parentSdk
    } else {
        Get-Command dotnet.exe -CommandType Application | Select-Object -First 1 -ExpandProperty Source
    }
}
$project = Join-Path $projectRoot 'CloudCorePdfStudio.csproj'

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'Web\index.html'))) {
    throw 'Web\index.html is missing. Build or restore the editor web files first.'
}

& $dotnet run --project $project
exit $LASTEXITCODE
