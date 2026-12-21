# Tokenization findings

What this tool measured, why the numbers come out the way they do, and what that means when
building on LLMs. Every number below comes from a real run of this repository. See
[Reproducing the results](#9-reproducing-the-results) to run it yourself.

- [1. Four ways to measure text](#1-four-ways-to-measure-text)
- [2. How a BPE tokenizer works](#2-how-a-bpe-tokenizer-works)
- [3. English vs Bengali vs TypeScript](#3-english-vs-bengali-vs-typescript)
- [4. Readable vs abbreviated vs random identifiers](#4-readable-vs-abbreviated-vs-random-identifiers)
- [5. Source file vs large JSON vs log](#5-source-file-vs-large-json-vs-log)
- [6. Cost and context utilization](#6-cost-and-context-utilization)
- [7. Practical takeaways](#7-practical-takeaways)
- [8. Caveats and limits](#8-caveats-and-limits)
- [9. Reproducing the results](#9-reproducing-the-results)
- [10. Exercises to try next](#10-exercises-to-try-next)

---

## 1. Four ways to measure text

"How long is this text?" has at least four different answers:

| Unit | What it is | How this tool gets it |
|---|---|---|
| **UTF-8 bytes** | What is stored on disk and sent over HTTP | `new TextEncoder().encode(text).length` |
| **Code points** | Unicode's numbered characters, e.g. `আ` = U+0986 | iterate the string with `for…of` |
| **Grapheme clusters** | What a reader sees as one "letter" | `Intl.Segmenter` (not reported by the CLI) |
| **Tokens** | The integer IDs the model actually receives | `js-tiktoken` `encode()` |

### Bytes vs code points

UTF-8 is a variable-length encoding: a code point takes 1 to 4 bytes depending on its number.

| Code point range | Bytes | Examples |
|---|---|---|
| U+0000 – U+007F | 1 | ASCII: `a`, `{`, space, newline |
| U+0080 – U+07FF | 2 | Latin accents `é`, Greek, Arabic, Hebrew |
| U+0800 – U+FFFF | 3 | **Bengali** (U+0980–U+09FF), Devanagari, Chinese, Japanese |
| U+10000 and up | 4 | Emoji `😀`, rare scripts |

That is why `english.txt` has 300 bytes **and** 300 code points (pure ASCII), while
`bengali.txt` has 715 bytes but only 271 code points. It contains 218 Bengali code points and
4 full stops (`।`, the danda, U+0964), all at 3 bytes each, plus 49 ASCII spaces and
punctuation marks: (218 + 4) × 3 + 49 = 715.

### Why not `string.length`?

JavaScript strings are stored as **UTF-16 code units**, so `.length` counts neither bytes nor
code points. `"😀".length` is `2`, even though it is 1 code point and 4 UTF-8 bytes. For
Bengali, every code point fits in one UTF-16 unit, so `.length` happens to match the code-point
count, which makes the bug easy to miss until someone pastes an emoji.

### Code points vs what you see

A code point is still not a visible character. `ক্ষ` is three code points, `ক` + `্` (virama)
+ `ষ`, rendered as one conjunct. The Bengali sample has **271 code points but only 182
grapheme clusters**. The CLI reports code points because that is what the assignment asked for,
and because tokenizers never look at graphemes anyway.

### Tokens

Tokens are what the model sees, what fills the context window and what you pay for. Bytes and
code points describe the text. Tokens describe **the text as seen by one specific tokenizer**.
The same text gives different token counts under different encodings, as the sections below
show.

---

## 2. How a BPE tokenizer works

OpenAI's encodings (`cl100k_base`, `o200k_base`) are **byte-level Byte Pair Encoding (BPE)**
tokenizers. Encoding happens in three steps.

### Step 1: Pre-tokenization (regex split)

Before any merging, the text is cut into chunks with a regular expression, and no token ever
crosses a chunk boundary. Simplified, the `cl100k_base` pattern
(from `node_modules/js-tiktoken/dist/ranks/cl100k_base.js`) is:

```
's|'t|'re|'ve|'m|'ll|'d          English contractions
[^\r\n\p{L}\p{N}]?\p{L}+        a run of letters, with one optional leading space/symbol
\p{N}{1,3}                      numbers, at most 3 digits at a time
 ?[^\s\p{L}\p{N}]+[\r\n]*       punctuation runs (optionally followed by newlines)
\s*[\r\n]+ | \s+(?!\S) | \s+    whitespace rules
```

Each rule has a visible effect in the measurements:

- **The leading space belongs to the word.** `" model"` is one token, with the space included.
  That is why English costs roughly one token per word.
- **Digits are cut into groups of 3:** `1234567` → `123 | 456 | 7`, and the timestamp
  `2026-12-01T08:00:00.065Z` → `202 | 6 | - | 12 | - | 01 | T | 08 | …` = **15 tokens** for 24
  characters.
- **Indentation splits oddly.** `\s+(?!\S)` takes all whitespace *except the last space*, which
  then attaches to the next word: `"    return"` → `"   "` + `" return"`.

`o200k_base` uses a more detailed letter rule that **splits on case changes**: an upper-case
run followed by lower-case letters starts a new chunk. That is why `orderId` is one token in
`cl100k_base` but `order | Id` in `o200k_base` (see [section 5](#5-source-file-vs-large-json-vs-log)).

### Step 2: Byte-level BPE merges

Each chunk is converted to its UTF-8 bytes. The tokenizer starts with one token per byte (256
base tokens, so *any* input can be encoded and nothing is ever "unknown") and then repeatedly
applies learned **merges**. A merge is a rule like "bytes `t` + `h` → token `th`", learned
during training because that pair was frequent. Merges are applied in order of their **rank**
(the order they were learned), until no more merges apply.

The result is that frequent byte sequences in the *training data* become single tokens, and
rare ones stay as many small tokens.

- `cl100k_base`: ~100k-token vocabulary, trained mostly on English and code.
- `o200k_base`: ~200k-token vocabulary, trained on much more multilingual text.

### Step 3: Token IDs

Each final piece is looked up in the vocabulary (the "rank table", the large file loaded by
`getEncoding()`) and replaced by its integer ID. The model only ever sees those integers.

### Decoding, and why some tokens show as `<partial>`

Tokens are **byte sequences, not characters**. A Bengali letter is 3 bytes, and if the merges
never learned that 3-byte sequence, the letter is split across 2 or 3 tokens. Decoding one such
token alone gives an incomplete UTF-8 sequence, which the decoder turns into U+FFFD (`�`). The
tool marks those tokens `partial` instead of hiding them (`tokenPieces()` in `src/analyze.ts`).
Decoding *all* tokens together always reproduces the original text exactly.

---

## 3. English vs Bengali vs TypeScript

The same paragraph about tokenization, written once in English and once in Bengali, plus a
small TypeScript class:

| Sample | Bytes | Code points | Tokens cl100k | B/tok | Tokens o200k | B/tok |
|---|---:|---:|---:|---:|---:|---:|
| `english.txt` | 300 | 300 | 61 | 4.92 | 61 | 4.92 |
| `bengali.txt` | 715 | 271 | **346** | 2.07 | **92** | 7.77 |
| `service.ts` | 779 | 779 | 181 | 4.30 | 186 | 4.19 |

Per word (54 English words, 47 Bengali words):

| | Tokens per word |
|---|---:|
| English (either encoding) | 1.13 |
| Bengali, `o200k_base` | 1.96 |
| Bengali, `cl100k_base` | 7.36 |

### What is happening

**English** is the tokenizer's home ground. Almost every word is a single token with its
leading space (`" model"`, `" letters"`), and only rarer words split (`Token | ization`). Both
encodings give exactly 61 tokens.

**Bengali with `cl100k_base`** shows what happens when a script was rare in the training data.
Few Bengali byte sequences got merges, so most letters stay as their raw bytes:

```
টোকেনাইজেশন  cl100k: 16 tokens  <partial> | <partial> | … | ে | ন | <partial> | …
              o200k:   5 tokens  ট | োক | েন | াইজ | েশন
সংখ্যা        cl100k:  9 tokens  <partial> × 8 | া
              o200k:   3 tokens  সং | খ্য | া
```

At 2.07 bytes per token, `cl100k_base` uses **almost one token per code point**. The same
meaning costs **5.7× more** than English (346 vs 61).

**Bengali with `o200k_base`** is 3.8× cheaper than with `cl100k_base`, because the larger,
more multilingual vocabulary learned whole Bengali syllables. Its 7.77 bytes per token looks
better than English, but that is misleading: each Bengali code point is 3 bytes, so a high
bytes-per-token ratio is easy. **Compare languages by tokens for the same meaning, not by
bytes per token.** By that measure Bengali still costs **1.5× more** than English (92 vs 61)
for the same paragraph.

**TypeScript** sits between the two at ~4.2–4.3 bytes per token. Keywords and common names
(` return`, ` string`, ` Promise`) are single tokens, but punctuation like `);\n`, ` }`, ` =>`
and indentation each take a token, and camelCase names split at the capital
(` customer | Id`, ` unit | Price`). 10% of the tokens in `service.ts` are whitespace only.

### Why it matters

- Users writing in Bengali pay more, fit less into the context window and get slower
  responses (more tokens to generate) for the same content.
- The tokenizer matters more than the language. The jump from `cl100k_base` to `o200k_base`
  changed Bengali's cost 3.8× while English stayed the same.
- Quoting a cost per character or per word across languages is wrong. Measure tokens.

---

## 4. Readable vs abbreviated vs random identifiers

Twelve identifiers in each style. The abbreviated names mirror the readable ones, and the random
strings have **exactly the same lengths** as the readable ones (generated by
`scripts/generate-large-samples.ts`), so any difference comes from the content alone.

| Sample | Bytes | Tokens cl100k | B/tok | Tokens o200k | B/tok |
|---|---:|---:|---:|---:|---:|
| readable | 282 | 55 | 5.13 | 56 | 5.04 |
| abbreviated | 147 | 67 | 2.19 | 64 | 2.30 |
| random | 282 | 211 | 1.34 | 199 | 1.42 |

How individual identifiers split (`o200k_base`):

```
calculateMonthlyRevenue        3 tokens  calculate | Monthly | Revenue
getUserAccountBalance          4 tokens  get | User | Account | Balance
retryWithExponentialBackoff    6 tokens  retry | With | Ex | ponential | Back | off

calcMthRev                     4 tokens  calc | M | th | Rev
isEmlAddrVfd                   6 tokens  is | E | ml | Addr | V | fd
rtryWExpBkoff                  6 tokens  r | try | W | Exp | Bk | off

LB0PkGqM1Dp2UtmFQLaDZdK       17 tokens  LB | 0 | Pk | G | q | M | 1 | Dp | 2 | U | …
```

### What is happening

- **Readable names compress best** (about 5 bytes per token). Each camelCase part is a common
  English word, and code in the training data is full of them.
- **Abbreviations save characters but not tokens.** They are 48% shorter in bytes but use
  **14% more tokens** (64 vs 56). `Mth`, `Vfd` and `Bkoff` are not common enough to have their
  own tokens, so they break into fragments (`M | th`, `V | fd`). The tokenizer rewards
  *frequency*, not brevity.
- **Random strings are the worst case**: 3.6× the tokens of readable names of the same
  length, about 1.4 bytes per token. With no learned merges to use, BPE falls back to 1–2
  characters per token, and digits always break the letter chunks (pre-tokenization treats
  numbers separately).

### Why it matters

- Shortening names "to save tokens" does the opposite, and it also hurts the model's
  understanding: `calculateMonthlyRevenue` tells it what the function does, `calcMthRev` does
  not.
- IDs, hashes, API keys, base64 blobs and minified code are expensive. Strip or shorten them
  before sending text to a model when they carry no meaning for the task.

---

## 5. Source file vs large JSON vs log

| File | Bytes | Tokens cl100k | B/tok | Tokens o200k | B/tok |
|---|---:|---:|---:|---:|---:|
| `src/cli.ts` (real source) | 7,071 | 1,872 | 3.78 | 1,874 | 3.77 |
| `orders.json` (pretty, 2-space indent) | 2,533,892 | 924,647 | 2.74 | 938,059 | 2.70 |
| `orders.min.json` (same data, minified) | 1,691,295 | 629,064 | 2.69 | 650,476 | 2.60 |
| `app.log` (20,000 lines) | 3,462,214 | 1,509,138 | 2.29 | 1,507,127 | 2.30 |

### Source file

`src/cli.ts` gets **3.77 bytes per token**, lower than the 4.2–4.3 of `service.ts` because it
contains more punctuation-heavy lines (regexes, template strings, `padStart(…)` chains). Real
code usually falls between 3 and 4.5 bytes per token. (This file is the tool's own source, so
its numbers change slightly whenever the code is edited. The figures here are for the version
at the time of writing.)

### JSON: structure is expensive

The JSON holds 4,000 orders, each with UUIDs, an ISO timestamp, a nested customer and 1–4
items. That works out to **235 tokens per order pretty-printed, 163 minified**.

- **Minifying removes 31% of the tokens** (938k → 650k with `o200k_base`). In the pretty
  file, **15.5% of all tokens are whitespace only** (indentation), and the rest of the saving
  comes from punctuation merging better without whitespace in between: minified `","` is one
  token where the pretty version needs `",\n` + indent + ` "`.
- **Every key is repeated in every record.** `"orderId"`, `"quantity"` and `"unitPrice"` are
  paid for 4,000+ times. A table format such as CSV states them once.
- **UUIDs are costly.** `8c821104-aa8f-0654-d83f-f48dea9c47c8` is **21 tokens** for 36
  characters, and there are two per order. Hex mixes digits and letters, so pre-tokenization
  cuts it at every switch.

**Why `o200k_base` is slightly *worse* here (+1.5% to +3.4%):** its case-change rule splits
camelCase keys, so `orderId` → `order | Id` (2 tokens) where `cl100k_base` keeps `orderId`
as 1. With thousands of repeated camelCase keys, that adds up. A bigger vocabulary is not
better for every kind of text.

### Logs: the worst ratio

At **2.30 bytes per token, ~75 tokens per line**, logs tokenize worst of all the samples
because most of each line is machine-generated:

```
2026-12-01T08:00:00.065Z     → 15 tokens  (digits in groups of ≤3, every separator its own token)
trace_id=f195a1197c523ba…    → 20 tokens  (32 hex characters)
order_id=b415de9a-70be-…     → 24 tokens  (UUID)
Acquired DB connection       →  4 tokens  (the only part with real meaning)
```

In this 72-token example line, the timestamp, trace ID and order ID take 59 tokens. The human-readable
message, the part a model needs to reason about, is a small fraction of the cost.

---

## 6. Cost and context utilization

The tool uses two formulas:

```
estimated input cost  = tokens / 1,000,000 × price per 1M input tokens
context utilization   = tokens / context window
```

Prices are quoted per **million** tokens, so the count is scaled to millions first. With the
defaults ($2.50 per 1M input tokens, a 128,000-token window, GPT-4o's published figures at the
time of writing):

| File | Tokens (o200k) | Input cost | % of 128k | % of 200k | % of 1M |
|---|---:|---:|---:|---:|---:|
| `src/cli.ts` | 1,874 | $0.0047 | 1.5% | 0.9% | 0.2% |
| `orders.json` | 938,059 | $2.3451 | 732.9% | 469.0% | 93.8% |
| `orders.min.json` | 650,476 | $1.6262 | 508.2% | 325.2% | 65.0% |
| `app.log` | 1,507,127 | $3.7678 | 1177.4% | 753.6% | 150.7% |

Worked example for `src/cli.ts`: 1,874 / 1,000,000 × $2.50 = **$0.0047**, and
1,874 / 128,000 = **1.5%** of the window.

### What these numbers mean

- **A source file is cheap.** Even dozens of files fit easily, so code review and refactoring
  are not limited by the context window at this scale.
- **Large data does not fit.** The pretty JSON is 7× a 128k window and the log is 1.5× even a
  1M window. You cannot send the file as is. You have to filter (only ERROR lines, only one
  customer), aggregate (counts per status), sample, or split it into chunks and use retrieval.
- **Cost is per request, not per file.** In a chat or an agent loop the whole conversation is
  sent again on every turn, so a 650k-token file in turn 1 is billed again in turn 2, 3 and so
  on. Provider prompt caching reduces this, but it is still the main cost driver for long
  sessions.
- **Utilization above ~100% is an error, not a warning.** The API rejects the request.
  Utilization close to 100% is also a problem: the window has to hold the system prompt, the
  conversation **and the model's output**, and answer quality tends to drop when the window is
  packed with irrelevant data.

### What the estimate leaves out

- **Output tokens.** These are usually priced several times higher than input tokens, and
  this tool only estimates input.
- **Message formatting.** Chat APIs add a few tokens per message for roles and separators, and
  a system prompt and tool definitions add more on every request.
- **Caching and batch discounts.** These lower the real price for repeated or non-urgent input.

---

## 7. Practical takeaways

1. **Measure, do not estimate from characters.** "4 characters per token" holds for English
   prose only. Measured here: 4.9 bytes/token for English, 3.8–4.2 for source code, 2.3–2.7 for
   JSON and logs, 1.4 for random strings, and 2.1 for Bengali under an older tokenizer.
2. **The tokenizer is part of the model choice.** The same Bengali text was 3.8× cheaper on
   `o200k_base`. For non-English users, check token counts per model before choosing.
3. **Minify structured data** (−31% here) and drop fields the task does not need. Consider
   CSV or a compact custom format for large uniform records.
4. **Strip high-entropy noise**: UUIDs, trace IDs, hashes and full timestamps cost the most
   tokens per character and usually carry the least meaning for the model.
5. **Keep readable names.** Abbreviations cost more tokens *and* lose meaning.
6. **Preprocess logs before sending them**: filter by level, deduplicate repeated messages,
   shorten timestamps. In the example line, 59 of 72 tokens were IDs and timestamps.
7. **Budget the window, not just the bill**: leave room for the system prompt, conversation
   history and the answer.

---

## 8. Caveats and limits

- **These are OpenAI tokenizers.** The counts are exact for models using `cl100k_base`
  (GPT-4, GPT-3.5-turbo) and `o200k_base` (GPT-4o, GPT-4.1, o-series). Other providers use
  their own tokenizers. Claude's tokenizer is not published, so for Claude these counts are
  only an approximation. Anthropic's token-counting API gives exact counts for Claude models.
- **Prices change.** The $2.50 default is GPT-4o's published input price at the time of
  writing. Always pass `--price` with the current figure for the model you use.
- **Special tokens are tokenized as text.** A file containing `<|endoftext|>` is counted as
  ordinary characters (several tokens), not as one control token. This is deliberate: we are
  measuring files, not building prompts.
- **Files are read as UTF-8.** Invalid byte sequences become U+FFFD, so binary files produce
  meaningless numbers.
- **The samples are synthetic.** The JSON and log are generated with a fixed seed. Real data
  with longer messages or fewer IDs will tokenize somewhat better.

---

## 9. Reproducing the results

```bash
npm install
npm run gen:samples     # random identifiers + large JSON and log (same output every run)
npm run compare         # every table in this document

# Single files, and the actual token boundaries
npm run analyze -- samples/bengali.txt --show-tokens 20
npm run analyze -- samples/bengali.txt --encoding cl100k_base --show-tokens 20
```

The random generator uses a fixed seed (`mulberry32(42)`), so the generated files, and
therefore every number here, are identical on every run.

---

## 10. Exercises to try next

1. Run `--show-tokens` on `samples/service.ts` and find every token that is only whitespace.
   How much would 2-space instead of 4-space indentation save?
2. Write the same paragraph in a third language you know and add it to the language table.
   Where does it fall between English and Bengali?
3. Convert `orders.min.json` to CSV (one header row, one line per item) and measure it. How
   much do repeated keys cost?
4. Strip the trace IDs and UUIDs from `app.log` and shorten the timestamps to `HH:MM:SS`.
   What is the new tokens-per-line figure?
5. Compare `p50k_base` (Codex era) on `service.ts`. How did code tokenization change between
   encodings?
6. Implement a tiny BPE trainer: start from bytes, count adjacent pairs in `english.txt`,
   merge the most frequent pair, repeat 50 times, and look at which tokens appear first.
