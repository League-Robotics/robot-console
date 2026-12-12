import { MbregistryError, type MbregistryClient } from "./client.js";

import type { ChannelScore, MapRowKind } from "../radio/radioWire.js";

export type { ChannelScore, MapRowKind };

export type MapCaller = Pick<MbregistryClient, "call">;

export interface ChannelScores {
  networkMac: string | null;
  scores: ChannelScore[];
}

export interface ChannelReport {
  channel: number;
  lossPct: number;
  pollsSent: number;
  pollsLost: number;
  windowS: number;
  measuredAt?: number;
  robot?: string;
  relay?: string;
  networkMac?: string;
  networkLabel?: string;
  reportId?: string;
}

export interface StoredReport {
  report_id: string;
  network_mac: string;
  network_label: string | null;
  channel: number;
  loss_pct: number;
  polls_sent: number;
  polls_lost: number;
  window_s: number;
  robot: string | null;
  relay: string | null;
  reporter_host: string;
  measured_at: number;
  received_at: number;
}

export interface MapRow {
  name: string;
  channel: number | null;
  kind: MapRowKind;
  owner_host: string | null;
  set_at: number;
  last_seen: number;
  seen_channel: number | null;
  version_ts: number;
  version_host: string;
  /** Reserved and last-heard radio groups; absent from a registry too old
   * to keep them, null when the writer did not say. */
  radio_group?: number | null;
  seen_group?: number | null;
}

export interface MapListRow extends MapRow {
  conflict: boolean;
  mismatch: boolean;
}

export interface Reservation {
  claimId: string;
  channel: number;
  displaces: string | null;
}

export async function channelsScores(client: MapCaller, networkMac?: string): Promise<ChannelScores> {
  const op: Record<string, unknown> = { op: "channels_scores" };
  if (networkMac !== undefined) op.network_mac = networkMac;
  const r = await client.call(op);
  return { networkMac: (r.network_mac as string | null) ?? null, scores: r.scores as ChannelScore[] };
}

export async function channelsReport(
  client: MapCaller,
  report: ChannelReport,
): Promise<{ stored: boolean; report: StoredReport }> {
  const op: Record<string, unknown> = {
    op: "channels_report",
    channel: report.channel,
    loss_pct: report.lossPct,
    polls_sent: report.pollsSent,
    polls_lost: report.pollsLost,
    window_s: report.windowS,
  };
  const optional: Array<[string, unknown]> = [
    ["measured_at", report.measuredAt],
    ["robot", report.robot],
    ["relay", report.relay],
    ["network_mac", report.networkMac],
    ["network_label", report.networkLabel],
    ["report_id", report.reportId],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined) op[key] = value;
  }
  const r = await client.call(op);
  return { stored: r.stored as boolean, report: r.report as StoredReport };
}

export async function mapList(client: MapCaller): Promise<MapListRow[]> {
  return (await client.call({ op: "map_list" })).rows as MapListRow[];
}

export async function mapFree(client: MapCaller): Promise<number[]> {
  return (await client.call({ op: "map_free" })).channels as number[];
}

export async function mapSeen(client: MapCaller, name: string, channel: number, group: number): Promise<MapRow> {
  return (await client.call({ op: "map_seen", name, channel, group })).row as MapRow;
}

export async function mapReserve(client: MapCaller, name: string, channel?: number, group?: number): Promise<Reservation> {
  const op: Record<string, unknown> = { op: "map_reserve", name };
  if (channel !== undefined) op.channel = channel;
  if (group !== undefined) op.group = group;
  const r = await client.call(op);
  return {
    claimId: r.claim_id as string,
    channel: r.channel as number,
    displaces: (r.displaces as string | null) ?? null,
  };
}

export async function mapCommit(client: MapCaller, claimId: string): Promise<MapRow> {
  return (await client.call({ op: "map_commit", claim_id: claimId })).row as MapRow;
}

export async function mapRelease(client: MapCaller, claimId: string): Promise<boolean> {
  return (await client.call({ op: "map_release", claim_id: claimId })).released as boolean;
}

export function isMapUnavailable(err: unknown): boolean {
  return err instanceof MbregistryError && (err.code === "no_channel_map" || err.code === "invalid_request");
}
