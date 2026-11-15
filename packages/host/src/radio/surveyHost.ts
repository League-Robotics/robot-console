import { parseLinkAddress } from "../connect/connector.js";
import type { RelayLeaseRevocation } from "../connect/relayLeaseRevocation.js";
import { mbregistryStream } from "../link/adapters/mbregistryStream.js";
import { parseHostPort, type MbregistryClient } from "../mbregistry/client.js";
import type { Store } from "../store/index.js";
import { createSurvey, storeSurveyLeases, type Survey } from "./survey.js";

type RowsReader = Pick<Store, "reconcilerRows">;

export function freeBridgeIds(store: RowsReader): string[] {
  const rows = store.reconcilerRows();
  const relayDevices = new Set(rows.devices.filter((d) => d.kind === "relay").map((d) => d.id));
  const busy = new Set<string>([
    ...rows.sessions.map((s) => s.linkId),
    ...rows.relayLeases.map((l) => l.relayLinkId),
  ]);
  return rows.links
    .filter(
      (l) =>
        l.transport === "mbregistry" &&
        l.deviceId !== null &&
        relayDevices.has(l.deviceId) &&
        l.state === "connectable" &&
        !l.userClosed &&
        !busy.has(l.id),
    )
    .map((l) => l.id);
}

export function surveyRelayProblem(store: RowsReader, relayA: string, relayB: string): string | null {
  if (relayA === relayB) return "choose two different bridges";
  const free = new Set(freeBridgeIds(store));
  for (const relay of [relayA, relayB]) {
    if (!free.has(relay)) return `bridge ${relay} is not free: it must be a connectable radio bridge with no session and no lease`;
  }
  return null;
}

export interface HostSurveyDeps {
  store: Pick<Store, "reconcilerRows" | "acquireRelayLease" | "releaseRelayLease">;
  client: MbregistryClient;
  label: string;
  revocation?: RelayLeaseRevocation;
}

export function createHostSurvey(deps: HostSurveyDeps): Survey {
  const owner = `survey:${deps.label}`;
  return createSurvey({
    client: deps.client,
    leases: storeSurveyLeases(deps.store, deps.revocation, owner),
    openStream(relay) {
      const link = deps.store.reconcilerRows().links.find((l) => l.id === relay);
      if (!link) throw new Error(`unknown bridge ${relay}`);
      const address = parseLinkAddress("mbregistry", link.address);
      if (!("uid" in address)) throw new Error(`bridge ${relay} is not an mbregistry link`);
      return mbregistryStream(
        {
          uid: address.uid,
          host: address.host ?? null,
          endpoint: parseHostPort(typeof address.endpoint === "string" ? address.endpoint : undefined),
        },
        { client: deps.client, kind: "relay", label: deps.label },
      );
    },
  });
}
