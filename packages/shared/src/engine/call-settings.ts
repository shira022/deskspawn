import type { ModelCompat } from './model-capabilities';

export interface CallSettingsInput {
  temperature?: number;
  maxOutputTokens?: number;
}

export function buildCallSettings(
  compat: Pick<ModelCompat, 'supportsTemperature'> | undefined,
  input: CallSettingsInput,
): { temperature?: number; maxOutputTokens?: number } {
  const settings: { temperature?: number; maxOutputTokens?: number } = {};

  // reasoning 系に temperature を送ると OpenAI が 400 を返すため、明示 false のときだけ落とす。
  if (compat?.supportsTemperature !== false && input.temperature !== undefined) {
    settings.temperature = input.temperature;
  }
  if (input.maxOutputTokens !== undefined) {
    settings.maxOutputTokens = input.maxOutputTokens;
  }

  return settings;
}
