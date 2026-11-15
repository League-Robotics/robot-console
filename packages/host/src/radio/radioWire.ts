export type MapRowKind = "default" | "reserved" | "none";

export interface ChannelScore {
  channel: number;
  score: number | null;
  reports: number;
  newest: number | null;
  occupant: string | null;
}

export interface RadioMapRobot {
  name: string;
  channel: number | null;
  kind: MapRowKind;
  conflict: boolean;
  mismatch: boolean;
  lossPct: number | null;
}

export interface RadioMap {
  available: boolean;
  networkMac: string | null;
  scores: ChannelScore[];
  robots: RadioMapRobot[];
}

export type SurveyStatus = "idle" | "running" | "stopping";

export interface SurveyChannelResult {
  channel: number;
  outcome: "measured" | "skipped";
  lossPct: number | null;
  pollsSent: number;
  pollsLost: number;
}

export interface SurveyState {
  status: SurveyStatus;
  relayA: string | null;
  relayB: string | null;
  runId: string | null;
  channel: number | null;
  total: number;
  results: SurveyChannelResult[];
  held: number;
  error: string | null;
  notice: string | null;
}
