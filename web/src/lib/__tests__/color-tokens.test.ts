import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  declaredColorHexes,
  declaredColorTokens,
  findUndeclaredColorTokens,
  type UndeclaredColorToken,
} from "../color-tokens";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const INDEX_CSS = fileURLToPath(new URL("../../index.css", import.meta.url));

/** Every surface a text colour can land on (canvas, panel, panel-raised). */
const AA_SURFACES = ["#080c12", "#121a24", "#172230", "#232d38"];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = `${dir}/${entry}`;
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function describeFinding(finding: UndeclaredColorToken): string {
  return `src/${relative(SRC, finding.file)}: class "${finding.className}" has no --color-${finding.token}`;
}

describe("tailwind colour tokens", () => {
  const css = readFileSync(INDEX_CSS, "utf8");
  const files = sourceFiles(SRC);
  const findings = files.flatMap((file) =>
    findUndeclaredColorTokens(file, readFileSync(file, "utf8"), declaredColorTokens(css)),
  );

  it("scans every source file", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("resolves every colour class to a declared --color-* token", () => {
    expect(findings.map(describeFinding)).toEqual([]);
  });

  it("fails when a class uses a token that is not declared", () => {
    const declared = declaredColorTokens(css);
    // Written piecewise so the guard never scans its own literals as classes.
    // A future ink shade is welcome, but only once it is declared.
    const missing = ["text", "ink-250"].join("-");
    const present = ["text", "ink-200"].join("-");
    expect(findUndeclaredColorTokens("x.tsx", `className="${missing}"`, declared).map((f) => f.token)).toEqual([
      "ink-250",
    ]);
    expect(findUndeclaredColorTokens("x.tsx", `className="${present}"`, declared)).toEqual([]);
    // Tailwind's own palette resolves, but only with a shade Tailwind defines.
    const badShade = [["text", "sky-250"], ["bg", "white-100"]].map((parts) => parts.join("-"));
    expect(findUndeclaredColorTokens("x.tsx", `className="${badShade[0]}"`, declared).map((f) => f.token)).toEqual([
      "sky-250",
    ]);
    expect(findUndeclaredColorTokens("x.tsx", `className="${badShade[1]}"`, declared).map((f) => f.token)).toEqual([
      "white-100",
    ]);
    expect(findUndeclaredColorTokens("x.tsx", 'className="text-white"', declared)).toEqual([]);
    // A Tailwind default is not our responsibility.
    expect(findUndeclaredColorTokens("x.tsx", 'className="text-white bg-sky-400/25"', declared)).toEqual([]);
    // A side segment on a border utility is not the colour token.
    expect(findUndeclaredColorTokens("x.tsx", 'className="border-t-sky-400 border-b"', declared)).toEqual([]);
    // Non-colour utilities are skipped.
    expect(
      findUndeclaredColorTokens("x.tsx", 'className="text-xs text-center bg-gradient-to-t"', declared),
    ).toEqual([]);
    // Storage keys that merely look like a gradient stop are not classes.
    expect(
      findUndeclaredColorTokens("x.tsx", 'const k = "sr:favorites:migrated-to-tmdb:v2";', declared),
    ).toEqual([]);
  });

  it("keeps muted ink tokens readable (WCAG AA 4.5:1) on every surface", () => {
    const declared = declaredColorHexes(css);
    for (const token of ["ink-100", "ink-200", "ink-500"]) {
      const hex = declared.get(token);
      expect(hex, `--color-${token} must be declared`).toBeDefined();
      for (const surface of AA_SURFACES) {
        expect(contrastRatio(hex!, surface), `--color-${token} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});