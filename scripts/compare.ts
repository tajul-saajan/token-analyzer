// Runs every assignment comparison in one go and prints side-by-side tables.
// Run `npm run gen:samples` first (creates the random identifiers and large files).
//
// Each comparison is measured with two encodings:
//   cl100k_base – GPT-4 era, ~100k vocabulary, trained mostly on English + code
//   o200k_base  – GPT-4o era, ~200k vocabulary, trained on far more multilingual text
// Seeing both shows how much the tokenizer's training data, not the text, decides the cost.

import { existsSync, readFileSync } from "node:fs";
import { analyze, tokenPieces, tokenize, type TiktokenEncoding } from "../src/analyze.ts";

const ENCODINGS: TiktokenEncoding[] = ["cl100k_base", "o200k_base"];
const PRICE = 2.5; // USD per 1M input tokens (same default as the CLI)
const CONTEXT = 128_000;

const read = (path: string) => readFileSync(path, "utf8");
const n = (x: number) => x.toLocaleString("en-US");

/** Print rows as an aligned plain-text table. Numeric-looking cells are right-aligned. */
function table(headers: string[], rows: (string | number)[][]): void {
  const cells = [headers, ...rows.map((r) => r.map((c) => (typeof c === "number" ? n(c) : c)))];
  const widths = headers.map((_, i) => Math.max(...cells.map((r) => r[i]!.length)));
  const looksNumeric = (c: string) => /^[$\d.,%]+$/.test(c); // 1,234 / 4.92 / $0.0045 / 93.8%
  const fmt = (r: string[]) =>
    r.map((c, i) => (looksNumeric(c) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join("  ");
  console.log(fmt(headers));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of cells.slice(1)) console.log(fmt(r));
}

/** One row per sample: bytes, code points, then tokens and bytes/token for each encoding. */
function compareTexts(title: string, samples: [label: string, text: string][]): void {
  console.log(`\n## ${title}\n`);
  const headers = ["sample", "bytes", "code points"];
  for (const e of ENCODINGS) headers.push(`tokens ${e}`, "B/tok");
  const rows = samples.map(([label, text]) => {
    const row: (string | number)[] = [label];
    for (const e of ENCODINGS) {
      const a = analyze(text, { encoding: e, inputPricePerMillion: PRICE, contextWindow: CONTEXT });
      if (row.length === 1) row.push(a.utf8Bytes, a.codePoints); // same for every encoding
      row.push(a.tokenCount, a.bytesPerToken.toFixed(2));
    }
    return row;
  });
  table(headers, rows);
}

/** Show how a few words are split, e.g. "calculateMonthlyRevenue" -> calculate|Monthly|Revenue. */
function showSplits(words: string[], encoding: TiktokenEncoding): void {
  for (const w of words) {
    const pieces = tokenPieces(tokenize(w, encoding), encoding);
    const shown = pieces.map((p) => (p.partial ? "<partial>" : p.text)).join(" | ");
    console.log(`  ${w.padEnd(28)} ${String(pieces.length).padStart(2)} tokens  ${shown}`);
  }
}

// ---------- 1. Languages ----------
const english = read("samples/english.txt");
const bengali = read("samples/bengali.txt");
compareTexts("English vs Bengali (same paragraph) vs TypeScript", [
  ["english.txt", english],
  ["bengali.txt", bengali],
  ["service.ts", read("samples/service.ts")],
]);
console.log("\nSame Bengali words, split by each encoding:");
for (const e of ENCODINGS) {
  console.log(` ${e}:`);
  showSplits(["টোকেনাইজেশন", "সংখ্যা", "খরচসাপেক্ষ"], e);
}

// ---------- 2. Identifiers ----------
if (!existsSync("samples/identifiers-random.txt")) {
  console.error("\nMissing samples/identifiers-random.txt – run `npm run gen:samples` first.");
  process.exit(1);
}
const ids = {
  readable: read("samples/identifiers-readable.txt"),
  abbreviated: read("samples/identifiers-abbreviated.txt"),
  random: read("samples/identifiers-random.txt"),
};
compareTexts("Identifiers: readable vs abbreviated vs random (12 each)", Object.entries(ids));

console.log("\nPer-identifier splits (o200k_base):");
const firstFour = (s: string) => s.trim().split("\n").slice(0, 4);
for (const [kind, text] of Object.entries(ids)) {
  console.log(` ${kind}:`);
  showSplits(firstFour(text), "o200k_base");
}

// ---------- 3. Real files: source + large JSON + log ----------
const big: [string, string][] = [["src/cli.ts (real source)", read("src/cli.ts")]];
for (const f of ["orders.json", "orders.min.json", "app.log"]) {
  const p = `samples/large/${f}`;
  if (existsSync(p)) big.push([p, read(p)]);
}
compareTexts("Source file vs large JSON vs log", big);

// ---------- 4. Cost and context for those files ----------
console.log(`\n## Cost and context (o200k_base, $${PRICE}/1M input tokens)\n`);
const windows = [128_000, 200_000, 1_000_000];
table(
  ["file", "tokens", "input cost", ...windows.map((w) => `% of ${n(w)}`)],
  big.map(([label, text]) => {
    const tokens = tokenize(text, "o200k_base").length;
    return [
      label,
      tokens,
      `$${((tokens / 1_000_000) * PRICE).toFixed(4)}`,
      ...windows.map((w) => `${((tokens / w) * 100).toFixed(1)}%`),
    ];
  }),
);
