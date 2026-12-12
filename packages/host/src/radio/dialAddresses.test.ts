import { describe, expect, it } from "vitest";
import { dialAddresses } from "./dialAddresses.js";

// tigez derives channel 52, group 179.
const robot = { radioChannel: 52, radioGroup: 180, radioSource: "robot" as const };

const at = (channel: number, group: number | null = null) => ({ channel, group });

describe("dialAddresses", () => {
  it("uses the name when nothing else is known", () => {
    expect(dialAddresses({ name: "tigez" })).toEqual([{ channel: 52, group: 179, from: "name" }]);
  });

  it("dials the channel the fleet last heard first, then the reservation, then the name", () => {
    expect(dialAddresses({ name: "tigez", hint: { seen: at(72), reserved: at(40) } })).toEqual([
      { channel: 72, group: 179, from: "heard" },
      { channel: 40, group: 179, from: "reserved" },
      { channel: 52, group: 179, from: "name" },
      { channel: 72, group: 10, from: "default" },
    ]);
  });

  it("uses the group the robot reported for a channel the map only knows by number", () => {
    const [first] = dialAddresses({ name: "tigez", device: robot, hint: { seen: at(52), reserved: at(52) } });
    expect(first).toEqual({ channel: 52, group: 180, from: "robot" });
  });

  it("uses the group the map holds, with no group left to guess", () => {
    expect(dialAddresses({ name: "tigez", hint: { seen: at(52, 180), reserved: at(52, 180) } })).toEqual([
      { channel: 52, group: 180, from: "robot" },
      { channel: 52, group: 179, from: "name" },
    ]);
  });

  it("prefers what the robot reported to a channel saved on this computer", () => {
    const saved = { radioChannel: 60, radioGroup: 179, radioSource: "override" as const };
    expect(dialAddresses({ name: "tigez", device: saved, hint: { seen: at(72), reserved: null } }).map((a) => a.channel)).toEqual([72, 60, 52, 72]);
  });

  it("tries each address once", () => {
    const all = dialAddresses({
      name: "tigez",
      device: { radioChannel: 52, radioGroup: 179, radioSource: "robot" },
      hint: { seen: at(52), reserved: at(52) },
      registry: { channel: 52, group: 179 },
      lastUsed: { channel: 52, group: 179 },
    });
    expect(all).toHaveLength(1);
  });

  it("has nothing to dial for a name with no radio address", () => {
    expect(dialAddresses({ name: "sim-1" })).toEqual([]);
  });
});
