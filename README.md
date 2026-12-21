# token-analyzer

A small command-line tool for learning how LLM tokenizers see text. Give it a file or a string
and it reports UTF-8 bytes, Unicode code points, token count, bytes per token, estimated
cost and how much of a model's context window the input would fill. It can also print
the individual tokens so you can see where the tokenizer cut the text.

```console
$ token-analyzer ./samples/service.ts

File: samples/service.ts
Model: gpt-4o
UTF-8 bytes: 779
Unicode code points: 779
Token count: 186 (o200k_base)
Bytes per token: 4.19
Estimated input cost: $0.000465 (at $2.5/1M input tokens)
Context utilization: 0.1453% of 128,000 tokens
```

The model, prices, context window and expected response length are all configurable, with
flags, model presets or a config file. See [Configuration](#configuration).

What the measurements show (English vs Bengali, readable vs abbreviated identifiers, JSON
and logs, input and output cost, context) is summarised in [Key findings](#key-findings) and
written up in full in
**[docs/01-tokenization-findings-21-12-26-13-06.md](docs/01-tokenization-findings-21-12-26-13-06.md)**.

Applying those numbers to agent design (a 500k-token repository: load all of it into a 1M
window, or select context for a 128k one?) is worked through in
**[docs/02-context-strategy-reasoning-21-12-26-13-51.md](docs/02-context-strategy-reasoning-21-12-26-13-51.md)**.

- [Key findings](#key-findings)
- [Quick start](#quick-start)
- [Usage](#usage)
- [Configuration](#configuration)
- [Project layout](#project-layout)
- [How it works](#how-it-works)
- [Design decisions](#design-decisions)
- [Limitations](#limitations)
- [Future improvements](#future-improvements)

---

## Key findings

Measured with this tool on the samples in `samples/`. Explanations and the full tables are in
the [findings document](docs/01-tokenization-findings-21-12-26-13-06.md).

**Tokens depend on the tokenizer, not just the text.**

| Text | Bytes | Tokens `cl100k_base` | Tokens `o200k_base` |
|---|---:|---:|---:|
| English paragraph | 300 | 61 | 61 |
| Same paragraph in Bengali | 715 | 346 | 92 |
| Readable identifiers (12) | 282 | 55 | 56 |
| Abbreviated identifiers (12) | 147 | 67 | 64 |
| Random strings, same lengths (12) | 282 | 211 | 199 |

- **Language.** Bengali costs 5.7× more than English with the older `cl100k_base`, and still
  1.5× more with `o200k_base`, for the same meaning.
- **Identifiers.** Abbreviations are 48% shorter but use *more* tokens than readable names.
  The tokenizer rewards common words, not short ones.
- **Structured data and logs.** Minifying JSON removed 31% of its tokens. A UUID costs about
  21 tokens. In a typical log line, 59 of 72 tokens were timestamps and IDs.

**Output usually costs 4× input, so which side dominates depends on the request's shape.**
With a 2,000-token answer (`--output-tokens 2000`):

| Input | Model | Input cost | Output cost | Total | Output share |
|---|---|---:|---:|---:|---:|
| `service.ts` (186 tokens) | `gpt-4o` | $0.000465 | $0.0200 | $0.0205 | 97.7% |
| `service.ts` (186 tokens) | `gpt-4o-mini` | $0.000028 | $0.0012 | $0.0012 | 97.7% |
| `orders.min.json` (650,476 tokens) | `gpt-4o` | $1.6262 | $0.0200 | $1.6462 | 1.2% |
| `orders.min.json` (650,476 tokens) | `gpt-4.1` | $1.3010 | $0.0160 | $1.3170 | 1.2% |

- **Small input, normal answer: output dominates.** Ask for concise answers. On `gpt-4o`, a
  4,000-token answer about `service.ts` costs 7.4× as much as a 500-token one.
- **Large input, short answer: input dominates.** Shrink what you send: minify, filter, strip
  IDs.
- **Output costs as much as input once it reaches a quarter of the input's length**
  (with a 4× price ratio). The output share is the same on every built-in model because they
  all have that ratio. The totals differ: `gpt-4o-mini` is about 17× cheaper than `gpt-4o`.
- **The answer shares the context window.** `orders.min.json` fills 62% of `gpt-4.1`'s
  1,047,576-token window on its own, but 100.28% with a 400,000-token answer reserved, which
  would not fit.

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
token-analyzer --list-models         Show available models and their settings

Model and pricing (flags override the model's values):
  -m, --model <name>          Model preset (default gpt-4o, or "defaultModel" from config)
  -e, --encoding <name>       Tokenizer: o200k_base, cl100k_base, p50k_base, r50k_base, gpt2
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
  -h, --help                  Show this help
```

When running from source, put the arguments after `--` so npm passes them on:
`npm run analyze -- <file> [options]`. Numbers may be written as `200_000` or `200,000`.

### Examples

```bash
# Switch model: encoding, prices and context window change together
token-analyzer samples/large/orders.json --model gpt-4.1

# Estimate a full request: the input file plus an expected 2,000-token answer
token-analyzer samples/service.ts --model gpt-4o-mini --output-tokens 2000

# Override just one value of a model, e.g. a negotiated price or a smaller window
token-analyzer samples/large/app.log --model gpt-4o --price 2 --context 64_000

# Compare tokenizers on the same text
token-analyzer samples/bengali.txt --encoding cl100k_base

# See exactly where the tokens are cut
token-analyzer --text "calculateMonthlyRevenue calcMthRev" --show-tokens

# Machine-readable output, e.g. for scripts or jq
token-analyzer samples/english.txt --json
```

With `--output-tokens`, the report gains output and total cost lines, and the context
utilization includes the reserved output, because the response has to fit in the same
window as the input:

```
Estimated input cost: $0.000372 (at $2/1M input tokens)
Estimated output cost: $0.0160 (2,000 tokens at $8/1M output tokens)
Estimated total cost: $0.0164
Context utilization: 0.2087% of 1,047,576 tokens (186 input + 2,000 output)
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
| `1` | Config problem, e.g. invalid JSON, an unknown model or a missing model field |
| `2` | Usage error, e.g. an unknown flag or encoding, or a non-numeric `--price`; help is printed |

---

## Configuration

Settings come from three places. The higher one wins, and each flag only overrides the
single value it names:

1. **Flags:** `--price`, `--output-price`, `--context`, `--encoding`, `--output-tokens`
2. **The selected model:** `--model`, else `defaultModel` from the config file, else `gpt-4o`
3. **Top-level config values:** currently only `outputTokens`

### Built-in models

| Model | Encoding | Input / 1M | Output / 1M | Context |
|---|---|---:|---:|---:|
| `gpt-4o` (default) | `o200k_base` | $2.50 | $10.00 | 128,000 |
| `gpt-4o-mini` | `o200k_base` | $0.15 | $0.60 | 128,000 |
| `gpt-4.1` | `o200k_base` | $2.00 | $8.00 | 1,047,576 |

These are OpenAI's Standard-tier list prices, checked in December 2026. Only models whose
tokenizer this tool ships are built in, so their token counts are exact. Prices change: correct
them in a config file instead of editing the code.

### Config file

The first file found is used:

1. the path given with `--config <path>` (must exist)
2. `./token-analyzer.config.json` in the current folder
3. `~/.config/token-analyzer/config.json` (or `$XDG_CONFIG_HOME/token-analyzer/config.json`)

Every field is optional. See
[`token-analyzer.config.example.json`](token-analyzer.config.example.json):

```json
{
  "defaultModel": "gpt-4o-mini",
  "outputTokens": 1000,
  "models": {
    "gpt-4o": { "inputPricePerMillion": 2.5 },
    "gpt-4-legacy": {
      "encoding": "cl100k_base",
      "inputPricePerMillion": 30,
      "outputPricePerMillion": 60,
      "contextWindow": 8192
    }
  }
}
```

| Field | Meaning |
|---|---|
| `defaultModel` | Model used when `--model` is not given |
| `outputTokens` | Default expected response length (0 = input cost only) |
| `models.<name>` | A new model (all four fields required) or an override of a built-in one (only the fields that change) |
| `encoding` | One of the supported tokenizer encodings |
| `inputPricePerMillion` / `outputPricePerMillion` | USD per 1M tokens, ≥ 0 |
| `contextWindow` | Tokens, > 0 |

`token-analyzer --list-models` shows every model with its values, where it came from
(`built-in`, `built-in, overridden` or `config`), the default, and which config file was
loaded. Mistakes in the file, such as `"contextWindow": "128k"`, a misspelled field name or
a new model missing a field, are reported with the file and field name instead of producing
wrong numbers.

To estimate a model from another provider, add it with the closest encoding. The cost and
context maths will be right for the token count shown, but the count itself is only an
approximation of that provider's tokenizer.

---

## Project layout

```
src/
  analyze.ts                    core: counting, tokenizing, cost and context maths (no I/O)
  config.ts                     model presets, config file loading/validation, precedence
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
  02-context-strategy-reasoning-…md   reasoning exercise: full-repo vs selective context for agents
token-analyzer.config.example.json   example config file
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

The code is split by responsibility. The measurements have no I/O and live in
`src/analyze.ts`. Deciding *which* model, prices and window to use is in `src/config.ts`.
Everything to do with the terminal is in `src/cli.ts`.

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
estimatedInputCostUsd  = (tokenCount * inputPricePerMillion) / 1_000_000
estimatedOutputCostUsd = (expectedOutputTokens * outputPricePerMillion) / 1_000_000
estimatedTotalCostUsd  = input cost + output cost
contextUtilization     = (tokenCount + expectedOutputTokens) / contextWindow
```

- **Bytes per token** shows how well the tokenizer compresses this kind of text: ~5 for
  English prose, under 2 for random strings. The guard avoids `NaN` for an empty file.
- **Cost** divides by one million because providers quote prices per 1M tokens. It
  multiplies *first* and divides *last*: `2 / 1_000_000` is not exactly representable in
  binary floating point, and multiplying that tiny error by the price shows up as
  `0.0000049999999999999996` instead of `0.000005`.
- **Output tokens** are optional and default to 0. They are priced separately (usually several
  times the input price) and they **share the context window** with the input, so they are
  added to utilization: a model with a 128k window cannot read 127k tokens and then write a
  2k-token answer.
- **Utilization** is a fraction (`0.5` = 50%) and may exceed 1, which the CLI flags with
  `⚠ exceeds context window`.

**`tokenPieces(tokens, encoding)`** decodes each token *on its own*, which is what
`--show-tokens` prints. Tokens are byte sequences, so a token can hold half a character.
Decoding it alone produces U+FFFD (`�`), and the function marks such pieces `partial: true`
instead of hiding them, because that split is part of what you are trying to see.

### `src/config.ts`: which settings to use

**`ModelProfile`** bundles the four values that change together when you switch models:
`encoding`, `inputPricePerMillion`, `outputPricePerMillion` and `contextWindow`.
`BUILT_IN_MODELS` holds the presets.

**`loadConfig(explicitPath?)`** finds the config file. An explicit `--config` path must exist
(a typo should fail, not be silently ignored). The default locations are optional: no file
simply means built-in values. `XDG_CONFIG_HOME` is the standard Linux/macOS variable for
where user configuration lives, defaulting to `~/.config`.

**`validateConfig()`** checks every field by hand instead of trusting the JSON's shape: types,
non-negative prices, a positive context window, a supported encoding, and no unknown field
names. JSON has no schema of its own, so without these checks `"contextWindow": "128k"` would
turn into `NaN` deep inside the maths, and a misspelled `"inputPrice"` would be silently
ignored. Each error names the file and the field. A `"$comment"` key is allowed, because JSON
has no comments.

**`availableModels(config)`** merges the config's models over the built-ins with object
spread: `{ ...BUILT_IN_MODELS[name], ...partial }`. Later keys win, so overriding a built-in
only needs the fields that change. A brand-new model has nothing to merge with, so it must
supply all four fields, and the function checks that.

**`resolveSettings(overrides, config)`** applies the precedence. It picks the model
(`--model`, then `defaultModel`, then `gpt-4o`), then takes each value from the flag if given,
otherwise from the model. It uses `??` rather than `||` throughout: `||` treats `0` as
"missing", so `--price 0` for a free local model would wrongly fall back to the model's price.

### `src/cli.ts`: the command line

1. **Shebang.** The first line, `#!/usr/bin/env node`, lets the shell run the compiled
   `dist/cli.js` directly. `tsc` keeps it in the output, and `tsx` ignores it.
2. **`parseArgs` from `node:util`** handles the flags. It is built into Node, so no argument
   parsing library is needed. It has no "flag with an optional value", so `--show-tokens 20`
   arrives as a boolean plus a positional `"20"`. The code takes a plain-number positional as
   the count, but only if another input (a file or `--text`) is still left, so a file named
   `20` still works on its own.
3. **Overrides.** Each flag is parsed into `undefined` when absent, not into a default
   value. That distinction is what lets `resolveSettings()` know which values the user chose
   and which should come from the model.
4. **`readInput()`** picks the source: `--text` wins, then `-` reads stdin (`readFileSync(0)`,
   file descriptor 0 is stdin), then a file path. Files are read as UTF-8. The label shows a
   short relative path for files under the current folder and the absolute path otherwise,
   because `../../../..` is harder to read than an absolute path.
5. **Validation.** `parseNumber()` rejects anything that is not a finite, non-negative number
   (positive for `--context`), so `--price abc` fails clearly instead of reporting a cost of
   `NaN`. It accepts `200_000` and `200,000` for readability. `parseEncoding()` checks the
   name against `SUPPORTED_ENCODINGS`.
6. **Formatting.** Integers get thousands separators. Costs below one cent get six decimals
   so they do not round to `$0.0000`. Utilization below 1% gets four decimals for the same
   reason. The output cost lines appear only when `--output-tokens` (or `outputTokens` in the
   config) is above 0. Otherwise they would always say `$0`.
7. **`--json`** prints the settings actually used plus every number, without the full
   token-ID array, which for a large file would be millions of numbers. With `--show-tokens`
   it includes the first n token pieces.
8. **Errors.** Usage mistakes (`UsageError`, or `parseArgs` errors such as an unknown flag,
   recognised by their `ERR_PARSE_ARGS_*` code) print the help with exit code 2. Config and
   runtime errors (invalid config, file not found) print just the message with exit code 1.
   `process.exitCode` is set rather than calling `process.exit()`, so output is never cut off
   before it is flushed.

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

**Why a JSON config file and not YAML or environment variables?** JSON is parsed by Node
with no dependency. A file holds a whole table of models, which environment variables do not
do well. Flags cover one-off changes, and the file covers the settings you always want.

**Why are prices data and not code?** They change several times a year. Keeping them in
`BUILT_IN_MODELS` as plain values, overridable per field from a config file, means a price
change never requires editing logic.

**Why a seeded random generator for the samples?** `Math.random()` cannot be seeded, so every
run would produce different files and different numbers. `mulberry32(42)` makes the
generated samples, and so the numbers in the findings document, identical on every run.

---

## Limitations

- **Token counts are exact only for OpenAI models.** Other providers use different tokenizers.
  For Claude the numbers are an approximation. Anthropic's token-counting API gives exact
  counts for Claude models.
- **Output cost is an estimate you supply.** The tool cannot know how long a response will be.
  `--output-tokens` is your guess. Per-message formatting tokens of chat APIs, system prompts,
  tool definitions, prompt caching and batch discounts are not included.
- **Built-in prices go stale.** They were checked in December 2026. Correct them in a config
  file when they change.
- **Text files only.** Input is decoded as UTF-8, and invalid bytes become U+FFFD.
- **Whole file in memory.** Fine for files of tens of MB. The 3.5 MB sample log takes about
  0.8 seconds, including Node start-up.

---

## Future improvements

The top five by **return on effort**: what each would teach or enable, against how much work
it is. Effort is relative: **S** is an hour or two on top of the existing code, **M** is a new
module of its own.

| # | Improvement | Effort | Return |
|---|---|:---:|---|
| 1 | Directory mode | S | Answers "how big is this repo, and what takes up the space?" |
| 2 | Token visualizer | S–M | Makes token boundaries visible at a glance |
| 3 | Agent-loop cost simulator | S | Turns multi-iteration cost reasoning into one command |
| 4 | Build a BPE tokenizer from scratch | M | Explains *why* tokens split where they do |
| 5 | Exact Claude token counts | S–M | Real numbers for a second provider's tokenizer |

1. **Directory mode.** `token-analyzer ./src` would report total tokens plus a per-file
   breakdown sorted by size, skipping what `.gitignore` excludes. The counting already exists,
   so this is mostly walking a folder and summing the results. It automates the repository
   measurement in [doc 02, section 3](docs/02-context-strategy-reasoning-21-12-26-13-51.md#3-measured-what-a-repositorys-tokens-are-made-of),
   which found that only 18% of this repository's tokens are source code.
2. **Token visualizer.** An HTML page that colours each token, with its ID shown on hover.
   A Bengali sentence or a UUID cut into coloured pieces shows more than any table.
   `tokenPieces()` already returns everything the page needs, so the work is presentation.
3. **Agent-loop cost simulator.** For example
   `npm run simulate -- --iterations 20 --history-growth 3000 --base 505000`, comparing
   context strategies including cached-input pricing. It needs a `cachedInputPricePerMillion`
   field in model profiles (OpenAI Standard tier, December 2026: $1.25 `gpt-4o`, $0.075
   `gpt-4o-mini`, $0.50 `gpt-4.1` per 1M tokens). It automates the Q3 calculation in
   [doc 02](docs/02-context-strategy-reasoning-21-12-26-13-51.md#q3-what-happens-to-cumulative-token-consumption-over-20-agent-iterations).
4. **Build a BPE tokenizer from scratch.** Start from raw bytes, count adjacent pairs, merge
   the most frequent pair, repeat, and compare the learned vocabulary with `o200k_base` on the
   same samples. This is more work than the others, but it is the most "first principles"
   item: the tool currently *uses* a tokenizer, and this would show how one is *made*.
5. **Exact Claude token counts.** Anthropic's token-counting API returns exact counts for
   Claude models, whose tokenizer is not published. Comparing them with `o200k_base` on the
   Bengali, identifier and JSON samples would show how much tokenizers differ between
   providers. It needs an API key, read from an environment variable and never committed.

Smaller items are not listed here: consistent exit codes, formatting prices as `$2.50`, sharing
the price between `compare.ts` and the built-in models, warning about binary input, and a grapheme count line.
