/** A `GET /api/bots` card for the fake environment's bots. */
export function fakeBot(input: {
  readonly id: string;
  readonly name: string;
  readonly threadId: string;
  readonly main?: boolean;
  readonly shape?: string;
  readonly color?: string;
  readonly characterMode?: boolean;
}) {
  return {
    id: input.id,
    handle: input.name.toLowerCase(),
    name: input.name,
    main: input.main ?? false,
    character: "custom",
    threadId: input.threadId,
    characterState: "idle",
    // No Live2D model, so the avatar falls back to the mascot and loads nothing.
    modelPath: null,
    coreScriptUrl: null,
    sealed: false,
    dailyTokenCap: null,
    shape: input.shape ?? "teardrop",
    color: input.color ?? "brown",
    characterMode: input.characterMode ?? false,
    pet: input.characterMode ?? false,
    configuredPet: null,
  };
}
