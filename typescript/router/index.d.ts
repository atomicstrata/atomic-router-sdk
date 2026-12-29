import type { Effect } from "effect/Effect";

export interface AtomicRouterOptions {
  baseURL?: string;
  apiKey?: string;
  app: string;
  stage?: string;
  fetch?: typeof fetch;
}
export interface RouterSettings {
  baseURL: string;
  apiKey: string;
  headers: Record<string, string>;
  fetch: typeof fetch;
}
export type InventoryOptions = AtomicRouterOptions & { signal?: AbortSignal };
export type RouterModel = { id: string; [field: string]: unknown };
export function routerSettingsEffect(
  options: AtomicRouterOptions,
): Effect<RouterSettings, TypeError>;
export function routerSettings(options: AtomicRouterOptions): RouterSettings;
export function listModelsEffect(
  options: InventoryOptions,
): Effect<RouterModel[], RouterError | Error>;
export function listModels(options: InventoryOptions): Promise<RouterModel[]>;
export class RouterError extends Error {
  readonly _tag: "RouterError";
  constructor(status: number, retryAfter: string | null);
  status: number;
  retryAfter: string | null;
}
