import { MarkedText, markedTextEnglish, translatableMessage } from "../errors/translatable.ts";
import { msg } from "gt-i18n";
import {
  BotComputerAttachInput,
  BotComputerCancelTakeoverInput,
  BotComputerHandbackInput,
  BotComputerPowerInput,
  BotComputerResetInput,
  BotComputerSnapshot,
  BotComputerSpaceSummary,
  BotComputerTakeoverInput,
  BotComputerViewerTicket,
  BotComputerViewerTicketInput,
} from "@t3tools/bots/computer";
import {
  BotId,
  EnvironmentHttpApi,
  EnvironmentHttpCommonError,
  type EnvironmentAuthInvalidError,
  type EnvironmentConnectApprovalPendingError,
  type EnvironmentInternalError,
  type EnvironmentOperationForbiddenError,
  type EnvironmentRequestInvalidError,
  type EnvironmentResourceNotFoundError,
  type EnvironmentScopeRequiredError,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as HttpObservability from "@t3tools/shared/httpObservability";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

const isEnvironmentHttpCommonError = Schema.is(EnvironmentHttpCommonError);

export class RemoteEnvironmentAuthFetchError extends Schema.TaggedError<RemoteEnvironmentAuthFetchError>()(
  "RemoteEnvironmentAuthFetchError",
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.Defect(),
  },
) {}

class RemoteEnvironmentAuthInvalidJsonError extends Schema.TaggedError<RemoteEnvironmentAuthInvalidJsonError>()(
  "RemoteEnvironmentAuthInvalidJsonError",
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.Defect(),
  },
) {}

export class RemoteEnvironmentAuthUndeclaredStatusError extends Schema.TaggedError<RemoteEnvironmentAuthUndeclaredStatusError>()(
  "RemoteEnvironmentAuthUndeclaredStatusError",
  {
    status: Schema.Number,
    requestUrl: Schema.String,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg("Remote environment endpoint {url} returned undeclared status {status}.", {
        url: this.requestUrl,
        status: String(this.status),
      }),
    ];
  }
}

export class RemoteEnvironmentAuthTimeoutError extends Schema.TaggedError<RemoteEnvironmentAuthTimeoutError>()(
  "RemoteEnvironmentAuthTimeoutError",
  {
    requestUrl: Schema.String,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg("Remote environment endpoint {url} timed out after {timeoutMs}ms.", {
        url: this.requestUrl,
        timeoutMs: String(this.timeoutMs),
      }),
    ];
  }
}

const isRemoteEnvironmentAuthTimeoutError = Schema.is(RemoteEnvironmentAuthTimeoutError);

export type RemoteEnvironmentRequestError =
  | EnvironmentRequestInvalidError
  | EnvironmentAuthInvalidError
  | EnvironmentScopeRequiredError
  | EnvironmentOperationForbiddenError
  | EnvironmentResourceNotFoundError
  | EnvironmentInternalError
  | EnvironmentConnectApprovalPendingError
  | RemoteEnvironmentAuthFetchError
  | RemoteEnvironmentAuthInvalidJsonError
  | RemoteEnvironmentAuthUndeclaredStatusError
  | RemoteEnvironmentAuthTimeoutError;

export const layerRemoteHttpClient = (
  fetchFn: typeof globalThis.fetch,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.merge(
    FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn))),
    HttpObservability.layer,
  );

const remoteApiBaseUrl = (httpBaseUrl: string): string => {
  const url = new URL(httpBaseUrl);
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.toString();
};

export const makeEnvironmentHttpApiClient = (httpBaseUrl: string) =>
  HttpApiClient.make(EnvironmentHttpApi, {
    baseUrl: remoteApiBaseUrl(httpBaseUrl),
  });

const BotModelRef = Schema.Struct({ instanceId: ProviderInstanceId, model: TrimmedNonEmptyString });
const BotHandleParams = Schema.Struct({ handle: TrimmedNonEmptyString });

export const EnvironmentBotSummary = Schema.Struct({
  id: BotId,
  handle: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  main: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  shape: Schema.optional(Schema.NullOr(Schema.String)),
  color: Schema.optional(Schema.NullOr(Schema.String)),
  preferredModel: Schema.optionalKey(Schema.NullOr(BotModelRef)),
  effectiveModel: Schema.optionalKey(BotModelRef),
  defaultModel: Schema.optionalKey(BotModelRef),
});
export type EnvironmentBotSummary = typeof EnvironmentBotSummary.Type;

const botAuthHeaders = Schema.Struct({
  authorization: Schema.optionalKey(Schema.String),
  dpop: Schema.optionalKey(Schema.String),
});

// The fork's bot router owns these endpoints separately from the upstream environment API.
const EnvironmentBotsHttpApi = HttpApiGroup.make("bots")
  .add(
    HttpApiEndpoint.get("list", "/api/bots", {
      headers: botAuthHeaders,
      success: Schema.Struct({ bots: Schema.Array(EnvironmentBotSummary) }),
    }),
  )
  .add(
    HttpApiEndpoint.post("createThread", "/api/bots/:handle/threads", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      success: Schema.Struct({ threadId: ThreadId }).pipe(HttpApiSchema.status(201)),
    }),
  )
  .add(
    HttpApiEndpoint.patch("updateSettings", "/api/bots/:handle", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: Schema.Struct({ preferredModel: Schema.NullOr(BotModelRef) }),
      success: Schema.Struct({ bot: EnvironmentBotSummary }),
    }),
  )
  .add(
    HttpApiEndpoint.delete("archive", "/api/bots/:handle", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      success: HttpApiSchema.NoContent,
    }),
  )
  // Bot computers: the viewer session's `url#hash` is an opaque proxy mount;
  // the cua ticket never leaves the server.
  .add(
    HttpApiEndpoint.get("computerSpaces", "/api/bots/spaces", {
      headers: botAuthHeaders,
      success: Schema.Struct({ spaces: Schema.Array(BotComputerSpaceSummary) }),
    }),
  )
  .add(
    HttpApiEndpoint.get("computerStatus", "/api/bots/:handle/computer", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      success: Schema.Struct({ snapshot: BotComputerSnapshot }),
    }),
  )
  .add(
    HttpApiEndpoint.post("computerAttach", "/api/bots/:handle/computer/attach", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerAttachInput,
      success: Schema.Struct({ snapshot: BotComputerSnapshot }),
    }),
  )
  .add(
    HttpApiEndpoint.delete("computerDetach", "/api/bots/:handle/computer", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      success: HttpApiSchema.NoContent,
    }),
  )
  .add(
    HttpApiEndpoint.post("computerPower", "/api/bots/:handle/computer/power", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerPowerInput,
      success: Schema.Struct({ snapshot: BotComputerSnapshot }),
    }),
  )
  .add(
    HttpApiEndpoint.post("computerReset", "/api/bots/:handle/computer/reset", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerResetInput,
      success: Schema.Struct({ snapshot: BotComputerSnapshot }),
    }),
  )
  .add(
    HttpApiEndpoint.post("computerTakeover", "/api/bots/:handle/computer/takeover", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerTakeoverInput,
      success: Schema.Struct({
        snapshot: BotComputerSnapshot,
        viewer: BotComputerViewerTicket,
      }),
    }),
  )
  .add(
    HttpApiEndpoint.post("computerHandback", "/api/bots/:handle/computer/handback", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerHandbackInput,
      success: Schema.Struct({ snapshot: BotComputerSnapshot }),
    }),
  )
  .add(
    HttpApiEndpoint.post("computerCancelTakeover", "/api/bots/:handle/computer/cancel-takeover", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerCancelTakeoverInput,
      success: Schema.Struct({ snapshot: BotComputerSnapshot }),
    }),
  )
  .add(
    HttpApiEndpoint.post("computerViewerTicket", "/api/bots/:handle/computer/viewer-ticket", {
      headers: botAuthHeaders,
      params: BotHandleParams,
      payload: BotComputerViewerTicketInput,
      success: Schema.Struct({ viewer: BotComputerViewerTicket }),
    }),
  );

const EnvironmentGroupClientApi = EnvironmentHttpApi.add(EnvironmentBotsHttpApi);

export const makeEnvironmentHttpApiGroupClient = <
  Group extends keyof typeof EnvironmentGroupClientApi.groups,
>(
  httpBaseUrl: string,
  group: Group,
) =>
  Effect.flatMap(HttpClient.HttpClient, (httpClient) =>
    HttpApiClient.group(EnvironmentGroupClientApi, {
      httpClient,
      group,
      baseUrl: remoteApiBaseUrl(httpBaseUrl),
    }),
  );

export const makeEnvironmentHttpApiUrlBuilder = (httpBaseUrl: string) =>
  HttpApiClient.urlBuilder(EnvironmentGroupClientApi, {
    baseUrl: remoteApiBaseUrl(httpBaseUrl),
  });

const failRemoteRequest = (
  requestUrl: string,
  cause: unknown,
): Effect.Effect<never, RemoteEnvironmentRequestError> => {
  if (isRemoteEnvironmentAuthTimeoutError(cause)) {
    return Effect.fail(cause);
  }
  if (isEnvironmentHttpCommonError(cause)) {
    return Effect.fail(cause);
  }
  if (Schema.isSchemaError(cause)) {
    return Effect.fail(
      new RemoteEnvironmentAuthInvalidJsonError({
        ...translatableMessage(
          msg("Remote environment endpoint returned an invalid response from {url}.", {
            url: requestUrl,
          }),
        ),
        cause,
      }),
    );
  }
  if (HttpClientError.isHttpClientError(cause) && cause.response !== undefined) {
    const response = cause.response;
    if (response.status < 200 || response.status >= 300) {
      return Effect.fail(
        new RemoteEnvironmentAuthUndeclaredStatusError({ requestUrl, status: response.status }),
      );
    }
    return Effect.fail(
      new RemoteEnvironmentAuthInvalidJsonError({
        ...translatableMessage(
          msg("Remote environment endpoint returned an invalid response from {url}.", {
            url: requestUrl,
          }),
        ),
        cause,
      }),
    );
  }
  return Effect.fail(
    new RemoteEnvironmentAuthFetchError({
      ...translatableMessage(
        msg("Failed to fetch remote environment endpoint {url} ({cause}).", {
          url: requestUrl,
          cause: String(cause),
        }),
      ),
      cause,
    }),
  );
};

export const executeEnvironmentHttpRequest = <A, E, R>(
  requestUrl: string,
  timeoutMs: number,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, RemoteEnvironmentRequestError, R> =>
  request.pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new RemoteEnvironmentAuthTimeoutError({ requestUrl, timeoutMs })),
        onSome: Effect.succeed,
      }),
    ),
    Effect.catch((cause) => failRemoteRequest(requestUrl, cause)),
  );
