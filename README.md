# token-analyzer

A small command-line tool for learning how LLM tokenizers see text. Give it a file or a string
and it reports UTF-8 bytes, Unicode code points, token count, bytes per token, estimated
input cost and how much of a model's context window the input would fill. It can also print
the individual tokens so you can see where the tokenizer cut the text.

```console
$ token-analyzer ./samples/service.ts

File: samples/service.ts
UTF-8 bytes: 779
Unicode code points: 779
Token count: 186 (o200k_base)
Bytes per token: 4.19
Estimated input cost: $0.000465 (at $2.5/1M tokens)
Context utilization: 0.1453% of 128,000 tokens
```

What the measurements show (English vs Bengali, readable vs abbreviated identifiers, JSON
and logs, cost and context) is written up in
**[docs/01-tokenization-findings-21-12-26-13-06.md](docs/01-tokenization-findings-21-12-26-13-06.md)**.

- [Quick start](#quick-start)
- [Usage](#usage)
- [Project layout](#project-layout)
- [How it works](#how-it-works)
- [Design decisions](#design-decisions)
- [Limitations](#limitations)

---

## Quick start

Requires Node.js 22 or later.

```bash
npm install
npm run analyze -- samples/english.txt          # run from source, no build needed
```

To use `token-analyzer` as a command from any folder:

```bash
npm run build        # compile src/ to dist/
npm link             # put `token-analyzer` on your PATH (points at dist/cli.js)
token-analyzer ~/some/other/file.json
```

After changing anything in `src/`, run `npm run build` again. The global command runs the
compiled `dist/`, not the source. `npm unlink -g token-analyzer` removes the command.

To reproduce the comparisons in the findings document:

```bash
npm run gen:samples  # random identifiers + large JSON and log files
npm run compare      # prints every comparison table
```

---

## Usage

```
token-analyzer <file>                Analyse a file
token-analyzer --text "some text"    Analyse a literal string
cat file | token-analyzer -          Analyse stdin

Options:
  -e, --encoding <name>   Tokenizer encoding (default o200k_base)
                          one of: o200k_base, cl100k_base, p50k_base, r50k_base, gpt2
  -p, --price <usd>       Input price in USD per 1M tokens (default 2.5)
  -c, --context <tokens>  Context window size in tokens (default 128000)
  -s, --show-tokens [n]   Print the first n tokens with their text (default 50)
  -h, --help              Show this help
```

When running from source, put the arguments after `--` so npm passes them on:
`npm run analyze -- <file> [options]`.

### Examples

```bash
# Which model's tokenizer? o200k_base = GPT-4o / GPT-4.1 / o-series, cl100k_base = GPT-4
token-analyzer samples/bengali.txt --encoding cl100k_base

# Model with a different price and window (e.g. $3 per 1M input tokens, 200k window)
token-analyzer samples/large/orders.json --price 3 --context 200_000

# See exactly where the tokens are cut
token-analyzer --text "calculateMonthlyRevenue calcMthRev" --show-tokens
```

`--show-tokens` prints each token's index, ID and text. The text is JSON-quoted so spaces and
newlines are visible:

```
Tokens (index, id, text):
     0   58453  "calculate"
     1   55539  "Monthly"
     2  112327  "Revenue"
     3   25691  " calc"
     4      44  "M"
     5     404  "th"
     6   46580  "Rev"
```

A token shown as `<partial UTF-8 byte(s)>` holds only part of a multi-byte character, such as
one byte of a 3-byte Bengali letter. That is normal for byte-level tokenizers and is explained
in the findings document.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Runtime error, e.g. the file does not exist |
| `2` | Usage error, e.g. an unknown encoding or a non-numeric `--price`; help is printed |

---

## Project layout

```
src/
  analyze.ts                    core: counting, tokenizing, cost and context maths (no I/O)
  cli.ts                        command line: flags, reading input, formatting the report
scripts/
  generate-large-samples.ts     npm run gen:samples – random identifiers, large JSON and log
  compare.ts                    npm run compare – all assignment comparisons as tables
samples/
  english.txt, bengali.txt      the same paragraph in two languages
  service.ts                    a small TypeScript service
  identifiers-*.txt             readable / abbreviated / random identifiers (12 each)
  large/                        generated, git-ignored: orders.json, orders.min.json, app.log
docs/
  01-tokenization-findings-…md  results and explanations
tsconfig.json                   type-checking for src/ and scripts/ (no output)
tsconfig.build.json             compiles src/ into dist/ for the global command
```

### npm scripts

| Script | What it does |
|---|---|
| `npm run analyze -- <args>` | Runs `src/cli.ts` directly with `tsx` (no build) |
| `npm run build` | Compiles `src/` to `dist/` with `tsc -p tsconfig.build.json` |
| `npm run typecheck` | Type-checks `src/` and `scripts/` without writing files |
| `npm run gen:samples` | Generates the random and large samples |
| `npm run compare` | Prints all comparison tables |

### Dependencies

| Package | Why |
|---|---|
| `js-tiktoken` | Pure-JavaScript port of OpenAI's `tiktoken`, with the real vocabularies. No native code or WebAssembly, so it installs anywhere. |
| `tsx` (dev) | Runs TypeScript directly during development, so there's no build step while experimenting. |
| `typescript` (dev) | Type-checking, and compiling to `dist/` for the global command. |
| `@types/node` (dev) | Types for `node:fs`, `node:util` etc. |

---

## How it works

The code is split so that all the logic you want to understand is in one file with no I/O
(`src/analyze.ts`), and everything to do with the terminal is in another (`src/cli.ts`).

### `src/analyze.ts`: the measurements

**`countUtf8Bytes(text)`** uses `new TextEncoder().encode(text).length`. JavaScript strings
are UTF-16 internally, so `text.length` is neither bytes nor characters. `TextEncoder`
always produces UTF-8, the encoding used by files and HTTP bodies.

**`countCodePoints(text)`** counts with `for (const _ of text)`. The string iterator walks
code points, so an emoji (2 UTF-16 units) counts as 1. A plain loop is used rather than
`[...text].length` so a multi-megabyte file does not create a multi-million-element array
just to count it.

**`getEncoder(encoding)`** loads the vocabulary for an encoding (`getEncoding("o200k_base")`).
That parses a rank table with 100k–200k entries, which is slow, so each encoder is cached in
a `Map` and built only once per process. This matters in `compare.ts`, which tokenizes many
texts.

**`tokenize(text, encoding)`** calls `encoder.encode(text, [], [])`. The two empty arrays are
`allowedSpecial` and `disallowedSpecial`. By default `js-tiktoken` *throws* if the text
contains a special-token string such as `<|endoftext|>`. Passing `[]` for both means those
strings are tokenized as ordinary characters. We are measuring arbitrary files, which may
legitimately contain such text (this README does), so we never want to crash on them or treat
them as control tokens.

**`analyze(text, options)`** combines the counts into the report:

```ts
bytesPerToken          = tokenCount === 0 ? 0 : utf8Bytes / tokenCount
estimatedInputCostUsd  = (tokenCount / 1_000_000) * inputPricePerMillion
contextUtilization     = contextWindow > 0 ? tokenCount / contextWindow : 0
```

- **Bytes per token** shows how well the tokenizer compresses this kind of text: ~5 for
  English prose, under 2 for random strings. The guard avoids `NaN` for an empty file.
- **Cost** divides by one million first because providers quote prices per 1M tokens.
- **Utilization** is a fraction (`0.5` = 50%) and may exceed 1, which the CLI flags with
  `⚠ exceeds context window`.

**`tokenPieces(tokens, encoding)`** decodes each token *on its own*, which is what
`--show-tokens` prints. Tokens are byte sequences, so a token can hold half a character.
Decoding it alone produces U+FFFD (`�`), and the function marks such pieces `partial: true`
instead of hiding them, because that split is part of what you are trying to see.

### `src/cli.ts`: the command line

1. **Shebang.** The first line, `#!/usr/bin/env node`, lets the shell run the compiled
   `dist/cli.js` directly. `tsc` keeps it in the output, and `tsx` ignores it.
2. **`parseArgs` from `node:util`** handles the flags. It is built into Node, so no argument
   parsing library is needed. It has no "flag with an optional value", so `--show-tokens 20`
   arrives as a boolean plus a positional `"20"`. The code takes a plain-number positional as
   the count, but only if another input (a file or `--text`) is still left, so a file named
   `20` still works on its own.
3. **`readInput()`** picks the source: `--text` wins, then `-` reads stdin (`readFileSync(0)`,
   file descriptor 0 is stdin), then a file path. Files are read as UTF-8. The label shows a
   short relative path for files under the current folder and the absolute path otherwise,
   because `../../../..` is harder to read than an absolute path.
4. **Validation.** `parseNumber()` rejects anything that is not a finite, non-negative number,
   so `--price abc` fails clearly instead of reporting a cost of `NaN`. It accepts `200_000`
   and `200,000` for readability. `parseEncoding()` checks the name against
   `SUPPORTED_ENCODINGS`.
5. **Formatting.** Integers get thousands separators. Costs below one cent get six decimals
   so they do not round to `$0.0000`. Utilization below 1% gets four decimals for the same
   reason.
6. **Errors.** Usage mistakes throw a `UsageError` and print the help with exit code 2. Other
   errors (file not found, permission denied) print just the message with exit code 1.
   `process.exitCode` is set rather than calling `process.exit()`, so output is never cut off
   before it is flushed.

### Defaults

| Setting | Default | Source |
|---|---|---|
| Encoding | `o200k_base` | The tokenizer of GPT-4o and later OpenAI models |
| Price | $2.50 per 1M input tokens | GPT-4o's published input price at the time of writing |
| Context | 128,000 tokens | GPT-4o's context window |

Prices change often. Pass `--price` and `--context` for the model you actually use.

---

## Design decisions

**Why TypeScript and `js-tiktoken`, not Python and `tiktoken`?** The tool analyses TypeScript
among other things, the machine had Node 22 but only Python 3.9, and `js-tiktoken` uses the
same vocabularies as OpenAI's Python `tiktoken`, so the counts are identical.

**Why OpenAI encodings?** They are the widely used tokenizers whose vocabularies are
published, so counts are exact and the token boundaries can be inspected. Claude's tokenizer
is not published. See [Limitations](#limitations).

**Why compile to `dist/` instead of running TypeScript at runtime?** So `token-analyzer` works
from any folder. A shebang like `#!/usr/bin/env -S npx tsx` looks for `tsx` relative to the
folder you run it in, so outside this repository it would prompt to download it. Compiled
JavaScript needs only Node. The source imports `./analyze.ts` (so `tsx` can run it
directly), and `rewriteRelativeImportExtensions` in `tsconfig.build.json` rewrites that to
`./analyze.js` in the output.

**Why two tsconfig files?** `tsconfig.json` type-checks everything (`src/` and `scripts/`) and
writes nothing. `tsconfig.build.json` extends it and compiles only `src/`, because the scripts
are development tools, not part of the command.

**Why a seeded random generator for the samples?** `Math.random()` cannot be seeded, so every
run would produce different files and different numbers. `mulberry32(42)` makes the
generated samples, and so the numbers in the findings document, identical on every run.

---

## Limitations

- **Token counts are exact only for OpenAI models.** Other providers use different tokenizers.
  For Claude the numbers are an approximation. Anthropic's token-counting API gives exact
  counts for Claude models.
- **Input cost only.** Output tokens, usually priced several times higher, and per-message
  formatting tokens of chat APIs are not included.
- **Text files only.** Input is decoded as UTF-8, and invalid bytes become U+FFFD.
- **Whole file in memory.** Fine for files of tens of MB. The 3.5 MB sample log takes about
  0.8 seconds, including Node start-up.
