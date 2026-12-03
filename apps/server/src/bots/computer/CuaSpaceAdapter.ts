import type {
  BotComputerAction,
  BotComputerActionResult,
  BotComputerScreenshot,
  BotComputerSpaceSummary,
  BotComputerToolError,
} from "@t3tools/bots/computer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/**
 * Host-independent Cua adapter: everything T3 asks a Cua host to do, with cua
 * tokens and transport details hidden behind it. The bot never sees this
 * interface's results raw — `BotComputerControl`/`BotComputerService` fence and
 * project them first.
 */

export interface CuaSpaceAvailability {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface CuaCreateSpaceInput {
  readonly name: string;
  /** cua `--on` target: "local" | "auto" | "aws" | "gcp" | "modal" | "host:<name>" | ... */
  readonly target: string;
  readonly image: string;
  readonly network: string;
  readonly displayName?: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface CuaViewerUpstream {
  /** Loopback URL of the ticketed HTML5 viewer, cua ticket already embedded. */
  readonly url: string;
  readonly expiresAtUnix: number;
}

export class CuaSpaceAdapter extends Context.Service<
  CuaSpaceAdapter,
  {
    /** Whether the cua CLI + daemon answer; degraded features check this first. */
    readonly isAvailable: Effect.Effect<CuaSpaceAvailability>;
    /** Every Space the daemon reports; `labels` filters server-side. */
    readonly listSpaces: (input?: {
      readonly labels?: Readonly<Record<string, string>>;
    }) => Effect.Effect<ReadonlyArray<BotComputerSpaceSummary>, BotComputerToolError>;
    readonly createSpace: (
      input: CuaCreateSpaceInput,
    ) => Effect.Effect<BotComputerSpaceSummary, BotComputerToolError>;
    readonly startSpace: (spaceId: string) => Effect.Effect<void, BotComputerToolError>;
    /**
     * Power the Space down. Local gVisor containers lose their filesystem on
     * `spaces stop` (the image is re-created), so containers go through
     * `spaces suspend` — which preserves memory and disk — and VMs use `stop`.
     * See SPIKE.md §3.
     */
    readonly stopSpace: (spaceId: string) => Effect.Effect<void, BotComputerToolError>;
    readonly deleteSpace: (spaceId: string) => Effect.Effect<void, BotComputerToolError>;
    /** Viewer clipboard policy: "viewing" (view-only clipboard) | "ask" | "off". */
    readonly setClipboardPolicy: (
      spaceId: string,
      mode: "viewing" | "ask" | "off",
    ) => Effect.Effect<void, BotComputerToolError>;
    /** Best-effort `computer_clipboard_set ""`; resolves `cleared` instead of failing. */
    readonly clearGuestClipboard: (spaceId: string) => Effect.Effect<{ readonly cleared: boolean }>;
    /**
     * Ticketed HTML5 viewer URL for the proxy slice. Server-side only: the url
     * embeds the cua ticket and is never returned to a model or persisted.
     */
    readonly getViewerUpstream: (input: {
      readonly spaceId: string;
      readonly viewOnly: boolean;
      readonly ttlSeconds: number;
    }) => Effect.Effect<CuaViewerUpstream, BotComputerToolError>;
    /** Live PNG of the Space's screen plus display dimensions. */
    readonly screenshot: (
      spaceId: string,
    ) => Effect.Effect<BotComputerScreenshot, BotComputerToolError>;
    /** One allowed computer action, explicit `sandbox` per call. */
    readonly act: (
      spaceId: string,
      action: BotComputerAction,
      safety?: { readonly description?: string },
    ) => Effect.Effect<BotComputerActionResult, BotComputerToolError>;
    /** `computer_shell` inside the Space. */
    readonly shell: (
      spaceId: string,
      command: string,
      timeoutSeconds?: number,
    ) => Effect.Effect<{ readonly ok: boolean; readonly output?: string }, BotComputerToolError>;
  }
>()("t3/bots/computer/CuaSpaceAdapter") {}

export type CuaSpaceAdapterService = typeof CuaSpaceAdapter.Service;
