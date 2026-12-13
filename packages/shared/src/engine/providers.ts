/**
 * @deskspawn/browser-engine — AI provider model resolution
 *
 * Resolves a language model instance from provider configuration.
 * Uses the Vercel AI SDK provider packages which work in the browser.
 */

import type { LanguageModel } from 'ai';
import type { ProviderConfig } from './types';
import { hasOwn } from '../lib/has-own';
import { resolveModelCompat, type ModelCompat } from './model-capabilities';
import { PROVIDERS } from './provider-adapters';

export function getModel(config: ProviderConfig, compat?: ModelCompat): LanguageModel {
  const { provider, model } = config;
  const resolvedCompat = compat ?? resolveModelCompat({ provider, model, override: config.modelCompat });
  const adapter = hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;

  if (!adapter) {
    throw new Error(
      `Unsupported provider: "${provider}". Supported: openai, anthropic, google, aws-bedrock, azure-foundry, gcp-vertexai, ollama, lm-studio, openai-compatible`,
    );
  }

  return adapter.build(config, resolvedCompat);
}
