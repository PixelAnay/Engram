import type { EngramSettings } from '../types';

/** The API key stored for the ACTIVE provider preset only ('' if none). */
export function getProviderApiKey(settings: EngramSettings): string {
  return (settings.providerApiKeys?.[settings.activeProviderId] ?? '').trim();
}

/** Store the API key for the active provider preset. */
export function setProviderApiKey(settings: EngramSettings, key: string): void {
  settings.providerApiKeys = { ...(settings.providerApiKeys ?? {}), [settings.activeProviderId]: key.trim() };
}
