import { routerSettingsEffect } from "@atomicstrata/router";
import {
  OpenAiClient,
  OpenAiEmbeddingModel,
  OpenAiLanguageModel,
} from "@effect/ai-openai-compat";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient } from "effect/http";

/** Supply Effect's OpenAI-compatible client without installing a global transport. */
export function clientLayer(options) {
  return Layer.unwrap(
    Effect.map(routerSettingsEffect(options), (settings) => {
      // Add credentials at dispatch so the provider's request metadata and
      // errors never contain the Router key. Keep interleaved clients isolated.
      const send = (url, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${settings.apiKey}`);
        for (const [name, value] of Object.entries(settings.headers)) {
          headers.set(name, value);
        }
        return settings.fetch(url, { ...init, headers });
      };
      return OpenAiClient.layer({
        apiUrl: settings.baseURL,
        transformClient: HttpClient.transformResponse((request) =>
          request.pipe(
            Effect.provideService(FetchHttpClient.Fetch, send),
            Effect.provideService(FetchHttpClient.RequestInit, {}),
          ),
        ),
      }).pipe(Layer.provide(FetchHttpClient.layer));
    }),
  );
}

export function languageModelLayer({ model, config, ...options }) {
  return OpenAiLanguageModel.layer({ model, config }).pipe(
    Layer.provide(clientLayer(options)),
  );
}

export function embeddingModelLayer({ model, config, ...options }) {
  return OpenAiEmbeddingModel.layer({ model, config }).pipe(
    Layer.provide(clientLayer(options)),
  );
}
