import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

async function runBootstrap(script: string, prepare?: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "portal scope bootstrap-"));
  try {
    await prepare?.(directory);
    const policy = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; Import-Module -Assembly ([Reflection.Assembly]::LoadWithPartialName('Microsoft.PowerShell.Security')); if (@(Get-ExecutionPolicy -List | Where-Object { $_.ExecutionPolicy -ne 'Undefined' }).Count -eq 0) { exit 0 } else { exit 2 }"], { encoding: "utf8" });
    assert.ok(policy.status === 0 || policy.status === 2, policy.stderr);
    const policyArguments = policy.status === 0 ? ["-ExecutionPolicy", "RemoteSigned"] : [];
    return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", ...policyArguments, "-Command",
      `. $env:BOOTSTRAP_SCRIPT; ${script}`], {
      encoding: "utf8",
      env: { ...process.env, LOCALAPPDATA: directory, BOOTSTRAP_FIXTURE: directory,
        BOOTSTRAP_SCRIPT: resolve("tools", "bootstrap.ps1") },
      timeout: 30000,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("bootstrap reuses supported Node/npm and rejects unsupported or incomplete runtimes",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runBootstrap(`
      $node = Join-Path $env:BOOTSTRAP_FIXTURE 'node.cmd'
      if (!(Get-PortalScopeNodeInfo -NodePath $node)) { throw 'Supported Node/npm rejected' }
      function Get-Command { [pscustomobject]@{ Source = $node } }
      function Install-PortalScopeNode { throw 'Existing runtime must not trigger installation' }
      if ((Resolve-PortalScopeNode).NodePath -ne $node) { throw 'Existing runtime was not reused' }
      Set-Content -LiteralPath $node -Value "@echo off\`necho v23.0.0" -Encoding ASCII
      if (Get-PortalScopeNodeInfo -NodePath $node) { throw 'Unsupported Node accepted' }
      Set-Content -LiteralPath $node -Value "@echo off\`necho v22.17.0" -Encoding ASCII
      if (Get-PortalScopeNodeInfo -NodePath $node) { throw 'Node below the minimum accepted' }
      Set-Content -LiteralPath $node -Value "@echo off\`necho v22.18.0" -Encoding ASCII
      if (!(Get-PortalScopeNodeInfo -NodePath $node)) { throw 'Minimum supported Node rejected' }
      Set-Content -LiteralPath $node -Value "@echo off\`necho v24.0.0" -Encoding ASCII
      Remove-Item -LiteralPath (Join-Path $env:BOOTSTRAP_FIXTURE 'npm.cmd')
      if (Get-PortalScopeNodeInfo -NodePath $node) { throw 'Missing npm accepted' }
    `, async directory => {
      await writeFile(join(directory, "node.cmd"), "@echo off\r\necho v24.0.0\r\n");
      await writeFile(join(directory, "npm.cmd"), "@echo off\r\necho 10.0.0\r\n");
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });

test("inspection-only bootstrap does not download or install a missing runtime",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runBootstrap(`
      function Get-Command { return $null }
      function Install-PortalScopeNode { throw 'Installation called during --check' }
      try { Resolve-PortalScopeNode -CheckOnly; throw 'Missing runtime was accepted' }
      catch { if ($_.Exception.Message -notmatch 'missing.*without --check') { throw } }
      if (Test-Path (Join-Path $env:LOCALAPPDATA 'PortalScope')) { throw 'Check created private state' }
    `);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });

test("launcher preserves an explicitly configured restrictive PowerShell policy",
  { skip: process.platform !== "win32" }, () => {
    const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", '""Start PortalScope.cmd" --check"'], {
      cwd: resolve("."), encoding: "utf8", timeout: 30000, windowsVerbatimArguments: true,
      env: { ...process.env, PSExecutionPolicyPreference: "AllSigned" },
    });
    assert.equal(result.status, 1, result.error?.message);
    assert.match(result.stdout + result.stderr, /not\s+digitally\s+signed|running scripts is disabled/);
    assert.doesNotMatch(result.stdout, /Downloading Node\.js|Installing locked npm dependencies/);
  });

test("launcher unblocks only its bootstrap script under RemoteSigned",
  { skip: process.platform !== "win32" }, async t => {
    const policy = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; Import-Module -Assembly ([Reflection.Assembly]::LoadWithPartialName('Microsoft.PowerShell.Security')); if ((Get-ExecutionPolicy) -eq 'RemoteSigned' -or @(Get-ExecutionPolicy -List | Where-Object { $_.ExecutionPolicy -ne 'Undefined' }).Count -eq 0) { exit 0 } else { exit 1 }"]);
    if (policy.status !== 0) {
      t.skip("The configured PowerShell policy does not permit unsigned local scripts.");
      return;
    }

    const directory = await mkdtemp(join(tmpdir(), "portal scope launcher-"));
    try {
      await mkdir(join(directory, "tools"));
      await copyFile(resolve("Start PortalScope.cmd"), join(directory, "Start PortalScope.cmd"));
      const bootstrap = join(directory, "tools", "bootstrap.ps1");
      const other = join(directory, "tools", "other.ps1");
      await writeFile(bootstrap, "param([switch]$CheckOnly)\r\nif (!$CheckOnly) { exit 1 }\r\nWrite-Host 'fixture bootstrap ran'\r\n");
      await writeFile(other, "Write-Host 'not run'\r\n");
      await writeFile(join(directory, "tools", "setup.mjs"), "");
      const mark = "[ZoneTransfer]\r\nZoneId=3\r\n";
      await writeFile(`${bootstrap}:Zone.Identifier`, mark);
      await writeFile(`${other}:Zone.Identifier`, mark);

      const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", '""Start PortalScope.cmd" --check"'], {
        cwd: directory, encoding: "utf8", timeout: 30000, windowsVerbatimArguments: true,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr || result.error?.message);
      assert.match(result.stdout, /fixture bootstrap ran/);
      await assert.rejects(readFile(`${bootstrap}:Zone.Identifier`), { code: "ENOENT" });
      assert.equal(await readFile(`${other}:Zone.Identifier`, "utf8"), mark);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

const archiveFixture = `
  $env:PROCESSOR_ARCHITECTURE = 'AMD64'
  $env:PROCESSOR_ARCHITEW6432 = ''
  $package = 'node-v24.0.0-win-x64'
  $source = Join-Path $env:BOOTSTRAP_FIXTURE $package
  New-Item -ItemType Directory -Path $source | Out-Null
  Set-Content -LiteralPath (Join-Path $source 'node.exe') -Value 'synthetic archive; never executable'
  Set-Content -LiteralPath (Join-Path $source 'npm.cmd') -Value 'synthetic archive; never executable'
  $fixtureArchive = Join-Path $env:BOOTSTRAP_FIXTURE "$package.zip"
  Compress-Archive -LiteralPath $source -DestinationPath $fixtureArchive
  $hasher = [Security.Cryptography.SHA256]::Create()
  try { $hash = [BitConverter]::ToString($hasher.ComputeHash([IO.File]::ReadAllBytes($fixtureArchive))).Replace('-', '') }
  finally { $hasher.Dispose() }
  function Invoke-WebRequest {
    param($Uri, $OutFile, [switch]$UseBasicParsing)
    if ($Uri -eq 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt') {
      return [pscustomobject]@{ Content = "$hash  $package.zip" }
    }
    if ($Uri -ne "https://nodejs.org/dist/latest-v24.x/$package.zip") { throw 'Unexpected download origin' }
    Copy-Item -LiteralPath $fixtureArchive -Destination $OutFile
  }
`;

test("missing-runtime bootstrap verifies its archive, installs privately, and reuses the cached runtime",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runBootstrap(archiveFixture + `
      function Get-Command { return $null }
      function Get-PortalScopeNodeInfo {
        param($NodePath)
        if (!(Test-Path -LiteralPath $NodePath)) { return $null }
        return [pscustomobject]@{ NodePath = $NodePath; Version = 'v24.0.0' }
      }
      $originalPath = $env:PATH
      $runtime = Resolve-PortalScopeNode
      if (!$runtime.NodePath.StartsWith((Join-Path $env:LOCALAPPDATA 'PortalScope\\runtimes\\'))) {
        throw 'Runtime was not installed privately'
      }
      if (!(Test-Path -LiteralPath $runtime.NodePath)) { throw 'Runtime was not persisted' }
      function Invoke-WebRequest { throw 'Cached runtime must not download again' }
      function Get-ChildItem {
        param([string]$LiteralPath, [switch]$Directory)
        Microsoft.PowerShell.Management\\Get-ChildItem @PSBoundParameters | ForEach-Object {
          [pscustomobject]@{ Name = $_.Name; FullName = Join-Path $_.FullName '.'; LastWriteTime = $_.LastWriteTime }
        }
      }
      if ((Resolve-PortalScopeNode).NodePath -ne $runtime.NodePath) { throw 'Cached runtime was not reused' }
      if ($env:PATH -ne $originalPath) { throw 'Installation changed PATH' }
    `);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });

test("checksum mismatch and download failure cannot install or execute a runtime",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runBootstrap(archiveFixture + `
      $hash = '0' * 64
      function Get-PortalScopeNodeInfo { throw 'Unverified archive must never execute' }
      $runtimeRoot = Join-Path $env:LOCALAPPDATA 'PortalScope\\runtimes'
      try { Install-PortalScopeNode -RuntimeRoot $runtimeRoot; throw 'Corrupt archive accepted' }
      catch { if ($_.Exception.Message -notmatch 'SHA-256 verification') { throw } }
      if (Test-Path -LiteralPath $runtimeRoot) { throw 'Failed checksum persisted a runtime' }
      function Invoke-WebRequest { throw 'Synthetic network denied' }
      try { Install-PortalScopeNode -RuntimeRoot $runtimeRoot; throw 'Network failure accepted' }
      catch { if ($_.Exception.Message -ne 'Synthetic network denied') { throw } }
      if (Test-Path -LiteralPath $runtimeRoot) { throw 'Failed download persisted a runtime' }
    `);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });

test("bootstrap refuses unsupported architecture and ambiguous checksum manifests without downloading",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runBootstrap(`
      $env:PROCESSOR_ARCHITEW6432 = ''
      $env:PROCESSOR_ARCHITECTURE = 'x86'
      function Invoke-WebRequest { throw 'Unexpected network request' }
      $runtimeRoot = Join-Path $env:LOCALAPPDATA 'PortalScope\\runtimes'
      try { Install-PortalScopeNode -RuntimeRoot $runtimeRoot; throw 'Unsupported architecture accepted' }
      catch { if ($_.Exception.Message -notmatch '64-bit Windows') { throw } }
      $env:PROCESSOR_ARCHITECTURE = 'AMD64'
      function Invoke-WebRequest {
        param($Uri, $OutFile, [switch]$UseBasicParsing)
        if ($OutFile) { throw 'Ambiguous manifest must not download archive' }
        return [pscustomobject]@{ Content = (('a' * 64) + '  node-v24.0.0-win-x64.zip' + "\`n" +
          ('b' * 64) + '  node-v24.1.0-win-x64.zip') }
      }
      try { Install-PortalScopeNode -RuntimeRoot $runtimeRoot; throw 'Ambiguous manifest accepted' }
      catch { if ($_.Exception.Message -notmatch 'exactly one') { throw } }
      if (Test-Path -LiteralPath $runtimeRoot) { throw 'Failed manifest created a runtime' }
    `);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });

test("bootstrap rejects failing npm even if Node reports a supported version",
  { skip: process.platform !== "win32" }, async () => {
    const result = await runBootstrap(`
      $node = Join-Path $env:BOOTSTRAP_FIXTURE 'node.cmd'
      if (Get-PortalScopeNodeInfo -NodePath $node) { throw 'Failed npm accepted' }
    `, async directory => {
      await writeFile(join(directory, "node.cmd"), "@echo off\r\necho v24.0.0\r\n");
      await writeFile(join(directory, "npm.cmd"), "@echo off\r\nexit /b 1\r\n");
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });
