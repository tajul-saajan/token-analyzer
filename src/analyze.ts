// Core analysis: pure functions with no I/O, so they are easy to test and reason about.
//
// Three different ways to measure "how long is this text":
//   1. UTF-8 bytes        – what goes over the wire / sits on disk.
//   2. Unicode code points – what a human would loosely call "characters".
//   3. Tokens             – what the model actually sees and what you are billed for.
// The interesting part of this tool is the *ratio* between them.

import { getEncoding, type Tiktoken, type TiktokenEncoding } from "js-tiktoken";

export type { TiktokenEncoding };

// The encodings js-tiktoken ships with. Listed here so the CLI can validate user input.
export const SUPPORTED_ENCODINGS: readonly TiktokenEncoding[] = [
  "o200k_base", // GPT-4o, GPT-4.1, o-series
  "cl100k_base", // GPT-4, GPT-3.5-turbo, text-embedding-3
  "p50k_base", // Codex / text-davinci-002/003
  "r50k_base", // GPT-3 (davinci)
  "gpt2",
];

export interface AnalysisOptions {
  encoding: TiktokenEncoding;
  /** USD per 1 million input tokens. Providers price per million, so we do too. */
  inputPricePerMillion: number;
  /** Maximum tokens the model accepts in one request (its context window). */
  contextWindow: number;
  /** USD per 1M output tokens. Optional: 0 when you only care about input. */
  outputPricePerMillion?: number;
  /**
   * How many tokens you expect the model to generate. They cost the output price AND take up
   * room in the same context window as the input, so they are counted in utilization too.
   */
  expectedOutputTokens?: number;
}

export interface Analysis {
  utf8Bytes: number;
  codePoints: number;
  tokenCount: number;
  bytesPerToken: number;
  estimatedInputCostUsd: number;
  estimatedOutputCostUsd: number;
  estimatedTotalCostUsd: number;
  /** (input tokens + expected output tokens) / context window. 0..1, above 1 = does not fit. */
  contextUtilization: number;
  tokens: number[];
}

// Loading an encoding parses a ~2–4 MB rank table (byte sequence -> token id).
// That is expensive, so we cache one instance per encoding name.
const encoderCache = new Map<TiktokenEncoding, Tiktoken>();

export function getEncoder(encoding: TiktokenEncoding): Tiktoken {
  let enc = encoderCache.get(encoding);
  if (!enc) {
    enc = getEncoding(encoding);
    encoderCache.set(encoding, enc);
  }
  return enc;
}

/** Number of bytes when the string is encoded as UTF-8. */
export function countUtf8Bytes(text: string): number {
  // JS strings are UTF-16 internally, so text.length is NOT the byte count.
  // TextEncoder always produces UTF-8, which is what files and HTTP bodies use.
  return new TextEncoder().encode(text).length;
}

/** Number of Unicode code points. */
export function countCodePoints(text: string): number {
  // text.length counts UTF-16 *code units*: an emoji like "😀" is 2 units but 1 code point.
  // The string iterator (used by spread / for..of) walks code points, so this is correct.
  // Note: a code point is still not a "visible character" – e.g. the Bengali "ক্ষ" is
  // 3 code points (ক + ্ + ষ) that render as one glyph (a grapheme cluster).
  let n = 0;
  for (const _ of text) n++;
  return n;
}

export function tokenize(text: string, encoding: TiktokenEncoding): number[] {
  // encode(text, allowedSpecial, disallowedSpecial)
  // By default js-tiktoken THROWS if the text contains a special token string such as
  // "<|endoftext|>". We are analysing arbitrary files, not building a prompt, so we pass
  // [] for both: special-token strings are tokenized as ordinary text, never as control tokens.
  return getEncoder(encoding).encode(text, [], []);
}

export function analyze(text: string, opts: AnalysisOptions): Analysis {
  const tokens = tokenize(text, opts.encoding);
  const tokenCount = tokens.length;
  const utf8Bytes = countUtf8Bytes(text);
  const outputTokens = opts.expectedOutputTokens ?? 0;

  // Price is quoted per 1M tokens: cost = tokens × price ÷ 1,000,000.
  // Multiply first, divide last: tokens / 1e6 is usually not exactly representable in binary
  // floating point, and multiplying that error by the price shows up as 0.0000049999999999999996.
  const inputCost = (tokenCount * opts.inputPricePerMillion) / 1_000_000;
  const outputCost = (outputTokens * (opts.outputPricePerMillion ?? 0)) / 1_000_000;

  return {
    utf8Bytes,
    codePoints: countCodePoints(text),
    tokenCount,
    // Higher = the tokenizer compresses this text well (common English is ~4+).
    // Guard against division by zero for empty input.
    bytesPerToken: tokenCount === 0 ? 0 : utf8Bytes / tokenCount,
    estimatedInputCostUsd: inputCost,
    estimatedOutputCostUsd: outputCost,
    estimatedTotalCostUsd: inputCost + outputCost,
    contextUtilization: opts.contextWindow > 0 ? (tokenCount + outputTokens) / opts.contextWindow : 0,
    tokens,
  };
}

export interface TokenPiece {
  id: number;
  text: string;
  /** true when this token is only part of a multi-byte character (cannot be shown alone). */
  partial: boolean;
}

/**
 * Decode tokens one at a time so you can SEE the boundaries the tokenizer chose.
 *
 * BPE tokens are byte sequences, not characters. A Bengali letter is 3 UTF-8 bytes and
 * may be split across two tokens; decoding such a fragment alone yields U+FFFD (�).
 * We mark those as `partial` rather than hide them – that split is the lesson.
 */
export function tokenPieces(tokens: number[], encoding: TiktokenEncoding): TokenPiece[] {
  const enc = getEncoder(encoding);
  return tokens.map((id) => {
    const text = enc.decode([id]);
    return { id, text, partial: text.includes("\uFFFD") };
  });
}
