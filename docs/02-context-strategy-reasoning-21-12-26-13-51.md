# Context strategy reasoning: full repository vs selective context

A worked reasoning exercise. The aim is not one right answer but practice in weighing
**information availability, cost, latency and reliability together**, using measured numbers
where we have them and saying so where we do not.

Builds on [01-tokenization-findings](01-tokenization-findings-21-12-26-13-06.md).

- [1. The exercise](#1-the-exercise)
- [2. What this tool can and cannot answer](#2-what-this-tool-can-and-cannot-answer)
- [3. Measured: what a repository's tokens are made of](#3-measured-what-a-repositorys-tokens-are-made-of)
- [4. The six questions](#4-the-six-questions)
- [5. Summary](#5-summary)
- [6. Reasoning habits this exercise practises](#6-reasoning-habits-this-exercise-practises)
- [7. Possible extensions to this repository](#7-possible-extensions-to-this-repository)

---

## 1. The exercise

> Imagine you are designing a coding agent for a repository containing 500,000 tokens of
> source code. Your selected model has a 128,000-token context window.
>
> The agent needs to implement an authentication feature involving approximately ten files.
>
> A colleague proposes switching to a model with a one-million-token context window and
> loading the entire repository into every request.
>
> 1. Would increasing the context window solve the immediate capacity problem?
> 2. Would it necessarily improve implementation accuracy?
> 3. What happens to cumulative token consumption over 20 agent iterations?
> 4. Could irrelevant files interfere with the model's reasoning?
> 5. Would selective retrieval introduce its own failure modes?
> 6. How would you objectively compare both approaches?
>
> There is no universally optimal architecture here. The purpose is to reason about
> information availability, computational cost, latency, and reliability together.

The two strategies compared below:

- **Full repository:** a 1M-window model (`gpt-4.1`, 1,047,576 tokens) with the whole repo in
  every request.
- **Selective context:** the existing 128k model (`gpt-4o`) with only the relevant files plus
  search results, found by the agent as it works.

---

## 2. What this tool can and cannot answer

Before reasoning, separate what can be **measured** from what has to be **argued**. This tool
measures tokens, cost and context utilization. It does not call a model, so it cannot measure
accuracy or latency.

| Question | Tool's role |
|---|---|
| 1. Capacity | **Answers it**: context utilization |
| 2. Accuracy | Cannot measure. Needs runs against real tasks. |
| 3. Cumulative tokens | **Answers it**: token counts × iterations × price |
| 4. Interference | **Partly**: shows how much of the context is irrelevant, not how much it misleads |
| 5. Retrieval failures | Cannot measure. Needs runs against real tasks. |
| 6. Objective comparison | **Partly**: supplies the token and cost metrics of an evaluation |

Being explicit about this boundary is the first reasoning step. A cost table is easy to
produce and looks decisive, but it answers only some of the questions.

---

## 3. Measured: what a repository's tokens are made of

The exercise says "500,000 tokens of source code". Real repositories are not all source code.
Counting every git-tracked file in this repository with `o200k_base`:

| Part of the repository | Tokens | Share |
|---|---:|---:|
| `package-lock.json` | 11,460 | 32.4% |
| Documentation (`README.md`, findings doc) | 13,355 | 37.7% |
| **Source code (`src/`)** | **6,423** | **18.2%** |
| Scripts, samples, config, other | 4,143 | 11.7% |
| **Total** | **35,381** | 100% |

Only **18%** of this repository's tokens are the code an agent would edit. The single largest
file is a lockfile, which, like the UUIDs and logs in the
[first findings doc](01-tokenization-findings-21-12-26-13-06.md#5-source-file-vs-large-json-vs-log),
is token-dense and nearly meaningless to a model.

This is a small learning repository, so the exact shares will not carry over to a production
codebase. The point does: **"load the whole repository" is not "load the source code"**.
Lockfiles, generated code, fixtures, snapshots, vendored dependencies and docs come along too
unless something filters them, and filtering them is already a step towards selective
context.

How it was measured (no built-in command for it yet; see [section 7](#7-possible-extensions-to-this-repository)):
tokenize each file from `git ls-files` with `tokenize(text, "o200k_base")` from
`src/analyze.ts` and sum the results.

---

## 4. The six questions

### Q1. Would a larger context window solve the immediate capacity problem?

**Yes, for now, but with less room than it first appears.**

- 500,000 tokens is **47.7%** of `gpt-4.1`'s 1,047,576-token window, so the repository fits.
- A request is not just the repository. It also carries the system prompt and tool
  definitions, the conversation history, which grows every iteration, and the model's answer.
  Under the assumptions in Q3, the last of 20 requests is **562,000 tokens, 53.6%** of the
  window.
- The repository will grow. A codebase that doubles to 1M tokens no longer fits, and the
  architecture has to change again later.

The first findings doc showed the same pattern at small scale: `orders.min.json` fits
`gpt-4.1`'s window on its own (62%) but not with a 400,000-token answer reserved (100.28%).
**A bigger window postpones the capacity problem. It does not remove it.**

### Q2. Would it necessarily improve implementation accuracy?

**No.** Having the information in context is necessary but not sufficient. The model also has
to find and use the right part of it.

- **Attention is spread thin.** Studies of long-context models, often summarised as "lost in
  the middle", have found that information in the middle of a very long input is used less
  reliably than information near the start or end. In a 500k-token request the ten relevant
  files are about 5% of the input, wherever they land.
- **Missing-information errors turn into distraction errors.** Selective context can fail by
  leaving out a needed file. Full context cannot miss it, but it can pick up the wrong one (Q4).
- **Some accuracy gains are real.** The model sees every caller, convention and edge case,
  and never acts on a missing file. For changes that touch many places at once (renames,
  cross-cutting refactors) that can genuinely help.

So "necessarily" is the wrong word. Whether accuracy goes up or down is an empirical question
for this repository and this kind of task, and Q6 is how to find out.

### Q3. What happens to cumulative token consumption over 20 agent iterations?

**It grows with iterations × request size, and the whole request is resent every time.**

Each agent iteration is a new API request. The model keeps no memory between requests, so
everything it needs (repository, history, tool results) is sent again.

**Assumptions** (explicit, so they can be challenged):

| Parameter | Value | Note |
|---|---:|---|
| System prompt + tool definitions | 5,000 | typical for a coding agent |
| History added per iteration | 3,000 | tool results + the model's reply |
| Output per iteration | 2,000 | code and explanation |
| Relevant files (selective) | 25,000 | ~10 files at 2–3k tokens, the size of `src/cli.ts` (2,920) and `src/config.ts` (2,060) |
| Search results (selective) | 5,000 | grep output, file listings |

**Formula.** The request in iteration *i* (counting from 0) is `base + 3,000 × i`, so over 20
iterations:

```
total input = 20 × base + 3,000 × (0 + 1 + … + 19)
            = 20 × base + 3,000 × 190
            = 20 × base + 570,000
```

| | Full repository | Selective |
|---|---:|---:|
| Base per request | 505,000 | 35,000 |
| Request size, iteration 1 → 20 | 505k → 562k | 35k → 92k |
| **Total input over 20 iterations** | **10,670,000** | **1,270,000** |
| Input cost, `gpt-4.1` at $2 / 1M | $21.34 | $2.54 |
| Input cost, `gpt-4o` at $2.50 / 1M | does not fit | $3.18 |
| Output cost, 40,000 tokens | $0.32 (`gpt-4.1`, $8 / 1M) | $0.40 (`gpt-4o`, $10 / 1M) |
| Peak context utilization | 53.6% of 1,047,576 | 71.9% of 128,000 |

(Prices: OpenAI Standard tier, checked December 2026, the same as the tool's built-in models.)

**What the numbers say:**

- **8.4× more input tokens** for the full-repository approach, on a model that is only
  slightly cheaper per token.
- **Output is negligible.** $0.32 against $21.34. This is the "large input, input dominates"
  case from the first findings doc: the input side is where cost is decided.
- **Prompt caching narrows the gap but does not close it.** The repository is an identical
  prefix in every request, so a provider can cache it. At `gpt-4.1`'s cached-input price
  ($0.50 / 1M), re-sending 505k tokens in iterations 2–20 still costs
  19 × 505,000 × $0.50 / 1M ≈ **$4.80**, about twice the selective approach's whole input
  bill. Caching also depends on the prefix staying byte-identical: an agent that edits a file
  inside the loaded repository changes the prefix and loses some of the cache.
- **Latency scales with input.** Before generating anything, the model has to process every
  input token. The tool cannot measure this, but a 505k-token request takes noticeably longer
  to start answering than a 35k one, and the agent pays that wait 20 times in sequence.
- **The selective approach has its own growth problem.** Its files are small, but by
  iteration 20 the *history* has made it 72% of the 128k window. In that design the history
  is what grows, not the files. A long-running agent needs history management (summarising or
  dropping old tool output) whichever strategy is used.

Sensitivity: the conclusion holds across reasonable assumptions. Doubling the history growth
to 6,000 per iteration adds the same 570,000 tokens to both approaches. The gap comes almost
entirely from the 470,000-token difference in base size, multiplied by 20.

### Q4. Could irrelevant files interfere with the model's reasoning?

**Yes. The most harmful files are not the irrelevant ones but the almost-relevant ones.**

For an authentication feature, look for:

- **Look-alikes.** An old or deprecated auth module, a second login flow for an admin tool, or
  auth code in a sample app. They match the task, so the model may copy their pattern.
- **Test doubles.** Mocks and fakes (`FakeAuthService`, stubbed token validators) look like
  real implementations but deliberately skip security checks.
- **Conflicting conventions.** Old code using a pattern the team has since replaced. With the
  whole repository loaded, the model sees both and may follow whichever appears more often.
- **Plain noise.** Lockfiles, generated clients, fixtures. These are less likely to mislead,
  but they take up most of the tokens (section 3) and push the relevant files further from
  the model's focus.

Distractors are especially costly in authentication: copying a mock's "accept any token"
behaviour produces code that compiles, passes a happy-path test and is a security hole.

What the tool shows here is only the **size** of the noise, for example that a lockfile is a
third of this repository. How much a given file misleads can only be found by running tasks
(Q6).

### Q5. Would selective retrieval introduce its own failure modes?

**Yes.** Selective context trades distraction errors for omission errors.

| Failure mode | Example in an auth feature |
|---|---|
| **Missed dependency** | The middleware that has to register the new guard, the session store config, a feature flag, the route table |
| **Look-alike retrieved** | Search for "auth" returns the deprecated module, not the current one |
| **Unknown unknowns** | A convention nobody searched for: an error-response format, an audit-log requirement |
| **Stale index** | An embeddings index built before files the agent itself just changed |
| **Bad chunk boundaries** | A function split across chunks, so the model sees half of it |
| **Retrieval cost** | Each search is another iteration, which adds tokens and latency |

The common fixes have one idea in common: **let the agent go and look, and check its work**.

- **Agentic search.** Give the agent tools (grep, list files, read file, follow imports) so it
  can find things itself, instead of retrieving once at the start and hoping.
- **Structural hints.** Entry points, dependency graphs, a short repository map or
  `CLAUDE.md`/`AGENTS.md` describing where things live.
- **Feedback loops.** Running the type checker and tests catches many omission errors
  directly: a missing registration usually fails a test.

### Q6. How would you objectively compare both approaches?

Turn the opinions into an experiment.

1. **Tasks.** Several real tasks like this one (an auth feature, a bug fix, a refactor),
   each with **hidden acceptance tests** the agent cannot see. Include tasks where look-alike
   code exists.
2. **Control variables.** Use the **same model** for both strategies, so only the context
   strategy differs. Comparing a 128k model with a 1M model conflates two changes. Keep the
   prompts, tools and iteration limit the same.
3. **Repeat.** Run each task several times per strategy: model output varies, and one run of
   each proves nothing.
4. **Measure:**

| Metric | Why | Source |
|---|---|---|
| Hidden-test pass rate | Correctness | test runner |
| Input / output tokens per task | Cost driver | API usage fields (this tool for estimates) |
| Cost per **successful** task | A cheap failure is not cheap | tokens × price ÷ successes |
| Wall-clock time per task | Latency the user feels | timer |
| Iterations to finish | Efficiency, exploration overhead | agent log |
| Failure categories | *Why* it failed: omission, distraction, other | manual review |

5. **Decide by trade-off, not by one number.** For example: "Selective passed 85% at $3 per
   task. Full passed 88% at $21 per task and was slower." Whether 3 points is worth 7× the cost
   depends on how expensive a wrong auth change is, and that is a judgement, not a measurement.

Cost per **successful** task is the metric most often missed. If full context passed twice as
often, its higher price per attempt could still make it cheaper per result.

---

## 5. Summary

| Concern | Full repository (1M window) | Selective context (128k window) |
|---|---|---|
| Information availability | Everything present, nothing can be missed | Can miss dependencies (omission errors) |
| Capacity | Fits now (48–54%), breaks as the repo grows | Fits (72% at iteration 20) if history is managed |
| Cost, 20 iterations | ~$21 (~$7 with caching) | ~$3 |
| Latency | Long wait before every response, ×20 | Short per request, plus extra search iterations |
| Reliability risk | Distraction by look-alikes and noise | Omission and stale-retrieval errors |
| Scales with repo size | No, linear in repo size, every request | Mostly, linear in task size |

Neither wins outright. Selective context is the default for large repositories because its
cost scales with the **task**, not the **repository**, but it needs good search tools and test
feedback to control omission errors. Full context can make sense for small repositories,
one-off whole-codebase questions, or when an experiment (Q6) shows it is more accurate enough
to justify the cost. A common middle ground is selective context plus a compact repository map
(file tree, main modules, conventions) in every request, so the agent knows what exists
without paying for all of it.

---

## 6. Reasoning habits this exercise practises

1. **Separate measured from argued.** Tokens and cost are measured, accuracy is argued until
   tested. Say which is which.
2. **State assumptions as numbers.** "3,000 tokens of history per iteration" can be challenged
   and changed, whereas "history grows" cannot.
3. **Check sensitivity.** Ask which assumption the conclusion depends on. Here it is the base
   size, not the history growth.
4. **Multiply by iterations.** Per-request numbers mislead for agents. Every request resends
   everything, so the cost of context is paid once per iteration.
5. **Look for the failure mode on both sides.** Every strategy fails somehow, and the question
   is which failure is cheaper to detect and fix.
6. **Compare on the same model.** Change one variable at a time.
7. **Use cost per success, not cost per attempt.**

---

## 7. Possible extensions to this repository

Not implemented yet. These would make the numbers in this document reproducible with one
command instead of a manual calculation:

1. **Directory mode.** `token-analyzer ./src` would report total tokens plus a per-file
   breakdown sorted by size, respecting `.gitignore`. It would automate section 3.
2. **Agent-loop cost simulator.** `npm run simulate -- --iterations 20 --history-growth 3000
   --base 505000` would compare strategies, including cached-input pricing. That needs a
   `cachedInputPricePerMillion` field in model profiles: $1.25 for `gpt-4o`, $0.075 for
   `gpt-4o-mini` and $0.50 for `gpt-4.1` per 1M tokens (OpenAI Standard tier, December 2026).
   It would automate Q3.
3. **Evaluation harness.** Running real tasks against a model with hidden tests would answer
   Q2, Q4, Q5 and Q6 with data. It needs API access and a task set, so it is better as a
   separate project than as part of this tool.
