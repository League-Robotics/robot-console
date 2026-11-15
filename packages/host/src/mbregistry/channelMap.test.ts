import { describe, expect, it, vi } from "vitest";

import {
  channelsReport,
  channelsScores,
  isMapUnavailable,
  mapCommit,
  mapFree,
  mapList,
  mapRelease,
  mapReserve,
  mapSeen,
} from "./channelMap.js";
import { MbregistryError } from "./client.js";

function fake(answer: Record<string, unknown>) {
  return { call: vi.fn(async () => answer) };
}

const row = {
  name: "gopiv",
  channel: 63,
  kind: "reserved",
  owner_host: "alpha",
  set_at: 1000000.0,
  last_seen: 1000000.0,
  seen_channel: null,
  version_ts: 1000000.000001,
  version_host: "alpha",
};

describe("channelMap wrappers", () => {
  it("channelsScores sends no network by default and unwraps scores", async () => {
    const scores = [{ channel: 63, score: 2.5, reports: 1, newest: 1000000.0, occupant: null }];
    const c = fake({ ok: true, network_mac: "aa:bb:cc:dd:ee:01", scores });
    expect(await channelsScores(c)).toEqual({ networkMac: "aa:bb:cc:dd:ee:01", scores });
    expect(c.call).toHaveBeenCalledWith({ op: "channels_scores" });
  });

  it("channelsScores passes network_mac and tolerates a null network", async () => {
    const c = fake({ ok: true, network_mac: null, scores: [] });
    expect(await channelsScores(c, "aa:bb")).toEqual({ networkMac: null, scores: [] });
    expect(c.call).toHaveBeenCalledWith({ op: "channels_scores", network_mac: "aa:bb" });
  });

  it("channelsReport sends the documented request", async () => {
    const stored = { report_id: "x", channel: 63 };
    const c = fake({ ok: true, stored: true, report: stored });
    const r = await channelsReport(c, {
      channel: 63,
      lossPct: 2.5,
      pollsSent: 120,
      pollsLost: 3,
      windowS: 300,
      robot: "gopiv",
      relay: "pugit",
    });
    expect(c.call).toHaveBeenCalledWith({
      op: "channels_report",
      channel: 63,
      loss_pct: 2.5,
      polls_sent: 120,
      polls_lost: 3,
      window_s: 300,
      robot: "gopiv",
      relay: "pugit",
    });
    expect(r).toEqual({ stored: true, report: stored });
  });

  it("channelsReport forwards report_id and network fields", async () => {
    const c = fake({ ok: true, stored: false, report: {} });
    await channelsReport(c, {
      channel: 40,
      lossPct: 0,
      pollsSent: 25,
      pollsLost: 0,
      windowS: 1,
      reportId: "r-40",
      networkMac: "aa",
      networkLabel: "lab",
      measuredAt: 5,
    });
    expect(c.call).toHaveBeenCalledWith({
      op: "channels_report",
      channel: 40,
      loss_pct: 0,
      polls_sent: 25,
      polls_lost: 0,
      window_s: 1,
      measured_at: 5,
      network_mac: "aa",
      network_label: "lab",
      report_id: "r-40",
    });
  });

  it("mapList, mapFree, mapSeen", async () => {
    const listRow = { ...row, conflict: false, mismatch: false };
    const l = fake({ ok: true, rows: [listRow] });
    expect(await mapList(l)).toEqual([listRow]);
    expect(l.call).toHaveBeenCalledWith({ op: "map_list" });

    const f = fake({ ok: true, channels: [63, 40, 79] });
    expect(await mapFree(f)).toEqual([63, 40, 79]);
    expect(f.call).toHaveBeenCalledWith({ op: "map_free" });

    const s = fake({ ok: true, row });
    expect(await mapSeen(s, "gopiv", 12)).toEqual(row);
    expect(s.call).toHaveBeenCalledWith({ op: "map_seen", name: "gopiv", channel: 12 });
  });

  it("mapReserve with and without a channel", async () => {
    const c = fake({ ok: true, claim_id: "898a", channel: 63, displaces: null });
    expect(await mapReserve(c, "gopiv")).toEqual({ claimId: "898a", channel: 63, displaces: null });
    expect(c.call).toHaveBeenCalledWith({ op: "map_reserve", name: "gopiv" });
    await mapReserve(c, "vevov", 40);
    expect(c.call).toHaveBeenLastCalledWith({ op: "map_reserve", name: "vevov", channel: 40 });
  });

  it("mapReserve reports a displaced robot", async () => {
    const c = fake({ ok: true, claim_id: "a", channel: 50, displaces: "oldbot" });
    expect((await mapReserve(c, "gopiv")).displaces).toBe("oldbot");
  });

  it("mapCommit and mapRelease", async () => {
    const c = fake({ ok: true, row });
    expect(await mapCommit(c, "898a")).toEqual(row);
    expect(c.call).toHaveBeenCalledWith({ op: "map_commit", claim_id: "898a" });
    const r = fake({ ok: true, released: false });
    expect(await mapRelease(r, "cc2e")).toBe(false);
    expect(r.call).toHaveBeenCalledWith({ op: "map_release", claim_id: "cc2e" });
  });

  it("a refusal propagates with its wire code", async () => {
    const err = new MbregistryError("channel 63 held by gopiv", "held", { holder: "gopiv" });
    const c = { call: vi.fn(async () => Promise.reject(err)) };
    await expect(mapReserve(c, "vevov", 63)).rejects.toMatchObject({ code: "held" });
  });
});

describe("isMapUnavailable", () => {
  it("is true for no_channel_map and invalid_request", () => {
    expect(isMapUnavailable(new MbregistryError("x", "no_channel_map"))).toBe(true);
    expect(isMapUnavailable(new MbregistryError("x", "invalid_request"))).toBe(true);
  });

  it("is false for other refusals and non-registry errors", () => {
    for (const code of ["held", "claimed", "not_owner", "unknown_claim"]) {
      expect(isMapUnavailable(new MbregistryError("x", code))).toBe(false);
    }
    expect(isMapUnavailable(new Error("boom"))).toBe(false);
  });
});
