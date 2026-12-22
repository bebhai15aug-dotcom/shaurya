import type { ProviderConfig, Settings } from "../types";

export interface ProviderPreset {
  id: string;
  name: string;
  kind: "openai" | "anthropic";
  base_url: string;
  model: string;
  note: string;
  needsKey: boolean;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "sandbase",
    name: "SandBase AI",
    kind: "openai",
    base_url: "https://api.sandbase.ai/v1",
    model: "deepseek/deepseek-v4.1-flash:free",
    note: "Free DeepSeek · default",
    needsKey: true,
  },
  {
    id: "apinex",
    name: "APInex",
    kind: "openai",
    base_url: "https://api.apinex.bond/v1",
    model: "free/deepseek-v4.1-flash",
    note: "Free fallback",
    needsKey: true,
  },
  {
    id: "freepi",
    name: "Free PI AI",
    kind: "openai",
    base_url: "https://inference.freepi.ai/v1",
    model: "deepseek-v4.1-flash",
    note: "Free · ad-supported",
    needsKey: true,
  },
  {
    id: "openai",
    name: "OpenAI",
    kind: "openai",
    base_url: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    note: "GPT models",
    needsKey: true,
  },
  {
    id: "anthropic",
    name: "Anthropic",
    kind: "anthropic",
    base_url: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    note: "Claude models",
    needsKey: true,
  },
  {
    id: "gemini",
    name: "Google Gemini",
    kind: "openai",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
    note: "OpenAI-compatible endpoint",
    needsKey: true,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "openai",
    base_url: "https://openrouter.ai/api/v1",
    model: "openrouter/auto",
    note: "Many models, one key",
    needsKey: true,
  },
  {
    id: "groq",
    name: "Groq",
    kind: "openai",
    base_url: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
    note: "Very fast inference",
    needsKey: true,
  },
  {
    id: "ollama",
    name: "Ollama (local)",
    kind: "openai",
    base_url: "http://localhost:11434/v1",
    model: "llama3.2",
    note: "No key · runs on this Mac",
    needsKey: false,
  },
];

export function isLocalProvider(provider: Pick<ProviderConfig, "base_url">): boolean {
  return (
    provider.base_url.includes("localhost") ||
    provider.base_url.includes("127.0.0.1") ||
    provider.base_url.includes("0.0.0.0")
  );
}

/// The label the user sees for a model. A custom name wins over the model ID.
export function modelLabel(provider: Pick<ProviderConfig, "model" | "model_name">): string {
  const custom = provider.model_name?.trim() ?? "";
  return custom !== "" ? custom : provider.model;
}

export function providerReady(provider: ProviderConfig): boolean {
  return (
    provider.base_url.trim() !== "" &&
    provider.model.trim() !== "" &&
    (provider.api_key.trim() !== "" || isLocalProvider(provider))
  );
}

export function activeProvider(settings: Settings | null): ProviderConfig | null {
  if (!settings || settings.providers.length === 0) return null;
  const selected =
    settings.providers.find((provider) => provider.id === settings.active_provider) ??
    settings.providers[0];
  if (providerReady(selected)) return selected;
  return settings.providers.find(providerReady) ?? selected;
}

export function hasReadyProvider(settings: Settings | null): boolean {
  return Boolean(settings?.providers.some(providerReady));
}

export function providerById(settings: Settings | null, id: string): ProviderConfig | null {
  return settings?.providers.find((provider) => provider.id === id) ?? null;
}

export function presetToProvider(preset: ProviderPreset): ProviderConfig {
  return {
    id: preset.id,
    name: preset.name,
    kind: preset.kind,
    base_url: preset.base_url,
    model: preset.model,
    model_name: "",
    api_key: "",
  };
}
