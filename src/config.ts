// Settings: built-in model presets, the optional config file, and how they combine with flags.
//
// Precedence, highest first:
//   1. command-line flags          (--price 3, --context 200000, ...)
//   2. the selected model's profile (--model, else "defaultModel" in the config file, else gpt-4o)
//   3. top-level values in the config file (only outputTokens, which is not a model property)
//
// A model profile bundles what usually changes together when you switch models:
// its tokenizer, its prices and its context window.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { SUPPORTED_ENCODINGS, type TiktokenEncoding } from "./analyze.ts";

export interface ModelProfile {
  encoding: TiktokenEncoding;
  /** USD per 1M input (prompt) tokens. */
  inputPricePerMillion: number;
  /** USD per 1M output (generated) tokens. Usually several times the input price. */
  outputPricePerMillion: number;
  /** Max tokens per request: input AND output together must fit. */
  contextWindow: number;
}

// OpenAI list prices (Standard tier) checked in December 2026. Prices change: override them in
// a config file or with flags rather than trusting these forever.
// Only models whose tokenizer js-tiktoken ships are listed, so the token counts are exact.
export const BUILT_IN_MODELS: Readonly<Record<string, ModelProfile>> = {
  "gpt-4o": { encoding: "o200k_base", inputPricePerMillion: 2.5, outputPricePerMillion: 10, contextWindow: 128_000 },
  "gpt-4o-mini": { encoding: "o200k_base", inputPricePerMillion: 0.15, outputPricePerMillion: 0.6, contextWindow: 128_000 },
  "gpt-4.1": { encoding: "o200k_base", inputPricePerMillion: 2, outputPricePerMillion: 8, contextWindow: 1_047_576 },
};

export const DEFAULT_MODEL = "gpt-4o";

/** Shape of token-analyzer.config.json. Every field is optional. */
export interface ConfigFile {
  defaultModel?: string;
  /** Expected response length, used for output cost and reserved in the context window. */
  outputTokens?: number;
  /** New models, or overrides of built-in ones (then only the changed fields are needed). */
  models?: Record<string, Partial<ModelProfile>>;
}

export interface LoadedConfig {
  path: string | undefined; // undefined = no config file found
  config: ConfigFile;
}

export class ConfigError extends Error {}

/** Where we look for a config file when --config is not given, in order. */
export function configSearchPaths(): string[] {
  // XDG_CONFIG_HOME is the Linux/macOS convention for "where user config lives"; it defaults to ~/.config.
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return [resolve("token-analyzer.config.json"), join(xdg, "token-analyzer", "config.json")];
}

export function loadConfig(explicitPath?: string): LoadedConfig {
  // An explicit --config must exist; the default locations are optional.
  if (explicitPath) {
    const p = resolve(explicitPath);
    if (!existsSync(p)) throw new ConfigError(`Config file not found: ${p}`);
    return { path: p, config: parseConfig(p) };
  }
  const found = configSearchPaths().find((p) => existsSync(p));
  return { path: found, config: found ? parseConfig(found) : {} };
}

function parseConfig(path: string): ConfigFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ConfigError(`${path}: invalid JSON (${(err as Error).message})`);
  }
  return validateConfig(raw, path);
}

// ---------- validation ----------
// The file is user-written, so check every field instead of trusting its shape. A typo like
// "contextWindow": "128k" should fail with a clear message, not silently produce NaN later.

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function validateConfig(raw: unknown, path: string): ConfigFile {
  const fail = (msg: string): never => {
    throw new ConfigError(`${path}: ${msg}`);
  };
  if (!isObject(raw)) fail("must contain a JSON object");
  const obj = raw as Record<string, unknown>;
  const known = ["$comment", "defaultModel", "outputTokens", "models"];
  for (const key of Object.keys(obj)) if (!known.includes(key)) fail(`unknown field "${key}"`);

  const config: ConfigFile = {};
  if (obj.defaultModel !== undefined) {
    if (typeof obj.defaultModel !== "string") fail(`"defaultModel" must be a string`);
    config.defaultModel = obj.defaultModel as string;
  }
  if (obj.outputTokens !== undefined) {
    config.outputTokens = checkNumber(obj.outputTokens, `"outputTokens"`, fail);
  }
  if (obj.models !== undefined) {
    if (!isObject(obj.models)) fail(`"models" must be an object of model name -> profile`);
    config.models = {};
    for (const [name, profile] of Object.entries(obj.models as Record<string, unknown>)) {
      config.models[name] = validateProfile(profile, `models."${name}"`, fail);
    }
  }
  return config;
}

function validateProfile(raw: unknown, where: string, fail: (m: string) => never): Partial<ModelProfile> {
  if (!isObject(raw)) fail(`${where} must be an object`);
  const obj = raw as Record<string, unknown>;
  const profile: Partial<ModelProfile> = {};
  for (const [key, value] of Object.entries(obj)) {
    switch (key) {
      case "encoding":
        if (typeof value !== "string" || !(SUPPORTED_ENCODINGS as readonly string[]).includes(value)) {
          fail(`${where}.encoding must be one of: ${SUPPORTED_ENCODINGS.join(", ")}`);
        }
        profile.encoding = value as TiktokenEncoding;
        break;
      case "inputPricePerMillion":
      case "outputPricePerMillion":
        profile[key] = checkNumber(value, `${where}.${key}`, fail);
        break;
      case "contextWindow":
        profile.contextWindow = checkNumber(value, `${where}.contextWindow`, fail, { positive: true });
        break;
      default:
        fail(`${where} has unknown field "${key}"`);
    }
  }
  return profile;
}

function checkNumber(v: unknown, where: string, fail: (m: string) => never, opts: { positive?: boolean } = {}): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || (opts.positive && v === 0)) {
    fail(`${where} must be a ${opts.positive ? "positive" : "non-negative"} number`);
  }
  return v as number;
}

// ---------- combining ----------

/**
 * All models available: built-ins, then the config file's models on top.
 * A config entry with a built-in name only needs the fields it changes; a new name needs all four.
 */
export function availableModels(config: ConfigFile): Record<string, ModelProfile> {
  const models: Record<string, ModelProfile> = { ...BUILT_IN_MODELS };
  const required: (keyof ModelProfile)[] = ["encoding", "inputPricePerMillion", "outputPricePerMillion", "contextWindow"];
  for (const [name, partial] of Object.entries(config.models ?? {})) {
    const merged = { ...BUILT_IN_MODELS[name], ...partial };
    const missing = required.filter((k) => merged[k] === undefined);
    if (missing.length) {
      throw new ConfigError(`Model "${name}" in config is missing: ${missing.join(", ")}`);
    }
    models[name] = merged as ModelProfile;
  }
  return models;
}

/** Flag values that can override the model profile. undefined = flag not given. */
export interface Overrides {
  model?: string;
  encoding?: TiktokenEncoding;
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
  contextWindow?: number;
  outputTokens?: number;
}

export interface Settings extends ModelProfile {
  model: string;
  outputTokens: number;
}

export function resolveSettings(overrides: Overrides, config: ConfigFile): Settings {
  const models = availableModels(config);
  const model = overrides.model ?? config.defaultModel ?? DEFAULT_MODEL;
  const profile = models[model];
  if (!profile) {
    throw new ConfigError(`Unknown model "${model}". Available: ${Object.keys(models).join(", ")}`);
  }
  // `??` (not `||`) so an explicit 0, e.g. --price 0 for a free local model, is kept.
  return {
    model,
    encoding: overrides.encoding ?? profile.encoding,
    inputPricePerMillion: overrides.inputPricePerMillion ?? profile.inputPricePerMillion,
    outputPricePerMillion: overrides.outputPricePerMillion ?? profile.outputPricePerMillion,
    contextWindow: overrides.contextWindow ?? profile.contextWindow,
    outputTokens: overrides.outputTokens ?? config.outputTokens ?? 0,
  };
}
