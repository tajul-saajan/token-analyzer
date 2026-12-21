#!/usr/bin/env node
// The line above (a "shebang") tells the shell to run this file with node once compiled to dist/cli.js.
// tsc copies it into the output unchanged; tsx ignores it during development.

// Command-line front end: parse flags, load settings, read input, call analyze(), print a report.
// Tokenization logic lives in analyze.ts and settings logic in config.ts; this file only does I/O.

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze, SUPPORTED_ENCODINGS, tokenPieces, type Analysis, type TiktokenEncoding } from "./analyze.ts";
import {
  availableModels,
  BUILT_IN_MODELS,
  configSearchPaths,
  DEFAULT_MODEL,
  loadConfig,
  resolveSettings,
  type LoadedConfig,
  type Overrides,
  type Settings,
} from "./config.ts";

const HELP = `Usage:
  token-analyzer <file>                Analyse a file
  token-analyzer --text "some text"    Analyse a literal string
  cat file | token-analyzer -          Analyse stdin
  token-analyzer --list-models         Show available models and their settings

Model and pricing (flags override the model's values):
  -m, --model <name>          Model preset (default ${DEFAULT_MODEL}, or "defaultModel" from config)
  -e, --encoding <name>       Tokenizer: ${SUPPORTED_ENCODINGS.join(", ")}
  -p, --price <usd>           Input price in USD per 1M tokens
      --output-price <usd>    Output price in USD per 1M tokens
  -c, --context <tokens>      Context window size in tokens
  -o, --output-tokens <n>     Expected response length; adds output cost and
                              reserves room in the context window (default 0)

Other:
      --config <path>         Config file (default: ./token-analyzer.config.json,
                              then ~/.config/token-analyzer/config.json)
  -s, --show-tokens [n]       Print the first n tokens with their text (default 50)
      --json                  Print the result as JSON
  -h, --help                  Show this help`;

class UsageError extends Error {}

// ---------- input ----------

interface Input {
  label: string; // "File: x" or "Text (inline)" – first line of the report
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

// ---------- flag parsing ----------

/**
 * Parse a numeric flag, failing loudly instead of producing NaN.
 * Returns undefined when the flag was not given, so the model's value is used instead.
 */
function parseNumber(name: string, raw: string | undefined, opts: { positive?: boolean } = {}): number | undefined {
  if (raw === undefined) return undefined;
  // Allow "200_000" or "200,000" for readability.
  const n = Number(raw.replace(/[_,]/g, ""));
  const ok = Number.isFinite(n) && n >= 0 && !(opts.positive && n === 0);
  if (!ok) throw new UsageError(`--${name} must be a ${opts.positive ? "positive" : "non-negative"} number, got "${raw}"`);
  return n;
}

function parseEncoding(raw: string | undefined): TiktokenEncoding | undefined {
  if (raw === undefined) return undefined;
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

function formatReport(input: Input, a: Analysis, s: Settings): string {
  const pct = (a.contextUtilization * 100).toFixed(a.contextUtilization < 0.01 ? 4 : 2);
  const overflow = a.contextUtilization > 1 ? "  ⚠ exceeds context window" : "";
  const lines = [
    input.label,
    `Model: ${s.model}`,
    `UTF-8 bytes: ${int(a.utf8Bytes)}`,
    `Unicode code points: ${int(a.codePoints)}`,
    `Token count: ${int(a.tokenCount)} (${s.encoding})`,
    `Bytes per token: ${a.bytesPerToken.toFixed(2)}`,
    `Estimated input cost: ${formatCost(a.estimatedInputCostUsd)} (at $${s.inputPricePerMillion}/1M input tokens)`,
  ];
  // Output lines only when an expected response length was given; otherwise they would always be $0.
  if (s.outputTokens > 0) {
    lines.push(
      `Estimated output cost: ${formatCost(a.estimatedOutputCostUsd)} ` +
        `(${int(s.outputTokens)} tokens at $${s.outputPricePerMillion}/1M output tokens)`,
      `Estimated total cost: ${formatCost(a.estimatedTotalCostUsd)}`,
      `Context utilization: ${pct}% of ${int(s.contextWindow)} tokens ` +
        `(${int(a.tokenCount)} input + ${int(s.outputTokens)} output)${overflow}`,
    );
  } else {
    lines.push(`Context utilization: ${pct}% of ${int(s.contextWindow)} tokens${overflow}`);
  }
  return lines.join("\n");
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

function formatJson(input: Input, a: Analysis, s: Settings, showTokens: number): string {
  // Leave out the full token-ID array: for a large file it is millions of numbers.
  const { tokens, ...numbers } = a;
  const result: Record<string, unknown> = { input: input.label, settings: s, ...numbers };
  if (showTokens) {
    result.tokens = tokenPieces(tokens.slice(0, showTokens), s.encoding);
  }
  return JSON.stringify(result, null, 2);
}

function formatModelList(loaded: LoadedConfig): string {
  const models = availableModels(loaded.config);
  const defaultName = loaded.config.defaultModel ?? DEFAULT_MODEL;
  const userModels = loaded.config.models ?? {};
  const rows = Object.entries(models).map(([name, m]) => {
    const source = !(name in userModels) ? "built-in" : name in BUILT_IN_MODELS ? "built-in, overridden" : "config";
    return [
      (name === defaultName ? "* " : "  ") + name,
      m.encoding,
      `$${m.inputPricePerMillion}`,
      `$${m.outputPricePerMillion}`,
      int(m.contextWindow),
      source,
    ];
  });
  const headers = ["  model", "encoding", "input/1M", "output/1M", "context", "source"];
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd();
  const configLine = loaded.path
    ? `Config: ${loaded.path}`
    : `Config: none found (looked in ${configSearchPaths().join(", ")})`;
  return [fmt(headers), ...rows.map(fmt), "", "* = default model", configLine].join("\n");
}

// ---------- main ----------

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      text: { type: "string", short: "t" },
      model: { type: "string", short: "m" },
      encoding: { type: "string", short: "e" },
      price: { type: "string", short: "p" },
      "output-price": { type: "string" },
      context: { type: "string", short: "c" },
      "output-tokens": { type: "string", short: "o" },
      config: { type: "string" },
      "list-models": { type: "boolean" },
      "show-tokens": { type: "boolean", short: "s" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(HELP);
    return 0;
  }

  const loaded = loadConfig(values.config);

  if (values["list-models"]) {
    console.log(formatModelList(loaded));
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

  // Flags only override what they name; everything else comes from the model / config.
  const overrides: Overrides = {
    model: values.model,
    encoding: parseEncoding(values.encoding),
    inputPricePerMillion: parseNumber("price", values.price),
    outputPricePerMillion: parseNumber("output-price", values["output-price"]),
    contextWindow: parseNumber("context", values.context, { positive: true }),
    outputTokens: parseNumber("output-tokens", values["output-tokens"]),
  };
  const settings = resolveSettings(overrides, loaded.config);
  const input = readInput(positionals[0], values.text);

  const result = analyze(input.text, {
    encoding: settings.encoding,
    inputPricePerMillion: settings.inputPricePerMillion,
    outputPricePerMillion: settings.outputPricePerMillion,
    contextWindow: settings.contextWindow,
    expectedOutputTokens: settings.outputTokens,
  });

  if (values.json) {
    console.log(formatJson(input, result, settings, showTokens));
  } else {
    console.log(formatReport(input, result, settings));
    if (showTokens) console.log(formatTokens(result, settings.encoding, showTokens));
  }
  return 0;
}

// parseArgs throws errors with codes like ERR_PARSE_ARGS_UNKNOWN_OPTION for bad flags.
const isParseArgsError = (err: unknown) =>
  err instanceof Error && String((err as NodeJS.ErrnoException).code ?? "").startsWith("ERR_PARSE_ARGS");

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  // Usage mistakes get the message + help (exit 2); config problems and runtime errors such as
  // "file not found" get just the message (exit 1).
  const usage = err instanceof UsageError || isParseArgsError(err);
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`token-analyzer: ${msg}`);
  if (usage) console.error(`\n${HELP}`);
  process.exitCode = usage ? 2 : 1;
}
