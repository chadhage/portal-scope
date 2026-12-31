param([switch]$CheckOnly)

$ErrorActionPreference = 'Stop'

function Get-PortalScopeNodeInfo {
    param([string]$NodePath)
    if (!(Test-Path -LiteralPath $NodePath -PathType Leaf)) { return $null }
    $npmPath = Join-Path (Split-Path -Parent $NodePath) 'npm.cmd'
    if (!(Test-Path -LiteralPath $npmPath -PathType Leaf)) { return $null }
    try {
        $version = & $NodePath --version 2>&1
        if ($LASTEXITCODE -ne 0) { return $null }
        $version = ($version -join '').Trim()
        if ($version -notmatch '^v(\d+)\.(\d+)\.\d+$') { return $null }
        $major = [int]$Matches[1]
        $minor = [int]$Matches[2]
        if (!(($major -eq 22 -and $minor -ge 18) -or $major -ge 24)) { return $null }
        $npmVersion = & $npmPath --version 2>&1
        if ($LASTEXITCODE -ne 0) { return $null }
        return [pscustomobject]@{ NodePath = $NodePath; Version = $version }
    }
    catch [System.Management.Automation.ApplicationFailedException] {
        Write-Warning "Could not run Node.js or npm at '$NodePath': $($_.Exception.Message)"
        return $null
    }
}

function Install-PortalScopeNode {
    param([string]$RuntimeRoot)
    $architecture = $env:PROCESSOR_ARCHITEW6432
    if (!$architecture) { $architecture = $env:PROCESSOR_ARCHITECTURE }
    switch ($architecture) {
        'AMD64' { $platform = 'x64' }
        'ARM64' { $platform = 'arm64' }
        default { throw "Automatic Node.js setup requires 64-bit Windows (x64 or ARM64). Detected: $architecture" }
    }

    Write-Host '[SETUP] Downloading Node.js 24 LTS and npm from nodejs.org for this user.'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $baseUrl = 'https://nodejs.org/dist/latest-v24.x'
    $manifest = Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHASUMS256.txt"
    $pattern = "(?m)^([a-fA-F0-9]{64})\s+(node-v24\.\d+\.\d+-win-$platform\.zip)\s*$"
    $entries = [regex]::Matches($manifest.Content, $pattern)
    if ($entries.Count -ne 1) { throw "The official checksum manifest did not contain exactly one Node.js 24 Windows $platform archive." }
    $checksum = $entries[0].Groups[1].Value
    $filename = $entries[0].Groups[2].Value
    $packageName = [IO.Path]::GetFileNameWithoutExtension($filename)
    $staging = Join-Path ([IO.Path]::GetTempPath()) ("portalscope-node-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    try {
        $archive = Join-Path $staging $filename
        Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$filename" -OutFile $archive
        $stream = [IO.File]::OpenRead($archive)
        $hasher = [Security.Cryptography.SHA256]::Create()
        try { $actualHash = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose(); $hasher.Dispose() }
        if ($actualHash -ne $checksum) {
            throw 'Node.js download failed SHA-256 verification. No downloaded runtime was installed or executed.'
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, $staging)
        $extracted = Join-Path $staging $packageName
        if (!(Get-PortalScopeNodeInfo -NodePath (Join-Path $extracted 'node.exe'))) {
            throw 'The verified archive did not provide a supported, working Node.js and npm runtime.'
        }
        New-Item -ItemType Directory -Path $RuntimeRoot -Force | Out-Null
        $destination = Join-Path $RuntimeRoot ($packageName + '-' + [guid]::NewGuid().ToString('N'))
        Move-Item -LiteralPath $extracted -Destination $destination
        return Get-PortalScopeNodeInfo -NodePath (Join-Path $destination 'node.exe')
    }
    finally {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}

function Resolve-PortalScopeNode {
    param([switch]$CheckOnly)
    $command = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($command) {
        $runtime = Get-PortalScopeNodeInfo -NodePath $command.Source
        if ($runtime) { return $runtime }
        Write-Host '[REQUIRED] The current Node.js installation is unsupported or npm is unavailable.'
    }
    if (!$env:LOCALAPPDATA) { throw 'LOCALAPPDATA is unavailable; cannot locate a private per-user runtime directory.' }
    $runtimeRoot = Join-Path $env:LOCALAPPDATA 'PortalScope\runtimes'
    if (Test-Path -LiteralPath $runtimeRoot) {
        $candidates = Get-ChildItem -LiteralPath $runtimeRoot -Directory |
            Where-Object Name -Match '^node-v24\.\d+\.\d+-win-(x64|arm64)-[a-f0-9]{32}$' |
            Sort-Object LastWriteTime -Descending
        foreach ($candidate in $candidates) {
            $runtime = Get-PortalScopeNodeInfo -NodePath (Join-Path (Join-Path $runtimeRoot $candidate.Name) 'node.exe')
            if ($runtime) { return $runtime }
        }
    }
    if ($CheckOnly) { throw 'Supported Node.js and npm are missing. Reopen Start PortalScope.cmd without --check to install them automatically.' }
    return Install-PortalScopeNode -RuntimeRoot $runtimeRoot
}

function Start-PortalScope {
    param([switch]$CheckOnly)
    $runtime = Resolve-PortalScopeNode -CheckOnly:$CheckOnly
    if (!$runtime) { throw 'Node.js runtime verification failed after installation.' }
    $env:PATH = (Split-Path -Parent $runtime.NodePath) + ';' + $env:PATH
    Write-Host "[OK] Node.js $($runtime.Version) and npm"
    Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
    if (!$CheckOnly) {
        & $runtime.NodePath 'tools\authenticate.mjs'
        if ($LASTEXITCODE -ne 0) { throw 'Authentication was not verified. PortalScope was not started.' }
    }
    $arguments = @('tools\setup.mjs')
    if ($CheckOnly) { $arguments += '--check' }
    & $runtime.NodePath @arguments
    if ($LASTEXITCODE -ne 0) { throw 'PortalScope setup failed. Review the prerequisite or build error above.' }
    if ($CheckOnly) { return }
    Write-Host 'Starting or reopening PortalScope. Leave this server window open while you use the cockpit.'
    & $runtime.NodePath cli.ts serve --port 0 --open
    if ($LASTEXITCODE -ne 0) { throw 'PortalScope could not start. Review the error above.' }
}

if ($MyInvocation.InvocationName -ne '.') {
    try { Start-PortalScope -CheckOnly:$CheckOnly }
    catch {
        Write-Error "$($_.Exception.Message) Follow your organization's software, network and PowerShell policies; no system installation or policy bypass is attempted." -ErrorAction Continue
        exit 1
    }
}
