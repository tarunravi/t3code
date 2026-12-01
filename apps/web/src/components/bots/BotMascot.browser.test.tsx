import { expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { BotMascot } from "./BotMascot";

it("bobs only while working and respects reduced motion", async () => {
  await using screen = await render(<BotMascot shape="hex" color="teal" size={30} />, {
    router: false,
  });
  const mascot = () => screen.container.querySelector("[data-bot-mascot]");
  const animationName = () => {
    const element = mascot();
    expect(element).not.toBeNull();
    return getComputedStyle(element as Element).animationName;
  };

  expect(animationName()).toBe("none");

  await screen.rerender(<BotMascot shape="hex" color="teal" size={30} working />);
  await vi.waitFor(() => expect(animationName()).toBe("bot-mascot-working-bob"));

  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    await vi.waitFor(() => expect(animationName()).toBe("none"));
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }

  await screen.rerender(<BotMascot shape="hex" color="teal" size={30} />);
  expect(animationName()).toBe("none");
});
