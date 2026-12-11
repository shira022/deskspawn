import { describe, it, expect } from 'vitest';
import { buildCallSettings } from './call-settings';

describe('buildCallSettings', () => {
  it('supportsTemperature=false のとき temperature を落とす', () => {
    const result = buildCallSettings({ supportsTemperature: false }, {
      temperature: 0.2,
      maxOutputTokens: 16384,
    });
    expect(result).not.toHaveProperty('temperature');
    expect(result.maxOutputTokens).toBe(16384);
  });

  it('supportsTemperature=true のとき temperature を残す', () => {
    const result = buildCallSettings({ supportsTemperature: true }, {
      temperature: 0.2,
      maxOutputTokens: 16384,
    });
    expect(result).toEqual({ temperature: 0.2, maxOutputTokens: 16384 });
  });

  it('compat が undefined のときは従来通り temperature を通す', () => {
    expect(buildCallSettings(undefined, { temperature: 0.2, maxOutputTokens: 16384 })).toEqual({
      temperature: 0.2,
      maxOutputTokens: 16384,
    });
  });

  it('maxOutputTokens は常に残る', () => {
    expect(buildCallSettings({ supportsTemperature: false }, { maxOutputTokens: 100 })).toEqual({
      maxOutputTokens: 100,
    });
    expect(buildCallSettings(undefined, { maxOutputTokens: 100 })).toEqual({
      maxOutputTokens: 100,
    });
  });
});
