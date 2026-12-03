[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$OutFile,
    [ValidatePattern('^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$')][string]$Release
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$rootPath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\')
$targetPath = [IO.Path]::GetFullPath($OutFile)
$targetDirectory = [IO.Path]::GetDirectoryName($targetPath)
if ([IO.Path]::GetExtension($targetPath) -ne '.zip') { throw 'Choose a .zip output file.' }
if (-not [IO.Directory]::Exists($targetDirectory)) { throw 'Create the destination directory first.' }
if ([IO.File]::Exists($targetPath)) { throw 'The output archive already exists. Choose a new name.' }
if ($targetPath.StartsWith($rootPath + '\',[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose an output location outside the release source folder.'
}
$project = Get-Content -LiteralPath (Join-Path $rootPath 'app\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $Release) { $Release = $project.version }
if ($Release -ne $project.version) { throw 'Update app/package.json to the intended release version before packaging.' }
$permitted = @{
    app = @('.cjs','.js','.json','.css','.html')
    operations = @('.cjs','.ps1')
    docs = @('.docx')
    evidence = @('.tap','.json','.csv')
    runtime = @()
}
function Allowed-File([IO.FileInfo]$Item, [string]$Area) {
    if ($Area -eq 'runtime') { return $Item.Name -in @('node.exe','LICENSE','ORIGIN.txt') }
    return $Item.Extension.ToLowerInvariant() -in $permitted[$Area]
}
function Select-ReleaseFiles([string]$Area,[string]$Directory) {
    foreach ($entry in (Get-ChildItem -LiteralPath $Directory -Force)) {
        if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw ('Linked file: ' + $entry.Name) }
        if ($entry.Name.StartsWith('.') -or $entry.Name.StartsWith('~$')) { continue }
        if ($entry.PSIsContainer) { Select-ReleaseFiles $Area $entry.FullName }
        elseif (Allowed-File $entry $Area) { $entry }
        else { throw ('Review unexpected release input: ' + $entry.FullName) }
    }
}
$files = @(
    Get-ChildItem -LiteralPath $rootPath -File | Where-Object { $_.Extension -in @('.cmd','.md') }
    foreach ($area in $permitted.Keys) { Select-ReleaseFiles $area (Join-Path $rootPath $area) }
) | Sort-Object FullName
$temporary = Join-Path $targetDirectory ([Guid]::NewGuid().ToString('N') + '.partial')
$stream = $null
$archive = $null
try {
    $stream = [IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $archive = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true,[Text.Encoding]::UTF8)
    $records = foreach ($item in $files) {
        $entryName = $item.FullName.Substring($rootPath.Length + 1).Replace('\','/')
        $entry = $archive.CreateEntry($entryName,[IO.Compression.CompressionLevel]::Optimal)
        $inputStream = [IO.File]::Open($item.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        $destination = $entry.Open()
        $hasher = [Security.Cryptography.SHA256]::Create()
        try {
            $digest = $hasher.ComputeHash($inputStream)
            $encoded = [BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant()
            $inputStream.Position = 0
            $inputStream.CopyTo($destination)
            [ordered]@{path=$entryName; bytes=$inputStream.Length; sha256=$encoded}
        } finally {
            $hasher.Dispose()
            $destination.Dispose()
            $inputStream.Dispose()
        }
    }
    $manifest = [ordered]@{release=$Release; algorithm='SHA-256'; files=@($records)}
    $manifestEntry = $archive.CreateEntry('manifest.json')
    $writer = [IO.StreamWriter]::new($manifestEntry.Open(),[Text.UTF8Encoding]::new($false))
    try { $writer.WriteLine(($manifest | ConvertTo-Json -Depth 6)) } finally { $writer.Dispose() }
    $archive.Dispose()
    $archive = $null
    $stream.Dispose()
    $stream = $null
    $zipHasher = [Security.Cryptography.SHA256]::Create()
    $finished = [IO.File]::OpenRead($temporary)
    try {
        $archiveDigest = [BitConverter]::ToString($zipHasher.ComputeHash($finished)).Replace('-','').ToLowerInvariant()
    } finally {
        $finished.Dispose()
        $zipHasher.Dispose()
    }
    [IO.File]::Move($temporary,$targetPath)
    [ordered]@{release=$Release; archive=$targetPath; files=$files.Count; sha256=$archiveDigest} | ConvertTo-Json
} finally {
    if ($archive) { $archive.Dispose() }
    if ($stream) { $stream.Dispose() }
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
