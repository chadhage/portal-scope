import { strict as assert } from "node:assert";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { calculateBuildId } from "../cockpit/vite.config.ts";

test("build identifiers are stable across line endings and change with source inputs", async () => {
  const root = await mkdtemp(join(tmpdir(), "portalscope-build-id-"));
  try {
    for (const directory of ["assets", "audit", "cockpit", "core", "fixtures", "inventory", "scanner", "tools"]) {
      await mkdir(join(root, directory));
    }
    for (const name of ["cli.ts", "package.json", "package-lock.json", "tsconfig.json", "DISCLAIMER.md", "Start PortalScope.cmd"]) {
      await writeFile(join(root, name), "first\nsecond\n");
    }
    const source = join(root, "cockpit", "server.ts");
    await writeFile(source, "first\nsecond\n");
    const bootstrap = join(root, "tools", "bootstrap.ps1");
    await writeFile(bootstrap, "Write-Host 'first'\nWrite-Host 'second'\n");
    const original = calculateBuildId(root);
    assert.match(original, /^[a-f0-9]{12}$/);
    await writeFile(source, "first\r\nsecond\r\n");
    assert.equal(calculateBuildId(root), original);
    await writeFile(bootstrap, "Write-Host 'first'\r\nWrite-Host 'second'\r\n");
    assert.equal(calculateBuildId(root), original, "PowerShell checkout line endings must not change the build ID");
    await writeFile(join(root, "unrelated.txt"), "not a build input");
    assert.equal(calculateBuildId(root), original);
    await writeFile(source, "changed\n");
    assert.notEqual(calculateBuildId(root), original);
    const changedSource = calculateBuildId(root);
    await writeFile(bootstrap, "Write-Host 'changed'\n");
    assert.notEqual(calculateBuildId(root), changedSource);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
