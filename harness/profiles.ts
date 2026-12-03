export function providerProfiles(env: NodeJS.ProcessEnv = process.env) {
  return {
    default: { url: env.LLM_BASE_URL || "", key: env.LLM_API_KEY || "", model: env.LLM_MODEL || "" },
    nvidia: { url: "https://integrate.api.nvidia.com/v1", key: env.NVIDIA_API_KEY || "", model: env.NVIDIA_MODEL || "" },
    gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", key: env.GEMINI_API_KEY || "", model: env.GEMINI_MODEL || "" },
  };
}
export function selectProfile(profiles: ReturnType<typeof providerProfiles>, name: string, model?: string) {
  if (!Object.hasOwn(profiles, name)) throw new Error("Choose default, nvidia, or gemini.");
  const p = profiles[name as keyof typeof profiles];
  if (!p.url || !(model || p.model) || (name !== "default" && !p.key)) throw new Error("Configure this provider's API key and model in .env first.");
  process.env.LLM_BASE_URL = p.url;
  process.env.LLM_API_KEY = p.key;
  process.env.LLM_MODEL = model || p.model;
}
