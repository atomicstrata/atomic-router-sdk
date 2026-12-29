import * as Effect from "effect/Effect";

async function discardBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // A reset body must not hide an HTTP error we already received.
  }
}

function settings(options) {
  const env = globalThis.process?.env;
  const baseURL = parseBaseURL(options.baseURL ?? env?.AR_RUNTIME_URL);
  const apiKey = parseApiKey(options.apiKey ?? env?.AR_API_KEY);
  const headers = { "x-ar-app": parseApp(options.app) };
  if (options.stage !== undefined)
    headers["x-ar-stage"] = parseApp(options.stage);
  const transport = options.fetch ?? globalThis.fetch;
  if (typeof transport !== "function") throw new TypeError("Invalid fetch");
  // Manual mode also works on Cloudflare Workers.
  async function guardedFetch(input, init) {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.href.startsWith(`${baseURL}/`))
      throw new TypeError("Unexpected Router URL");
    const response = await transport(input, { ...init, redirect: "manual" });
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      void discardBody(response);
      throw new Error("Unexpected redirect from service");
    }
    return response;
  }
  return { baseURL, apiKey, headers, fetch: guardedFetch };
}

export function routerSettingsEffect(options) {
  return Effect.try({
    try: () => settings(options),
    catch: (cause) =>
      cause instanceof TypeError
        ? cause
        : new TypeError("Invalid Router configuration"),
  });
}

export function routerSettings(options) {
  return Effect.runSync(routerSettingsEffect(options));
}

export function listModelsEffect(options) {
  return Effect.gen(function* () {
    const { baseURL, apiKey, headers, fetch } =
      yield* routerSettingsEffect(options);
    return yield* Effect.tryPromise({
      try: async (interrupt) => {
        const signal = AbortSignal.any([
          interrupt,
          AbortSignal.timeout(10000),
          ...(options.signal ? [options.signal] : []),
        ]);
        signal.throwIfAborted();
        const response = await fetch(`${baseURL}/models`, {
          headers: { ...headers, authorization: `Bearer ${apiKey}` },
          signal,
        });
        if (!response.ok) {
          void discardBody(response);
          throw new RouterError(
            response.status,
            response.headers.get("retry-after"),
          );
        }
        const data = (
          await response.json().catch((cause) => {
            if (cause instanceof SyntaxError)
              throw new TypeError("Invalid Router inventory");
            throw cause;
          })
        )?.data;
        if (
          !Array.isArray(data) ||
          !data.every((row) => typeof row?.id === "string")
        )
          throw new TypeError("Invalid Router inventory");
        return data;
      },
      catch: (cause) =>
        cause instanceof Error
          ? cause
          : new Error("Router inventory request failed"),
    });
  });
}

export function listModels(options) {
  return Effect.runPromise(listModelsEffect(options));
}

export class RouterError extends Error {
  constructor(status, retryAfter) {
    super(`Router HTTP ${status}`);
    this._tag = "RouterError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function parseBaseURL(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("Invalid Router URL");
  }
  if (
    !url ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    ) ||
    url.username ||
    url.password ||
    // Catches a bare `?` or `#` too, which URL.search and URL.hash report as empty.
    /[?#]/.test(url.href) ||
    !/\/v1\/?$/.test(url.pathname)
  ) {
    throw new TypeError(
      "createAtomicRouter: baseURL must be an http(s) URL ending in /v1, without credentials, query or fragment",
    );
  }
  return url.href.replace(/\/$/, "");
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function parseApiKey(value) {
  // The message never includes the value, so a mistyped key cannot reach logs.
  if (typeof value !== "string" || !/^ar_[\x21-\x7e]+$/.test(value)) {
    throw new TypeError(
      "createAtomicRouter: apiKey must be a router key starting with ar_, without whitespace",
    );
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function parseApp(value) {
  const app = typeof value === "string" ? value : "";
  // The router ignores header values outside visible ASCII, which would lose attribution.
  if (!/^[\x21-\x7e]+$/.test(app)) {
    throw new TypeError(
      "createAtomicRouter: app must be a non-empty ASCII product slug",
    );
  }
  return app;
}
