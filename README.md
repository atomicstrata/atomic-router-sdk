# Atomic Router SDK

Server-side clients for Atomic Router's OpenAI-compatible Chat Completions,
Embeddings and Models APIs. Bring your own Router endpoint and application key.

| Client | Installation |
| --- | --- |
| [TypeScript](https://www.npmjs.com/package/@atomicstrata/router) | `npm install @atomicstrata/router` |
| [Vercel AI SDK](https://www.npmjs.com/package/@atomicstrata/ai-sdk) | [Setup](#typescript-and-vercel-ai-sdk) |
| [Effect AI](https://www.npmjs.com/package/@atomicstrata/effect-ai) | [Setup](#native-effect-ai-inference) |
| [Python](#python) and [Rust](#rust) | From this checkout |

## Configuration

Set `AR_RUNTIME_URL` to your operator-provided HTTPS endpoint ending in `/v1`
and `AR_API_KEY` to a Router application key in server-side secret storage.
Plain HTTP is for loopback tests. Use the app slug bound to your key.
Model IDs come from the configured catalog and can change independently of these clients.
Listing a model does not establish that the upstream account can run it.

## TypeScript and Vercel AI SDK

Use Node.js 22.12 or later.

```sh
npm install @atomicstrata/router @atomicstrata/ai-sdk ai@7 @ai-sdk/openai-compatible@3.0.112
```

Use `ai@7` with `@ai-sdk/openai-compatible@3.0.112`, or `ai@6` with
`@ai-sdk/openai-compatible@2.0.94`. The provider is a peer dependency.

```ts
import { generateText } from "ai";
import { createAtomicRouter } from "@atomicstrata/ai-sdk";
import { listModels } from "@atomicstrata/router";

const options = { app: "example-chat", stage: "answer" };
const router = createAtomicRouter(options);
const available = await listModels(options);
const result = await generateText({
  model: router("gpt-5.4-mini"), // choose a chat model from your catalog
  prompt: "Hello",
  headers: { "x-request-id": crypto.randomUUID() },
  maxRetries: 0,
});
```

`routerSettings(options)` in `@atomicstrata/router` supplies `baseURL`, `apiKey`,
`headers` and a redirect-refusing `fetch` for other frameworks. Pass `baseURL`
and `apiKey` explicitly in Workers. Keep the returned settings private.
Inventory failures throw `RouterError` for HTTP errors; inference uses AI SDK errors.

### Effect 4 with Vercel AI SDK

The TypeScript clients use Effect 4 for configuration and model discovery.
Install `effect@^4.2.2` directly if your application imports Effect. The
ordinary functions above run the same operations for synchronous and Promise callers.

```ts
import * as Effect from "effect/Effect";
import { listModelsEffect } from "@atomicstrata/router";
import { createAtomicRouterEffect } from "@atomicstrata/ai-sdk";

const program = Effect.gen(function* () {
  const options = { app: "example-chat" };
  const router = yield* createAtomicRouterEffect(options);
  const models = yield* listModelsEffect(options);
  return { router, models };
});
const { router, models } = await Effect.runPromise(program);
```

`routerSettingsEffect` and `createAtomicRouterEffect` validate configuration
when run. Each run of `listModelsEffect` makes one request. Interrupting the
fiber cancels that request; a caller-supplied `signal` can also cancel it.
The 10-second inventory timeout stays active in either case.
Handle HTTP failures with `Effect.catchTag("RouterError", ...)` to inspect
`status` and `retryAfter`. The Vercel provider still uses AI SDK’s native
streaming, cancellation and retry options.

## Native Effect AI inference

Router works with `@effect/ai-openai-compat` via `/v1/chat/completions`
and `/v1/embeddings`. Use this provider for Effect 4's `effect/ai` services.
The optional `@atomicstrata/effect-ai` package supplies the Router key, app,
stage, URL validation and redirect policy. It has no Vercel dependency.

```sh
npm install @atomicstrata/effect-ai effect@4.2.2 @effect/ai-openai-compat@4.2.2
```

Enable `strict` and
`exactOptionalPropertyTypes` in TypeScript: the provider's 4.2.2 metadata
declarations require the latter when checking library types.

```ts
import { Effect, Stream } from "effect";
import { LanguageModel } from "effect/ai";
import { languageModelLayer } from "@atomicstrata/effect-ai";

const model = languageModelLayer({
  app: "example-chat",
  stage: "answer",
  model: "gpt-5.4-mini", // use a chat ID from your Router catalog
});
const reply = await Effect.runPromise(
  LanguageModel.generateText({ prompt: "What is a receipt?" }).pipe(
    Effect.provide(model),
  ),
);
console.log(reply.text, reply.usage);

// A separate inference request. Consume the stream within the provided scope.
await Effect.runPromise(
  LanguageModel.streamText({ prompt: "Explain streaming." }).pipe(
    Stream.runForEach(part => Effect.sync(() => {
      if (part.type === "text-delta") process.stdout.write(part.delta);
    })),
    Effect.provide(model),
  ),
);
```

```ts
import { Effect } from "effect";
import { EmbeddingModel } from "effect/ai";
import { embeddingModelLayer } from "@atomicstrata/effect-ai";

const batch = await Effect.runPromise(
  Effect.gen(function* () {
    const model = yield* EmbeddingModel.EmbeddingModel;
    return yield* model.embedMany(["one", "two"]);
  }).pipe(Effect.provide(embeddingModelLayer({
    app: "example-search",
    model: "text-embedding-3-small", // choose a catalog embedding ID
  }))),
);
```

Use `clientLayer({ app })` to provide a shared `OpenAiClient` to Effect's
own model layers. Both convenience layers accept the provider's `config`
and pass model IDs through unchanged. Tool execution uses Effect's `Toolkit`;
`LanguageModel.generateObject` needs a Router row with `json_schema`.
See [tested examples](tests/effect.test.js). Inference failures use native
`AiError` values; application code controls retries. Treat provider error
bodies as private.

### Direct setup without Atomic packages

With a trusted HTTPS `/v1` endpoint, the official provider can be configured
directly. This example assumes validated server-side environment variables.

```ts
import { Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";

const client = OpenAiClient.layer({
  apiUrl: process.env.AR_RUNTIME_URL!,
  apiKey: Redacted.make(process.env.AR_API_KEY!),
  transformClient: HttpClient.mapRequest(
    HttpClientRequest.setHeader("x-ar-app", "example-chat"),
  ),
}).pipe(Layer.provide(FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" })),
)));
const model = OpenAiLanguageModel.layer({ model: "gpt-5.4-mini" }).pipe(
  Layer.provide(client),
);
```

## Python

Install `python -m pip install './python[openai]'` at the repository root.
Unset `OPENAI_CUSTOM_HEADERS` to prevent inherited provider headers reaching Router.

```python
from atomic_router import AtomicRouter

with AtomicRouter(app="example-search", stage="reader") as client:
    answer = client.chat.completions.create(
        model="gpt-5.4-mini", messages=[{"role": "user", "content": "Hello"}]
    )
```

`python -m atomic_router doctor --app example-search` checks configuration and
authenticated inventory without inference. `python -m atomic_router models --app example-search`
lists IDs. For apps which own rate limits and need raw HTTP responses,
install `./python` alone and use `router_http_client(app="example-search")` as an
`httpx.Client` context manager. Automatic inference retries default to zero.

## Rust

Add `atomic-router = { path = "../atomic-router-sdk/rust/atomic-router" }` in Cargo.toml.
`atomic_router::from_env("example-chat")?` returns a configured `async-openai`
client. The [test example](rust/atomic-router/examples/fixture.rs) uses synthetic model IDs.
Apps already using Rig with reqwest 0.13 can keep their OpenAI Completions
client and use `atomic_router::transport` for app attribution, timeout and
redirect policy. Configure the endpoint and key separately in Rig.

## Boundaries

Use Chat Completions, not the Responses API. Client libraries keep upstream
models, routing and credential selection on Router. Product budgets, tool
execution, retry policy and per-request trace IDs belong to the caller.
Never forward user-provided headers or destinations. Avoid logging underlying
provider errors verbatim.

## Verification

Run the offline tests with synthetic credentials from the repository root.
Integration tests that require a separate test server are skipped by default.

```sh
npm ci
npm run typecheck
npm test
python3 -m venv .venv
.venv/bin/python -m pip install './python[openai]'
.venv/bin/python -m unittest discover -s tests
cargo test --locked --manifest-path rust/atomic-router/Cargo.toml
```

## License

[MIT](LICENSE). The JavaScript and TypeScript declarations in the original
npm 0.1.0 archives match this source and are covered by this license, although
those archives carry an older `UNLICENSED` metadata field.
