#!/usr/bin/env node
// The line above (a "shebang") tells the shell to run this file with node once compiled to dist/cli.js.
// tsc copies it into the output unchanged; tsx ignores it during development.

// Command-line front end: parse flags, read input, call analyze(), print a report.
// All the tokenization logic lives in analyze.ts; this file only does I/O.

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyze,
  SUPPORTED_ENCODINGS,
  tokenPieces,
  type Analysis,
  type TiktokenEncoding,
} from "./analyze.ts";

// Defaults describe GPT-4o: it uses o200k_base, has a 128k-token context window and
// was listed at $2.50 per 1M input tokens. Prices change – override with --price.
const DEFAULTS = {
  encoding: "o200k_base" as TiktokenEncoding,
  price: 2.5,
  context: 128_000,
};

const HELP = `Usage:
  token-analyzer <file>                Analyse a file
  token-analyzer --text "some text"    Analyse a literal string
  cat file | token-analyzer -          Analyse stdin

Options:
  -e, --encoding <name>   Tokenizer encoding (default ${DEFAULTS.encoding})
                          one of: ${SUPPORTED_ENCODINGS.join(", ")}
  -p, --price <usd>       Input price in USD per 1M tokens (default ${DEFAULTS.price})
  -c, --context <tokens>  Context window size in tokens (default ${DEFAULTS.context})
  -s, --show-tokens [n]   Print the first n tokens with their text (default 50)
  -h, --help              Show this help`;

interface Input {
  label: string; // "File: x" or "Text" – first line of the report
  text: string;
}

function readInput(positional: string | undefined, textFlag: string | undefined): Input {
  if (textFlag !== undefined) return { label: "Text (inline)", text: textFlag };

  // "-" is the Unix convention for "read from stdin". File descriptor 0 is stdin.
  if (positional === "-") return { label: "Text (stdin)", text: readFileSync(0, "utf8") };

  if (positional) {
    const abs = resolve(positional);
    // Read as UTF-8. Invalid byte sequences become U+FFFD, so binary files will look odd –
    // this tool is meant for text.
    const text = readFileSync(abs, "utf8");
    // Show a short relative path for files under the current directory, absolute otherwise
    // (a relative path full of "../../.." is harder to read than the absolute one).
    const rel = relative(process.cwd(), abs);
    const shown = rel && !rel.startsWith("..") ? rel : abs;
    return { label: `File: ${shown}`, text };
  }

  throw new UsageError("No input. Pass a file path, --text, or '-' for stdin.");
}

class UsageError extends Error {}

/** Parse a flag that must be a non-negative number, failing loudly instead of producing NaN. */
function parseNumber(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  // Allow "200_000" or "200,000" for readability.
  const n = Number(raw.replace(/[_,]/g, ""));
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`--${name} must be a non-negative number, got "${raw}"`);
  return n;
}

function parseEncoding(raw: string | undefined): TiktokenEncoding {
  if (raw === undefined) return DEFAULTS.encoding;
  if (!(SUPPORTED_ENCODINGS as readonly string[]).includes(raw)) {
    throw new UsageError(`Unknown encoding "${raw}". Use one of: ${SUPPORTED_ENCODINGS.join(", ")}`);
  }
  return raw as TiktokenEncoding;
}

// ---------- formatting ----------

const int = (n: number) => n.toLocaleString("en-US");

function formatCost(usd: number): string {
  // Small inputs cost fractions of a cent, so show enough decimals to be non-zero.
  return usd >= 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(6)}`;
}

function formatReport(input: Input, a: Analysis, encoding: string, price: number, context: number): string {
  const pct = (a.contextUtilization * 100).toFixed(a.contextUtilization < 0.01 ? 4 : 2);
  const overflow = a.contextUtilization > 1 ? "  ⚠ exceeds context window" : "";
  return [
    input.label,
    `UTF-8 bytes: ${int(a.utf8Bytes)}`,
    `Unicode code points: ${int(a.codePoints)}`,
    `Token count: ${int(a.tokenCount)} (${encoding})`,
    `Bytes per token: ${a.bytesPerToken.toFixed(2)}`,
    `Estimated input cost: ${formatCost(a.estimatedInputCostUsd)} (at $${price}/1M tokens)`,
    `Context utilization: ${pct}% of ${int(context)} tokens${overflow}`,
  ].join("\n");
}

function formatTokens(a: Analysis, encoding: TiktokenEncoding, limit: number): string {
  const pieces = tokenPieces(a.tokens.slice(0, limit), encoding);
  const lines = pieces.map((p, i) => {
    // JSON.stringify makes whitespace visible: " " stays quoted, "\n" shows as \n.
    const shown = p.partial ? "<partial UTF-8 byte(s)>" : JSON.stringify(p.text);
    return `  ${String(i).padStart(4)}  ${String(p.id).padStart(6)}  ${shown}`;
  });
  const more = a.tokens.length > limit ? `\n  … ${int(a.tokens.length - limit)} more` : "";
  return `\nTokens (index, id, text):\n${lines.join("\n")}${more}`;
}

// ---------- main ----------

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      text: { type: "string", short: "t" },
      encoding: { type: "string", short: "e" },
      price: { type: "string", short: "p" },
      context: { type: "string", short: "c" },
      "show-tokens": { type: "boolean", short: "s" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(HELP);
    return 0;
  }

  // parseArgs has no "optional value" flags, so `--show-tokens 20` arrives as a boolean
  // plus a positional "20" – before or after the file name. If a plain-number positional is
  // present AND some other input remains (a file or --text), that number is n.
  let showTokens = values["show-tokens"] ? 50 : 0;
  if (showTokens) {
    const i = positionals.findIndex((p) => /^\d+$/.test(p));
    const otherInputRemains = positionals.length > 1 || values.text !== undefined;
    if (i !== -1 && otherInputRemains) showTokens = Number(positionals.splice(i, 1)[0]);
  }

  const encoding = parseEncoding(values.encoding);
  const price = parseNumber("price", values.price, DEFAULTS.price);
  const context = parseNumber("context", values.context, DEFAULTS.context);
  const input = readInput(positionals[0], values.text);

  const result = analyze(input.text, { encoding, inputPricePerMillion: price, contextWindow: context });

  console.log(formatReport(input, result, encoding, price, context));
  if (showTokens) console.log(formatTokens(result, encoding, showTokens));
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  // Usage mistakes get a short message + help; anything else (e.g. file not found) just the message.
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`token-analyzer: ${msg}`);
  if (err instanceof UsageError) console.error(`\n${HELP}`);
  process.exitCode = err instanceof UsageError ? 2 : 1;
}
