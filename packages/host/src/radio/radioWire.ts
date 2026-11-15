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

export type AssignStep = "checking" | "reserving" | "writing" | "committing" | "rebooting" | "verifying";

export type ConsoleOnlyReason = "not-writable" | "old-firmware" | "not-owner" | "no-channel-map" | "no-registry";

export type RefusedCode = "held" | "claimed" | "recent" | "no_channel" | "channel_out_of_range";

export type FailedStage = "check" | "reserve" | "write" | "read-back" | "commit" | "expired";

export type AssignResult =
  | { outcome: "done"; channel: number; group: number; displaces: string | null; warning: string | null }
  | { outcome: "console-only"; reason: ConsoleOnlyReason; channel: number; group: number; message: string }
  | {
      outcome: "refused";
      code: RefusedCode;
      channel: number;
      holder: string | null;
      nextFree: number | null;
      message: string;
    }
  | { outcome: "needs-confirm"; channel: number; displaces: string }
  | { outcome: "failed"; stage: FailedStage; code: string | null; message: string };

export interface FreeChannel {
  channel: number;
  score: number | null;
  reports: number;
  newest: number | null;
  occupant: string | null;
}

export type MismatchReason = "old-firmware" | "not-stored" | "channel-differs";

export interface RadioInUse {
  channel: number;
  group: number;
  source: "program" | "stored" | "name";
}

export interface RadioMismatch {
  deviceId: number;
  name: string;
  expected: number;
  group: number | null;
  actual: number | null;
  reason: MismatchReason;
  inUse: RadioInUse | null;
  programOverride: boolean;
}

export type RadioVerifyStatus = "ok" | "mismatch" | "no-reservation" | "not-connected" | "unreadable";
