export type BotHttpRoute =
  | { readonly kind: "list" }
  | { readonly kind: "spaces" }
  | { readonly kind: "bot"; readonly handle: string }
  | { readonly kind: "avatar"; readonly handle: string; readonly relativePath: string }
  | { readonly kind: "mcp"; readonly handle: string }
  | { readonly kind: "threads"; readonly handle: string }
  | { readonly kind: "speech"; readonly handle: string }
  | { readonly kind: "transcribe"; readonly handle: string }
  | { readonly kind: "computer"; readonly handle: string; readonly action: BotComputerHttpAction }
  | {
      readonly kind: "computer-viewer";
      readonly handle: string;
      readonly sid: string;
      /** Path under the viewer mount, "" for the mount root. */
      readonly rest: string;
    }
  | { readonly kind: "avatar-error"; readonly handle: string };

/** Phase-1 `/api/bots/:bot/computer/*` actions the parser recognizes. */
export type BotComputerHttpAction =
  | "attach"
  | "status"
  | "spaces"
  | "screenshot"
  | "act"
  | "shell"
  | "request_takeover"
  | "takeover"
  | "handback"
  | "cancel-takeover"
  | "power"
  | "reset"
  | "viewer-ticket";

const COMPUTER_ACTIONS = new Set<BotComputerHttpAction>([
  "attach",
  "status",
  "spaces",
  "screenshot",
  "act",
  "shell",
  "request_takeover",
  "takeover",
  "handback",
  "cancel-takeover",
  "power",
  "reset",
  "viewer-ticket",
]);

const HANDLE = /^[a-z0-9][a-z0-9-_]{0,31}$/;

/** Avatar bytes the panel may load. The Cubism Core file is the only script. */
export function avatarFileAllowed(relativePath: string): boolean {
  if (relativePath.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return false;
  }
  if (relativePath === "live2dcubismcore.min.js") return true;
  return /\.(?:json|png|jpe?g|webp|moc3)$/iu.test(relativePath);
}

export function parseBotHttpPath(pathname: string): BotHttpRoute | null {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (path.includes("\\") || path.includes("\0")) return null;
  if (path === "/api/bots" || path === "/api/bots/") return { kind: "list" };
  if (path === "/api/bots/spaces" || path === "/api/bots/spaces/") return { kind: "spaces" };
  const viewer =
    /^\/api\/bots\/([^/]+)\/computer\/viewer\/s\/([A-Za-z0-9_-]{16,256})(?:\/(.*))?$/u.exec(path);
  if (viewer?.[1] !== undefined && viewer[2] !== undefined) {
    if (!HANDLE.test(viewer[1])) return null;
    const rest = viewer[3] ?? "";
    if (
      rest !== "" &&
      rest.split("/").some((part) => part === "" || part === "." || part === "..")
    ) {
      return null;
    }
    return { kind: "computer-viewer", handle: viewer[1], sid: viewer[2], rest };
  }
  const one = /^\/api\/bots\/([^/]+)\/?$/u.exec(path);
  if (one?.[1] !== undefined) return HANDLE.test(one[1]) ? { kind: "bot", handle: one[1] } : null;
  const avatar = /^\/api\/bots\/([^/]+)\/avatar\/(.+)$/u.exec(path);
  if (avatar?.[1] !== undefined && avatar[2] !== undefined) {
    if (!HANDLE.test(avatar[1]) || !avatarFileAllowed(avatar[2])) return null;
    return { kind: "avatar", handle: avatar[1], relativePath: avatar[2] };
  }
  const mcp = /^\/api\/bots\/([^/]+)\/mcp$/u.exec(path);
  if (mcp?.[1] !== undefined && HANDLE.test(mcp[1])) return { kind: "mcp", handle: mcp[1] };
  const action = /^\/api\/bots\/([^/]+)\/(threads|speech|transcribe|avatar-error)$/u.exec(path);
  if (action?.[1] !== undefined && HANDLE.test(action[1])) {
    const kind = action[2] as "threads" | "speech" | "transcribe" | "avatar-error";
    return { kind, handle: action[1] };
  }
  const computer = /^\/api\/bots\/([^/]+)\/computer(?:\/([^/]+))?\/?$/u.exec(path);
  if (computer?.[1] !== undefined && HANDLE.test(computer[1])) {
    const action = computer[2] === undefined ? "status" : computer[2];
    if (!COMPUTER_ACTIONS.has(action as BotComputerHttpAction)) return null;
    return { kind: "computer", handle: computer[1], action: action as BotComputerHttpAction };
  }
  return null;
}
