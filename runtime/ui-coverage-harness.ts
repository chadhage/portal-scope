import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "vite";
import type { Page } from "@playwright/test";
import { SourceMapConsumer } from "source-map-js";

export async function buildCoverageUi(hosted: boolean) {
  const built = await build({
    configFile: false, root: resolve("cockpit", "ui"), logLevel: "silent",
    define: { __PORTALSCOPE_BUILD__: JSON.stringify("coverage-test"), __PORTALSCOPE_HOSTED__: JSON.stringify(hosted) },
    build: { write: false, sourcemap: true, minify: false },
  });
  assert(!Array.isArray(built) && "output" in built);
  const assets = new Map(built.output.map(item => ["/" + item.fileName, item.type === "asset" ? item.source : item.code]));
  const js = built.output.find(item => item.type === "chunk" && item.isEntry);
  assert(js?.type === "chunk" && js.map, "entry bundle and source map must exist");
  return { assets, js, map: js.map };
}

export function assertUiCoverage(ui: Awaited<ReturnType<typeof buildCoverageUi>>,
  coverage: Awaited<ReturnType<Page["coverage"]["stopJSCoverage"]>>, files: string[], label: string): void {
  const { js } = ui;
  const ranges = coverage.filter(item => new URL(item.url).pathname === "/" + js.fileName)
    .map(entry => entry.functions.flatMap(fn => fn.ranges));
  assert(ranges.length, "Chromium did not report coverage for the entry bundle");
  const starts: number[] = [];
  let offset = 0;
  for (const line of js.code.split("\n")) { starts.push(offset); offset += line.length + 1; }
  const consumer = new SourceMapConsumer(ui.map.toString());
  const mapped = new Map<string, Map<number, boolean>>();
  consumer.eachMapping(mapping => {
    if (!mapping.source || !mapping.originalLine || mapping.originalColumn == null) return;
    const file = /^\.\.\/\.\.\/([^/]+)$/.exec(mapping.source.replaceAll("\\", "/"))?.[1];
    if (!file || !files.includes(file)) return;
    const start = starts[mapping.generatedLine - 1];
    assert(start !== undefined, "Source-map position falls outside the generated bundle");
    const point = start + mapping.generatedColumn;
    const covered = ranges.some(scriptRanges => {
      const enclosing = scriptRanges.filter(range => range.startOffset <= point && point < range.endOffset)
        .sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset) || a.count - b.count);
      return (enclosing[0]?.count ?? 0) > 0;
    });
    const sourceLines = mapped.get(file) ?? new Map<number, boolean>();
    sourceLines.set(mapping.originalLine, (sourceLines.get(mapping.originalLine) ?? false) || covered);
    mapped.set(file, sourceLines);
  });
  let total = 0, hit = 0;
  for (const file of files) {
    const mappedLines = mapped.get(file);
    assert(mappedLines?.size, `No source map entries for ${file}; refusing a misleading denominator`);
    const missed = [...mappedLines].filter(([, covered]) => !covered).map(([line]) => line).sort((a, b) => a - b);
    const hits = mappedLines.size - missed.length;
    total += mappedLines.size; hit += hits;
    console.log(`COVERAGE ${label} / ${file}: ${hits}/${mappedLines.size} mapped lines (${(100 * hits / mappedLines.size).toFixed(2)}%)`);
    if (missed.length) console.log(`Uncovered ${file} mapped lines: ${missed.join(", ")}`);
  }
  console.log(`COVERAGE ${label}: ${hit}/${total} mapped lines (${(100 * hit / total).toFixed(2)}%)`);
  assert(hit / total >= 0.95, `${label} mapped-line coverage must reach 95%`);
}
