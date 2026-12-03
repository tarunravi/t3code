// Bot↔Space orchestration: attach/create/rejoin/detach, fenced act/observe,
// non-blocking takeover, handback with best-effort clipboard clear and an
// exactly-one continuation enqueue, and boot-time lock recovery.
import {
  BOT_COMPUTER_BOT_HANDLE_LABEL,
  BOT_COMPUTER_BOT_ID_LABEL,
  BOT_COMPUTER_BOT_NAME_LABEL,
  BOT_COMPUTER_MANAGED_LABEL,
  BotComputerNotReadyError,
  BotComputerOwnedElsewhereError,
  BotComputerSpaceNotFoundError,
  BotComputerSpacePolicyError,
  BotComputerUnavailableError,
  type BotComputerAction,
  type BotComputerActionResult,
  type BotComputerPendingTakeover,
  type BotComputerScreenshot,
  type BotComputerSnapshot,
  type BotComputerSpaceSummary,
  type BotComputerToolError,
} from "@t3tools/bots/computer";
import { type BotId, CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";

import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotStore from "../BotStore.ts";
import * as CuaSpaceAdapter from "./CuaSpaceAdapter.ts";
import { makeBotComputerControl, type BotComputerControl } from "./BotComputerControl.ts";

type Bot = BotStore.StoredBot;

type ServiceError = BotStore.BotStoreError | BotComputerToolError | BotComputerSpacePolicyError;

const isSpacePolicyError = Schema.is(BotComputerSpacePolicyError);

/** Bots list and rejoin only Spaces T3 created; personal Spaces stay private. */
const MANAGED_SPACE_LABELS = { [BOT_COMPUTER_MANAGED_LABEL]: "true" } as const;

export class BotComputerService extends Context.Service<
  BotComputerService,
  {
    readonly availability: Effect.Effect<CuaSpaceAdapter.CuaSpaceAvailability>;
    /** T3-managed Spaces only, for the attach/rejoin picker. */
    readonly spaces: Effect.Effect<ReadonlyArray<BotComputerSpaceSummary>, ServiceError>;
    readonly snapshot: (bot: Bot) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Idempotent: an existing binding returns the current snapshot. */
    readonly attach: (
      bot: Bot,
      input?: {
        readonly spaceId?: string;
        readonly createIfMissing?: boolean;
        readonly displayName?: string;
        readonly image?: string;
        readonly network?: string;
        readonly target?: string;
      },
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Removes the binding only; the Space keeps running. */
    readonly detach: (bot: Bot) => Effect.Effect<void, ServiceError>;
    /** Explicit power control — never called on a timer. */
    readonly power: (
      bot: Bot,
      action: "start" | "stop",
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Wipe + recreate the bound Space; requires `confirm: true`. */
    readonly reset: (
      bot: Bot,
      input: { readonly confirm: boolean },
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Fenced observe: fails unless controlState is `ready` the whole call. */
    readonly observe: (bot: Bot) => Effect.Effect<BotComputerScreenshot, ServiceError>;
    /** Fenced act batch, in order. */
    readonly act: (
      bot: Bot,
      actions: ReadonlyArray<BotComputerAction>,
      safety?: { readonly description?: string },
    ) => Effect.Effect<ReadonlyArray<BotComputerActionResult>, ServiceError>;
    readonly shell: (
      bot: Bot,
      command: string,
      timeoutSeconds?: number,
    ) => Effect.Effect<{ readonly ok: boolean; readonly output?: string }, ServiceError>;
    /** Bot asks for human help; non-blocking, bot stops computer calls after. */
    readonly requestTakeover: (
      bot: Bot,
      input: { readonly kind: string; readonly reason: string; readonly url?: string },
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Human takes over. Rejects when another human already holds control. */
    readonly takeControl: (
      bot: Bot,
      input?: { readonly threadId?: string },
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Human releases control; resumes the bot at most once per episode. */
    readonly handBack: (
      bot: Bot,
      input?: { readonly note?: string },
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Cancels `awaiting_help` without a human ever taking over. */
    readonly cancelTakeover: (
      bot: Bot,
      input?: { readonly note?: string },
    ) => Effect.Effect<BotComputerSnapshot, ServiceError>;
    /** Slice 3 passthrough; the url carries a cua ticket, server-side only. */
    readonly getViewerUpstream: (
      bot: Bot,
      input: { readonly viewOnly: boolean; readonly ttlSeconds: number },
    ) => Effect.Effect<CuaSpaceAdapter.CuaViewerUpstream, ServiceError>;
  }
>()("t3/bots/computer/BotComputerService") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const adapter = yield* CuaSpaceAdapter.CuaSpaceAdapter;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const settingsService = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);

  const controls = yield* Ref.make<Map<string, BotComputerControl>>(new Map());

  const computerSettings = Effect.suspend(() =>
    settingsService._tag === "None"
      ? Effect.succeed(null)
      : settingsService.value.getSettings.pipe(
          Effect.map((settings) => settings.bots.computer),
          Effect.orElseSucceed(() => null),
        ),
  );

  const requireEnabled = Effect.suspend(() =>
    Effect.map(computerSettings, (settings) => settings?.enabled ?? true),
  ).pipe(
    Effect.filterOrFail(
      (enabled) => enabled,
      () =>
        new BotComputerUnavailableError({
          reason: "Bot computers are disabled in Settings (bots.computer.enabled).",
        }),
    ),
  );

  const requireAvailable = Effect.suspend(() =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const status = yield* adapter.isAvailable;
      if (!status.ok) {
        return yield* new BotComputerUnavailableError({
          reason: status.reason ?? "The cua daemon is not reachable.",
        });
      }
    }),
  );

  const resolveTarget = (
    explicit: string | undefined,
    settings: { defaultTarget: string } | null,
  ) => explicit ?? settings?.defaultTarget ?? process.env.T3_CUA_TARGET ?? "local";

  const bindingFor = Effect.fn("BotComputerService.bindingFor")(function* (bot: Bot) {
    const binding = yield* store.computer(bot.id);
    if (binding === null) {
      return yield* new BotComputerNotReadyError({ controlState: "detached" });
    }
    return binding;
  });

  /**
   * Locks materialize lazily from the persisted row — after the boot recovery
   * pass rewrites `control_state`, what the store says is what the lock starts.
   */
  const controlFor = Effect.fn("BotComputerService.controlFor")(function* (
    bot: Bot,
    binding: BotStore.StoredBotComputer,
  ) {
    const present = (yield* Ref.get(controls)).get(bot.id);
    if (present !== undefined) return present;
    const fresh = yield* makeBotComputerControl({
      controlState: binding.controlState,
      generation: 0,
    });
    // Atomic check-or-insert: two fibers materializing at once must not end up
    // with separate locks, or their generation series diverge and fencing breaks.
    return yield* Ref.modify(
      controls,
      (current): readonly [BotComputerControl, Map<string, BotComputerControl>] => {
        const existing = current.get(bot.id);
        if (existing !== undefined) return [existing, current];
        const next = new Map(current);
        next.set(bot.id, fresh);
        return [fresh, next];
      },
    );
  });

  /**
   * Evict the bot's lock and kill it (`detached`, generation++): fenced work
   * still in flight on the old binding must discard, never deliver.
   */
  const evictControl = Effect.fn("BotComputerService.evictControl")(function* (botId: BotId) {
    const present = (yield* Ref.get(controls)).get(botId);
    if (present === undefined) return;
    yield* present.invalidate;
    yield* Ref.update(controls, (current) => {
      if (current.get(botId) !== present) return current;
      const next = new Map(current);
      next.delete(botId);
      return next;
    });
  });

  /**
   * attach/detach/reset rebind the computer; while a help episode is live they
   * would destroy its pending request and strand the human's handback.
   */
  const requireReadyControl = Effect.fn("BotComputerService.requireReadyControl")(function* (
    bot: Bot,
    binding: BotStore.StoredBotComputer,
  ) {
    const control = yield* controlFor(bot, binding);
    const lock = yield* control.snapshot;
    if (lock.controlState !== "ready") {
      return yield* new BotComputerSpacePolicyError({
        spaceId: binding.spaceId,
        reason: `Your computer is ${lock.controlState.replace("_", " ")}; attach, detach, and reset wait for the human's handback.`,
      });
    }
    return control;
  });

  const spaceSummaryFor = (binding: BotStore.StoredBotComputer) =>
    adapter.listSpaces().pipe(
      Effect.map((spaces) => spaces.find((space) => space.id === binding.spaceId) ?? null),
      Effect.orElseSucceed(() => null),
    );

  const snapshot = Effect.fn("BotComputerService.snapshot")(function* (bot: Bot) {
    yield* requireEnabled;
    const settings = yield* computerSettings;
    const availability = yield* adapter.isAvailable;
    const binding = yield* store.computer(bot.id);
    if (binding === null) {
      return {
        botHandle: bot.handle,
        controlState: "detached",
        generation: 0,
        space: null,
        pendingTakeover: null,
        viewerActive: false,
        hostTarget: resolveTarget(undefined, settings),
        adapterReady: availability.ok,
        unavailableReason: availability.ok ? null : (availability.reason ?? "cua unavailable"),
      } satisfies BotComputerSnapshot;
    }
    const control = yield* controlFor(bot, binding);
    const lock = yield* control.snapshot;
    const space = yield* spaceSummaryFor(binding);
    return {
      botHandle: bot.handle,
      controlState: lock.controlState,
      generation: lock.generation,
      space,
      pendingTakeover: binding.pendingTakeover,
      viewerActive: false,
      hostTarget: binding.hostTarget,
      adapterReady: availability.ok,
      unavailableReason: availability.ok ? null : (availability.reason ?? "cua unavailable"),
    } satisfies BotComputerSnapshot;
  });

  const persistState =
    (botId: BotId, binding: { spaceId: string }) =>
    (controlState: "ready" | "awaiting_help" | "human_control") =>
      store.setComputerControlState(botId, controlState).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Could not persist bot computer state.", {
            botId,
            spaceId: binding.spaceId,
            cause,
          }),
        ),
        Effect.ignore,
      );

  const attach = Effect.fn("BotComputerService.attach")(function* (
    bot: Bot,
    input?: {
      readonly spaceId?: string;
      readonly createIfMissing?: boolean;
      readonly displayName?: string;
      readonly image?: string;
      readonly network?: string;
      readonly target?: string;
    },
  ) {
    yield* requireAvailable;
    const existing = yield* store.computer(bot.id);
    if (existing !== null) {
      yield* requireReadyControl(bot, existing);
    }
    if (existing !== null && (input?.spaceId === undefined || input.spaceId === existing.spaceId)) {
      return yield* snapshot(bot);
    }
    const settings = yield* computerSettings;
    const target = resolveTarget(input?.target, settings);
    let space: BotComputerSpaceSummary;
    let createdHere = false;
    if (input?.spaceId !== undefined) {
      const owner = yield* store.computerForSpace(input.spaceId);
      if (owner !== null && owner.botId !== bot.id) {
        return yield* new BotComputerOwnedElsewhereError({
          spaceId: input.spaceId,
          ownerThreadId: owner.botId,
        });
      }
      const candidates = yield* adapter.listSpaces({ labels: MANAGED_SPACE_LABELS });
      const found = candidates.find((candidate) => candidate.id === input.spaceId);
      if (found === undefined) {
        const existsElsewhere = (yield* adapter.listSpaces()).some(
          (candidate) => candidate.id === input.spaceId,
        );
        if (existsElsewhere) {
          return yield* new BotComputerSpacePolicyError({
            spaceId: input.spaceId,
            reason: "That Space is not managed by T3; a bot can only attach to Spaces T3 created.",
          });
        }
        return yield* new BotComputerSpaceNotFoundError({ spaceId: input.spaceId });
      }
      space = found;
      // Attaching to a stopped Space means starting it — a bot cannot work on a
      // powered-off computer, but T3 never stops one on its own.
      if (space.powerState !== "running") {
        yield* adapter.startSpace(space.id);
        space = { ...space, powerState: "running" };
      }
    } else {
      if (input?.createIfMissing === false) {
        return yield* new BotComputerSpaceNotFoundError({
          spaceId: "(no spaceId given and createIfMissing is false)",
        });
      }
      createdHere = true;
      space = yield* adapter.createSpace({
        name: `bot-${bot.handle}-${Buffer.from(SecureRandom.randomBytesUnsafe(3)).toString("hex")}`,
        target,
        image: input?.image ?? settings?.defaultImage ?? "ghcr.io/trycua/linux:24.04",
        network: input?.network ?? settings?.defaultNetwork ?? "internet",
        ...(input?.displayName === undefined ? {} : { displayName: input.displayName }),
        labels: {
          [BOT_COMPUTER_MANAGED_LABEL]: "true",
          [BOT_COMPUTER_BOT_ID_LABEL]: bot.id,
          [BOT_COMPUTER_BOT_HANDLE_LABEL]: bot.handle,
          [BOT_COMPUTER_BOT_NAME_LABEL]: bot.name,
        },
      });
    }
    yield* evictControl(bot.id);
    yield* store
      .bindComputer({
        botId: bot.id,
        spaceId: space.id,
        spaceName: space.displayName,
        hostTarget: target,
        image: space.image,
        network: space.network ?? null,
      })
      .pipe(
        // A Space created for this attach must not leak when the bind fails.
        Effect.tapError(() =>
          createdHere ? adapter.deleteSpace(space.id).pipe(Effect.ignore) : Effect.void,
        ),
      );
    return yield* snapshot(bot);
  });

  const detach = Effect.fn("BotComputerService.detach")(function* (bot: Bot) {
    yield* requireEnabled;
    const binding = yield* store.computer(bot.id);
    if (binding !== null) {
      yield* requireReadyControl(bot, binding);
    }
    yield* store.unbindComputer(bot.id);
    yield* evictControl(bot.id);
  });

  const power = Effect.fn("BotComputerService.power")(function* (
    bot: Bot,
    action: "start" | "stop",
  ) {
    yield* requireEnabled;
    const binding = yield* bindingFor(bot);
    yield* (action === "start" ? adapter.startSpace : adapter.stopSpace)(binding.spaceId);
    return yield* snapshot(bot);
  });

  const reset = Effect.fn("BotComputerService.reset")(function* (
    bot: Bot,
    input: { readonly confirm: boolean },
  ) {
    yield* requireEnabled;
    if (input.confirm !== true) {
      return yield* new BotComputerSpacePolicyError({
        spaceId: "",
        reason: "reset wipes the Space's disk; pass confirm: true.",
      });
    }
    yield* requireAvailable;
    const binding = yield* bindingFor(bot);
    yield* requireReadyControl(bot, binding);
    const settings = yield* computerSettings;
    yield* adapter
      .deleteSpace(binding.spaceId)
      .pipe(
        Effect.catch((error) => Effect.logWarning("Space delete failed during reset", { error })),
      );
    const space = yield* adapter.createSpace({
      name: `${binding.spaceName.replace(/-[0-9a-f]{6}$/u, "") || binding.spaceName}-${Buffer.from(SecureRandom.randomBytesUnsafe(3)).toString("hex")}`,
      target: binding.hostTarget,
      image: binding.image ?? settings?.defaultImage ?? "ghcr.io/trycua/linux:24.04",
      network: binding.network ?? settings?.defaultNetwork ?? "internet",
      labels: {
        [BOT_COMPUTER_MANAGED_LABEL]: "true",
        [BOT_COMPUTER_BOT_ID_LABEL]: bot.id,
        [BOT_COMPUTER_BOT_HANDLE_LABEL]: bot.handle,
        [BOT_COMPUTER_BOT_NAME_LABEL]: bot.name,
      },
    });
    yield* evictControl(bot.id);
    yield* store
      .bindComputer({
        botId: bot.id,
        spaceId: space.id,
        spaceName: space.displayName,
        hostTarget: binding.hostTarget,
        image: space.image,
        network: space.network ?? binding.network,
      })
      .pipe(Effect.tapError(() => adapter.deleteSpace(space.id).pipe(Effect.ignore)));
    return yield* snapshot(bot);
  });

  const fencedBinding = Effect.fn("BotComputerService.fencedBinding")(function* (bot: Bot) {
    const binding = yield* bindingFor(bot);
    const control = yield* controlFor(bot, binding);
    return { binding, control } as const;
  });

  /** Control errors know the bot but not the Space; re-issue them with it. */
  const withSpaceId = <A, E, R>(
    spaceId: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | BotComputerSpacePolicyError, R> =>
    effect.pipe(
      Effect.mapError((error) =>
        isSpacePolicyError(error)
          ? new BotComputerSpacePolicyError({ spaceId, reason: error.reason })
          : error,
      ),
    );

  const observe = Effect.fn("BotComputerService.observe")(function* (bot: Bot) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    return yield* withSpaceId(binding.spaceId, control.fenced(adapter.screenshot(binding.spaceId)));
  });

  const act = Effect.fn("BotComputerService.act")(function* (
    bot: Bot,
    actions: ReadonlyArray<BotComputerAction>,
    safety?: { readonly description?: string },
  ) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    const results: BotComputerActionResult[] = [];
    for (const action of actions) {
      results.push(
        yield* withSpaceId(
          binding.spaceId,
          control.fenced(adapter.act(binding.spaceId, action, safety)),
        ),
      );
    }
    return results;
  });

  const shell = Effect.fn("BotComputerService.shell")(function* (
    bot: Bot,
    command: string,
    timeoutSeconds?: number,
  ) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    return yield* withSpaceId(
      binding.spaceId,
      control.fenced(adapter.shell(binding.spaceId, command, timeoutSeconds)),
    );
  });

  const requestTakeover = Effect.fn("BotComputerService.requestTakeover")(function* (
    bot: Bot,
    input: { readonly kind: string; readonly reason: string; readonly url?: string },
  ) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    yield* withSpaceId(binding.spaceId, control.requestHelp);
    const pending: BotComputerPendingTakeover = {
      requestId: SecureRandom.uuidV4Unsafe(),
      kind: (["login", "2fa", "captcha", "payment", "other"] as const).includes(
        input.kind as "login",
      )
        ? (input.kind as BotComputerPendingTakeover["kind"])
        : "other",
      reason: input.reason,
      ...(input.url === undefined ? {} : { url: input.url }),
      requestedAt: DateTime.formatIso(yield* DateTime.now),
    };
    yield* store.setComputerTakeover(bot.id, pending);
    yield* store.resetComputerContinuation(bot.id);
    yield* persistState(bot.id, binding)("awaiting_help");
    return yield* snapshot(bot);
  });

  const takeControl = Effect.fn("BotComputerService.takeControl")(function* (
    bot: Bot,
    input?: { readonly threadId?: string },
  ) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    yield* withSpaceId(binding.spaceId, control.takeControl);
    // A new episode re-arms the one-shot continuation: without this a
    // human-initiated handback note silently drops after a claimed episode.
    yield* store.resetComputerContinuation(bot.id);
    // Keep any pendingTakeover row — handback consults it to decide whether to resume.
    yield* store.setComputerTakeover(
      bot.id,
      (yield* store.computer(bot.id))?.pendingTakeover ?? null,
      input?.threadId ?? null,
    );
    yield* persistState(bot.id, binding)("human_control");
    return yield* snapshot(bot);
  });

  const enqueueContinuation = Effect.fn("BotComputerService.enqueueContinuation")(function* (
    bot: Bot,
    note: string | undefined,
    pending: BotComputerPendingTakeover | null,
  ) {
    const threadId = bot.mainThreadId;
    if (threadId === null) {
      yield* Effect.logWarning("Bot has no thread; computer handback could not resume it.", {
        botId: bot.id,
      });
      return false;
    }
    const shell = yield* threads
      .getThreadShell(ThreadId.make(threadId))
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) {
      yield* Effect.logWarning("Bot thread missing; computer handback could not resume it.", {
        botId: bot.id,
        threadId,
      });
      return false;
    }
    // A requested episode dedupes on its requestId; a proactive one needs a
    // fresh id per episode or the orchestrator receipt replay eats the resend.
    const requestId = pending?.requestId ?? SecureRandom.uuidV4Unsafe();
    const text =
      note !== undefined
        ? `You have your computer back. The human's note: “${note}”. Resume what you were doing.`
        : pending !== null
          ? `You have your computer back; your ${pending.kind} request (“${pending.reason}”) is resolved. Resume what you were doing.`
          : "You have your computer back. Resume what you were doing.";
    const sent = yield* threads
      .sendToThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`bot-computer-resume:${bot.id}:${requestId}`),
        messageId: MessageId.make(`bot-computer-resume:${bot.id}:${requestId}`),
        threadId: ThreadId.make(threadId),
        text,
        attachments: [],
        // Queued, never steered: a running turn finishes its subject first.
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        Effect.tapError((error) =>
          Effect.logWarning("Bot computer continuation could not be sent.", {
            botId: bot.id,
            error,
          }),
        ),
        Effect.orElseSucceed(() => false),
      );
    // Exactly-once is claimed only after the send lands: a transient failure
    // leaves the episode's continuation deliverable by a later handback, and
    // the deterministic commandId dedupes any actual re-send.
    if (sent) {
      yield* store.claimComputerContinuation(bot.id).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Bot computer continuation flag could not be set.", {
            botId: bot.id,
            error,
          }),
        ),
        Effect.ignore,
      );
    }
    return sent;
  });

  const handBack = Effect.fn("BotComputerService.handBack")(function* (
    bot: Bot,
    input?: { readonly note?: string },
  ) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    const before = yield* store.computer(bot.id);
    const pending = before?.pendingTakeover ?? null;
    // Clipboard contents may be credentials; clear best-effort, never log them.
    const cleared = yield* adapter.clearGuestClipboard(binding.spaceId);
    if (!cleared.cleared) {
      yield* Effect.logWarning("Guest clipboard could not be cleared on handback.", {
        botId: bot.id,
        spaceId: binding.spaceId,
      });
    }
    yield* withSpaceId(binding.spaceId, control.handBack);
    yield* persistState(bot.id, binding)("ready");
    if (pending !== null || input?.note !== undefined) {
      yield* enqueueContinuation(bot, input?.note, pending);
    }
    yield* store.setComputerTakeover(bot.id, null);
    return yield* snapshot(bot);
  });

  const cancelTakeover = Effect.fn("BotComputerService.cancelTakeover")(function* (
    bot: Bot,
    input?: { readonly note?: string },
  ) {
    yield* requireEnabled;
    const { binding, control } = yield* fencedBinding(bot);
    yield* withSpaceId(binding.spaceId, control.cancelAwaitingHelp);
    yield* persistState(bot.id, binding)("ready");
    const pending = (yield* store.computer(bot.id))?.pendingTakeover ?? null;
    yield* store.setComputerTakeover(bot.id, null);
    if (input?.note !== undefined) {
      yield* enqueueContinuation(bot, input.note, pending);
    }
    return yield* snapshot(bot);
  });

  const getViewerUpstream = Effect.fn("BotComputerService.getViewerUpstream")(function* (
    bot: Bot,
    input: { readonly viewOnly: boolean; readonly ttlSeconds: number },
  ) {
    yield* requireEnabled;
    const binding = yield* bindingFor(bot);
    return yield* adapter.getViewerUpstream({
      spaceId: binding.spaceId,
      viewOnly: input.viewOnly,
      ttlSeconds: input.ttlSeconds,
    });
  });

  const spaces = Effect.andThen(
    requireEnabled,
    adapter.listSpaces({ labels: MANAGED_SPACE_LABELS }),
  );

  // Boot recovery: persisted `human_control` with a pending request returns to
  // `awaiting_help` (the human walked away mid-help); without one, to `ready`.
  // In-memory locks materialize lazily from these rows, so this is all they need.
  yield* store.listComputers().pipe(
    Effect.flatMap((bindings) =>
      Effect.forEach(
        bindings,
        (binding) =>
          binding.controlState === "human_control"
            ? store.setComputerControlState(
                binding.botId,
                binding.pendingTakeover === null ? "ready" : "awaiting_help",
              )
            : Effect.void,
        { concurrency: "unbounded", discard: true },
      ),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Bot computer recovery could not read bindings.", { error }),
    ),
  );

  return BotComputerService.of({
    availability: adapter.isAvailable,
    spaces,
    snapshot,
    attach,
    detach,
    power,
    reset,
    observe,
    act,
    shell,
    requestTakeover,
    takeControl,
    handBack,
    cancelTakeover,
    getViewerUpstream,
  });
});

export const layer: Layer.Layer<
  BotComputerService,
  never,
  | BotStore.BotStore
  | CuaSpaceAdapter.CuaSpaceAdapter
  | ThreadManagementService.ThreadManagementService
> = Layer.effect(BotComputerService, make);
