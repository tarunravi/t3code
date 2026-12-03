import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BOT_COMPUTER_MANAGED_LABEL,
  BotComputerNotReadyError,
  BotComputerOwnedElsewhereError,
  BotComputerSpaceNotFoundError,
  BotComputerSpacePolicyError,
  BotComputerStaleGenerationError,
  BotComputerUnavailableError,
  type BotComputerPendingTakeover,
} from "@t3tools/bots/computer";
import { ServerSettingsError, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotDatabase from "../BotDatabase.ts";
import * as BotStore from "../BotStore.ts";
import { makeBotComputerControl } from "./BotComputerControl.ts";
import * as BotComputerService from "./BotComputerService.ts";
import * as CuaSpaceAdapter from "./CuaSpaceAdapter.ts";
import * as FakeCuaSpaceAdapter from "./FakeCuaSpaceAdapter.ts";

const isNotReady = Schema.is(BotComputerNotReadyError);
const isStaleGeneration = Schema.is(BotComputerStaleGenerationError);
const isSpacePolicy = Schema.is(BotComputerSpacePolicyError);
const isOwnedElsewhere = Schema.is(BotComputerOwnedElsewhereError);
const isSpaceNotFound = Schema.is(BotComputerSpaceNotFoundError);
const isUnavailable = Schema.is(BotComputerUnavailableError);

// ─── BotComputerControl: pure lock semantics, no services ────────────────────

describe("bot computer control", () => {
  it.effect("fences: non-ready states refuse, generation flips discard results", () =>
    Effect.gen(function* () {
      const control = yield* makeBotComputerControl({ controlState: "ready", generation: 0 });
      const value = yield* control.fenced(Effect.succeed("frame"));
      assert.strictEqual(value, "frame");

      // A generation bump mid-call discards the result instead of delivering it.
      const stale = yield* control.fenced(control.takeControl).pipe(Effect.flip);
      assert.isTrue(isStaleGeneration(stale));

      // human_control now: fenced calls refuse before doing any work.
      const blocked = yield* control.fenced(Effect.succeed("late")).pipe(Effect.flip);
      assert.isTrue(isNotReady(blocked));
      if (isNotReady(blocked)) {
        assert.strictEqual(blocked.controlState, "human_control");
      }
    }),
  );

  it.effect("transitions guard the states they allow", () =>
    Effect.gen(function* () {
      const control = yield* makeBotComputerControl({ controlState: "ready", generation: 5 });

      // requestHelp is idempotent: a repeat ask does not bump the generation.
      yield* control.requestHelp;
      const again = yield* control.requestHelp;
      assert.strictEqual(again.generation, 6);

      yield* control.takeControl;
      const secondHuman = yield* control.takeControl.pipe(Effect.flip);
      assert.isTrue(isSpacePolicy(secondHuman));

      const handed = yield* control.handBack;
      assert.strictEqual(handed.controlState, "ready");
      assert.strictEqual(handed.generation, 8);

      const nothingHeld = yield* control.handBack.pipe(Effect.flip);
      assert.isTrue(isSpacePolicy(nothingHeld));

      const cancelOutOfState = yield* control.cancelAwaitingHelp.pipe(Effect.flip);
      assert.isTrue(isSpacePolicy(cancelOutOfState));
    }),
  );

  it.effect("requestHelp while a human drives is refused and keeps human_control", () =>
    Effect.gen(function* () {
      const control = yield* makeBotComputerControl({ controlState: "ready", generation: 0 });
      yield* control.takeControl;
      const before = yield* control.snapshot;

      const refused = yield* control.requestHelp.pipe(Effect.flip);
      assert.isTrue(isSpacePolicy(refused));

      const after = yield* control.snapshot;
      assert.strictEqual(after.controlState, "human_control");
      assert.strictEqual(after.generation, before.generation);
    }),
  );
});

// ─── Service-level world: real store, fake adapter, mocked threads ───────────

interface Sent {
  readonly threadId: ThreadId;
  readonly text: string;
  readonly mode: string;
  readonly createdBy: string;
  readonly creationSource: string;
  readonly commandId: string;
}

type FakeWorld = Effect.Success<typeof FakeCuaSpaceAdapter.make>;

const makeWorld = (options?: {
  /** Wrap or replace the fake adapter the service layer is built against. */
  readonly adapter?: (fake: FakeWorld) => CuaSpaceAdapter.CuaSpaceAdapter["Service"];
  readonly settingsLayer?: Layer.Layer<ServerSettings.ServerSettingsService, ServerSettingsError>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-computer-" });
    const sends: Array<Sent> = [];

    const storeLayer = BotStore.layer.pipe(
      Layer.provide(BotDatabase.layerAt(path.join(root, "bots.sqlite"))),
    );
    const fake = yield* FakeCuaSpaceAdapter.make;
    const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed({ id: threadId, projectId: "bot-project" } as never),
      sendToThread: (input) =>
        Effect.sync(() => {
          sends.push(input as never);
          return { status: "queued" } as never;
        }),
    });

    const depsLayer = Layer.mergeAll(
      storeLayer,
      Layer.succeed(
        CuaSpaceAdapter.CuaSpaceAdapter,
        options?.adapter === undefined ? fake.service : options.adapter(fake),
      ),
      threadsLayer,
      ...(options?.settingsLayer === undefined ? [] : [options.settingsLayer]),
    );
    // The service layer builds lazily per test so recovery tests can seed first.
    const serviceLayer = BotComputerService.layer.pipe(Layer.provide(depsLayer));
    const deps = yield* Layer.build(depsLayer);
    const store = Context.get(deps, BotStore.BotStore);
    const buildService = Effect.map(Layer.build(serviceLayer), (context) =>
      Context.get(context, BotComputerService.BotComputerService),
    );

    const newBot = (handle: string, threadId?: string) =>
      Effect.gen(function* () {
        const bot = yield* store.create({
          handle,
          name: handle,
          rolePrompt: "test",
          main: false,
          character: "kai",
          memoryRoot: path.join(root, handle),
        });
        if (threadId !== undefined) {
          yield* store.update(bot.id, { mainThreadId: ThreadId.make(threadId) });
        }
        return (yield* store.get(bot.id))!;
      });

    const calls = Effect.map(Ref.get(fake.calls), (entries) =>
      entries.map((entry) => entry.method),
    );

    return { store, buildService, fake, sends, root, newBot, calls };
  });

const world = makeWorld();

it.layer(NodeServices.layer)("bot computer service", (it) => {
  it.effect("attach creates a labelled Space and binds; a second attach is idempotent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");
        const attached = yield* service.attach(bot);
        assert.strictEqual(attached.controlState, "ready");
        assert.isNotNull(attached.space);
        assert.strictEqual(attached.space?.powerState, "running");
        assert.include(Object.keys(attached.space?.labels ?? {}), "t3.managed");
        assert.strictEqual(attached.space?.labels["t3.bot_id"], bot.id);
        assert.strictEqual(attached.space?.labels["t3.bot_handle"], "kai");

        const again = yield* service.attach(bot);
        assert.strictEqual(again.space?.id, attached.space?.id);
        const creates = (yield* w.calls).filter((method) => method === "createSpace");
        assert.strictEqual(creates.length, 1);
      }),
    ),
  );

  it.effect("attach joins only T3-managed Spaces, starts a stopped one, and guards ownership", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const kai = yield* w.newBot("kai");
        const lumi = yield* w.newBot("lumi");

        // A Space T3 did not create stays private: listing hides it and
        // attach refuses it rather than binding a live sign-in to a bot.
        const foreign = yield* w.fake.service.createSpace({
          name: "foreign",
          target: "local",
          image: "img",
          network: "internet",
          labels: {},
        });
        const refused = yield* service.attach(kai, { spaceId: foreign.id }).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(refused));
        assert.isNull(yield* w.store.computer(kai.id));

        const managed = yield* w.fake.service.createSpace({
          name: "shared",
          target: "local",
          image: "img",
          network: "internet",
          labels: { [BOT_COMPUTER_MANAGED_LABEL]: "true" },
        });
        const listed = yield* service.spaces;
        assert.isFalse(listed.some((space) => space.id === foreign.id));
        assert.isTrue(listed.some((space) => space.id === managed.id));

        const joined = yield* service.attach(kai, { spaceId: managed.id });
        assert.strictEqual(joined.space?.id, managed.id);

        const stolen = yield* service.attach(lumi, { spaceId: managed.id }).pipe(Effect.flip);
        assert.isTrue(isOwnedElsewhere(stolen));

        const missing = yield* service.attach(lumi, { spaceId: "local:nope" }).pipe(Effect.flip);
        assert.isTrue(isSpaceNotFound(missing));

        const stopped = yield* w.fake.service.createSpace({
          name: "stopped",
          target: "local",
          image: "img",
          network: "internet",
          labels: { [BOT_COMPUTER_MANAGED_LABEL]: "true" },
        });
        yield* w.fake.service.stopSpace(stopped.id);
        const revived = yield* service.attach(lumi, { spaceId: stopped.id });
        assert.strictEqual(revived.space?.powerState, "running");
        assert.include(yield* w.calls, "startSpace");
      }),
    ),
  );

  it.effect("archiving a bot releases its Space for another bot to attach", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const kai = yield* w.newBot("kai");
        const attached = yield* service.attach(kai);
        assert.isNotNull(attached.space);

        assert.isTrue(yield* w.store.archive("kai"));
        assert.isNull(yield* w.store.computer(kai.id));
        assert.isNull(yield* w.store.computerForSpace(attached.space!.id));

        const lumi = yield* w.newBot("lumi");
        const rebound = yield* service.attach(lumi, { spaceId: attached.space!.id });
        assert.strictEqual(rebound.space?.id, attached.space!.id);
      }),
    ),
  );

  it.effect("attach/detach/reset are refused during a live episode and the episode survives", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        const attached = yield* service.attach(bot);
        yield* service.requestTakeover(bot, { kind: "login", reason: "sign in please" });

        // awaiting_help already protects the request: rebinding refuses early.
        const earlyAttach = yield* service.attach(bot).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(earlyAttach));

        yield* service.takeControl(bot);
        const attachRefused = yield* service.attach(bot).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(attachRefused));
        const detachRefused = yield* service.detach(bot).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(detachRefused));
        const resetRefused = yield* service.reset(bot, { confirm: true }).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(resetRefused));

        // Binding and pending request are intact; the handback still works.
        const row = yield* w.store.computer(bot.id);
        assert.strictEqual(row?.spaceId, attached.space?.id);
        assert.strictEqual(row?.controlState, "human_control");
        assert.strictEqual(row?.pendingTakeover?.reason, "sign in please");

        const back = yield* service.handBack(bot);
        assert.strictEqual(back.controlState, "ready");
        assert.strictEqual(w.sends.length, 1);
      }),
    ),
  );

  it.effect("detach kills the live lock: in-flight fenced work discards", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const screenshotStarted = yield* Deferred.make<void>();
        const releaseScreenshot = yield* Deferred.make<void>();
        const w = yield* makeWorld({
          adapter: (fake) =>
            CuaSpaceAdapter.CuaSpaceAdapter.of({
              ...fake.service,
              screenshot: (spaceId) =>
                Deferred.succeed(screenshotStarted, void 0).pipe(
                  Effect.andThen(Deferred.await(releaseScreenshot)),
                  Effect.andThen(fake.service.screenshot(spaceId)),
                ),
            }),
        });
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");
        yield* service.attach(bot);

        const inFlight = yield* service.observe(bot).pipe(Effect.flip, Effect.forkChild());
        yield* Deferred.await(screenshotStarted);
        yield* service.detach(bot);
        yield* Deferred.succeed(releaseScreenshot, void 0);

        const error = yield* Fiber.join(inFlight);
        assert.isTrue(isStaleGeneration(error));
      }),
    ),
  );

  it.effect("two consecutive proactive note episodes each deliver a continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        yield* service.attach(bot);

        yield* service.takeControl(bot);
        yield* service.handBack(bot, { note: "first done" });
        yield* service.takeControl(bot);
        yield* service.handBack(bot, { note: "second done" });

        assert.strictEqual(w.sends.length, 2);
        assert.include(w.sends[0]?.text, "first done");
        assert.include(w.sends[1]?.text, "second done");
        assert.notStrictEqual(w.sends[0]?.commandId, w.sends[1]?.commandId);
      }),
    ),
  );

  it.effect("bots.computer.enabled=false makes every computer call unavailable", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* makeWorld({
          settingsLayer: ServerSettings.layerTest({ bots: { computer: { enabled: false } } }),
        });
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");

        const attached = yield* service.attach(bot).pipe(Effect.flip);
        assert.isTrue(isUnavailable(attached));
        const acted = yield* service.act(bot, [{ type: "click", x: 1, y: 2 }]).pipe(Effect.flip);
        assert.isTrue(isUnavailable(acted));
        const spaces = yield* service.spaces.pipe(Effect.flip);
        assert.isTrue(isUnavailable(spaces));
        const status = yield* service.snapshot(bot).pipe(Effect.flip);
        assert.isTrue(isUnavailable(status));
      }),
    ),
  );

  it.effect("reset rebuilds the Space on the binding's own image and network", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");
        const attached = yield* service.attach(bot, { network: "none", image: "img-none" });
        assert.strictEqual(attached.space?.network, "none");

        const rebuilt = yield* service.reset(bot, { confirm: true });
        assert.strictEqual(rebuilt.space?.network, "none");
        assert.strictEqual(rebuilt.space?.image, "img-none");
        assert.strictEqual((yield* w.store.computer(bot.id))?.network, "none");
      }),
    ),
  );

  it.effect("requestTakeover is non-blocking and gates observe/act until handback", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        yield* service.attach(bot);

        const awaiting = yield* service.requestTakeover(bot, {
          kind: "login",
          reason: "GitHub sign-in needs you",
          url: "https://github.com/login",
        });
        assert.strictEqual(awaiting.controlState, "awaiting_help");
        assert.strictEqual(awaiting.pendingTakeover?.kind, "login");
        assert.strictEqual(awaiting.pendingTakeover?.reason, "GitHub sign-in needs you");

        const row = yield* w.store.computer(bot.id);
        assert.strictEqual(row?.controlState, "awaiting_help");
        assert.strictEqual(row?.pendingTakeover?.requestId, awaiting.pendingTakeover?.requestId);

        // No frame leaks while help is pending: the adapter is never asked.
        const shot = yield* service.observe(bot).pipe(Effect.flip);
        assert.isTrue(isNotReady(shot));
        const acted = yield* service.act(bot, [{ type: "click", x: 1, y: 2 }]).pipe(Effect.flip);
        assert.isTrue(isNotReady(acted));
        assert.notInclude(yield* w.calls, "screenshot");
      }),
    ),
  );

  it.effect("handback clears the guest clipboard and resumes the bot exactly once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        yield* service.attach(bot);
        yield* service.requestTakeover(bot, { kind: "2fa", reason: "enter the SMS code" });
        const held = yield* service.takeControl(bot, { threadId: "viewer-thread" });
        assert.strictEqual(held.controlState, "human_control");

        const back = yield* service.handBack(bot, { note: "code was 1234" });
        assert.strictEqual(back.controlState, "ready");
        assert.strictEqual(back.pendingTakeover, null);
        assert.include(yield* w.calls, "clearGuestClipboard");

        assert.strictEqual(w.sends.length, 1);
        assert.strictEqual(w.sends[0]?.mode, "queue");
        assert.strictEqual(w.sends[0]?.createdBy, "user");
        assert.strictEqual(w.sends[0]?.creationSource, "server");
        assert.include(String(w.sends[0]?.commandId), `bot-computer-resume:${bot.id}`);
        assert.include(w.sends[0]?.text, "1234");
        assert.strictEqual(String(w.sends[0]?.threadId), "kai-main");

        // The continuation flag is claimed; a second handback can't re-send.
        const second = yield* service.handBack(bot, { note: "again" }).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(second));
        assert.strictEqual(w.sends.length, 1);
      }),
    ),
  );

  it.effect("requestTakeover during human_control is refused and the episode survives", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        yield* service.attach(bot);
        yield* service.requestTakeover(bot, { kind: "login", reason: "sign in please" });
        yield* service.takeControl(bot);

        const refused = yield* service
          .requestTakeover(bot, { kind: "login", reason: "asking again" })
          .pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(refused));

        const state = yield* service.snapshot(bot);
        assert.strictEqual(state.controlState, "human_control");
        assert.strictEqual(state.pendingTakeover?.reason, "sign in please");

        // Handback still resumes exactly once against the original request.
        yield* service.handBack(bot);
        assert.strictEqual(w.sends.length, 1);
      }),
    ),
  );

  it.effect("a plain human session handback without a note sends nothing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        yield* service.attach(bot);
        yield* service.takeControl(bot);
        const back = yield* service.handBack(bot);
        assert.strictEqual(back.controlState, "ready");
        assert.include(yield* w.calls, "clearGuestClipboard");
        assert.strictEqual(w.sends.length, 0);
      }),
    ),
  );

  it.effect("cancelTakeover releases awaiting_help without a continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai", "kai-main");
        yield* service.attach(bot);
        yield* service.requestTakeover(bot, { kind: "captcha", reason: "spin the puzzle" });
        const released = yield* service.cancelTakeover(bot);
        assert.strictEqual(released.controlState, "ready");
        const row = yield* w.store.computer(bot.id);
        assert.strictEqual(row?.pendingTakeover, null);
        assert.strictEqual(w.sends.length, 0);
      }),
    ),
  );

  it.effect("observe returns a frame and act/shell reach the adapter fenced", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");
        yield* service.attach(bot);

        const shot = yield* service.observe(bot);
        assert.strictEqual(shot.mimeType, "image/png");
        assert.isTrue(shot.data.length > 0);

        const results = yield* service.act(bot, [
          { type: "click", x: 10, y: 20 },
          { type: "type", text: "hi" },
        ]);
        assert.deepStrictEqual(
          results.map((result) => result.type),
          ["click", "type"],
        );
        const shelled = yield* service.shell(bot, "ls /");
        assert.isTrue(shelled.ok);
        const calls = yield* w.calls;
        assert.include(calls, "screenshot");
        assert.include(calls, "shell");
      }),
    ),
  );

  it.effect("detached bots answer NotReady; detach returns to detached", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");

        const snap = yield* service.snapshot(bot);
        assert.strictEqual(snap.controlState, "detached");
        const shot = yield* service.observe(bot).pipe(Effect.flip);
        assert.isTrue(isNotReady(shot));

        yield* service.attach(bot);
        yield* service.detach(bot);
        assert.strictEqual((yield* service.snapshot(bot)).controlState, "detached");
        assert.isNull(yield* w.store.computer(bot.id));
      }),
    ),
  );

  it.effect("boot recovery: human_control falls to ready, pending help stays awaiting", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const kai = yield* w.newBot("kai");
        const lumi = yield* w.newBot("lumi");
        const pending: BotComputerPendingTakeover = {
          requestId: "req-1",
          kind: "login",
          reason: "needed a login",
          requestedAt: "2026-01-01T00:00:00Z",
        };
        for (const bot of [kai, lumi]) {
          yield* w.store.bindComputer({
            botId: bot.id,
            spaceId: `local:${bot.handle}-space`,
            spaceName: `${bot.handle}-space`,
            hostTarget: "local",
            image: null,
          });
          yield* w.store.setComputerControlState(bot.id, "human_control");
        }
        yield* w.store.setComputerTakeover(lumi.id, pending, "viewer-thread");

        // Building the service runs the recovery pass against the seeded rows.
        yield* w.buildService;
        assert.strictEqual((yield* w.store.computer(kai.id))?.controlState, "ready");
        assert.strictEqual((yield* w.store.computer(lumi.id))?.controlState, "awaiting_help");

        // A leftover binding recovers fenced behavior too: the lock reflects it.
        const service = yield* w.buildService;
        const snap = yield* service.snapshot(lumi);
        assert.strictEqual(snap.controlState, "awaiting_help");
        const shot = yield* service.observe(lumi).pipe(Effect.flip);
        assert.isTrue(isNotReady(shot));
      }),
    ),
  );

  it.effect("reset requires confirm and rebuilds the bound Space", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const service = yield* w.buildService;
        const bot = yield* w.newBot("kai");
        const attached = yield* service.attach(bot);

        const refused = yield* service.reset(bot, { confirm: false }).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(refused));

        const rebuilt = yield* service.reset(bot, { confirm: true });
        assert.strictEqual(rebuilt.controlState, "ready");
        assert.notStrictEqual(rebuilt.space?.id, attached.space?.id);
        const calls = yield* w.calls;
        assert.include(calls, "deleteSpace");
      }),
    ),
  );
});
