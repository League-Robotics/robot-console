import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { SnapshotDevice, SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import { RadioMapChart } from "../components/RadioMapChart";
import {
  useConnectionStatus,
  useDevices,
  useHostNotice,
  useRadioMap,
  useRelays,
  useSurveyState,
  useWsActions,
} from "../ws/WsProvider";
import "./RadioSurveyPage.css";

interface Bridge {
  linkId: string;
  name: string;
}

export function freeBridges(devices: SnapshotDevice[], leasedLinkIds: ReadonlySet<string>): Bridge[] {
  const bridges: Bridge[] = [];
  for (const device of devices) {
    if (device.kind !== "relay") continue;
    for (const link of device.links) {
      if (isFree(link, leasedLinkIds)) bridges.push({ linkId: link.id, name: device.name });
    }
  }
  return bridges;
}

function isFree(link: SnapshotLink, leasedLinkIds: ReadonlySet<string>): boolean {
  return (
    link.transport === "mbregistry" &&
    (link.state === "discovered" || link.state === "connectable") &&
    link.session === undefined &&
    !leasedLinkIds.has(link.id)
  );
}

export function RadioSurveyPage() {
  const { send } = useWsActions();
  const status = useConnectionStatus();
  const devices = useDevices();
  const relays = useRelays();
  const map = useRadioMap();
  const survey = useSurveyState();
  const hostNotice = useHostNotice();
  const [relayA, setRelayA] = useState("");
  const [relayB, setRelayB] = useState("");
  const baselineNotice = useRef(hostNotice?.id ?? 0);

  useEffect(() => {
    if (status === "open") send({ type: "radio-map-get" });
  }, [status, send]);

  const leased = new Set(relays.filter((r) => r.lease !== null).map((r) => r.linkId));
  const bridges = freeBridges(devices, leased);
  const running = survey !== undefined && survey.status !== "idle";
  const stopping = survey?.status === "stopping";
  const nameOf = (linkId: string | null): string =>
    linkId === null ? "" : (devices.find((d) => d.links.some((l) => l.id === linkId))?.name ?? linkId);

  const shownA = running ? (survey.relayA ?? "") : relayA;
  const shownB = running ? (survey.relayB ?? "") : relayB;
  const canStart = !running && status === "open" && relayA !== "" && relayB !== "" && relayA !== relayB;
  const notice = hostNotice !== undefined && hostNotice.id > baselineNotice.current ? hostNotice : undefined;

  function options(selected: string) {
    const list = bridges.some((b) => b.linkId === selected) || selected === "" ? bridges : [...bridges, { linkId: selected, name: nameOf(selected) }];
    return list.map((b) => (
      <option key={b.linkId} value={b.linkId}>
        {b.name}
      </option>
    ));
  }

  return (
    <section className="radio-survey-page" aria-label="Radio survey" data-testid="radio-survey-page">
      <Link to="/" className="radio-survey-back">
        Back to devices
      </Link>
      <h1>Radio Survey</h1>
      <div className="radio-survey-controls">
        <label className="radio-survey-picker">
          Bridge A
          <select data-testid="survey-relay-a" value={shownA} disabled={running} onChange={(e) => setRelayA(e.target.value)}>
            <option value="">Choose a bridge</option>
            {options(shownA)}
          </select>
        </label>
        <label className="radio-survey-picker">
          Bridge B
          <select data-testid="survey-relay-b" value={shownB} disabled={running} onChange={(e) => setRelayB(e.target.value)}>
            <option value="">Choose a bridge</option>
            {options(shownB)}
          </select>
        </label>
        <button
          type="button"
          className="lg-btn lg-btn--primary"
          data-testid="survey-start"
          disabled={!canStart}
          onClick={() => send({ type: "survey-start", relayA, relayB })}
        >
          Start
        </button>
        <button
          type="button"
          className="lg-btn"
          data-testid="survey-stop"
          disabled={!running || stopping}
          onClick={() => send({ type: "survey-stop" })}
        >
          Stop
        </button>
      </div>
      {!running && bridges.length < 2 && (
        <p className="radio-survey-hint" data-testid="survey-no-bridges">
          A survey needs two free radio bridges.
        </p>
      )}
      {running && (
        <p className="radio-survey-progress" data-testid="survey-progress">
          {stopping ? "Stopping. " : ""}
          {survey.channel !== null ? `Measuring channel ${survey.channel}. ` : ""}
          {`${survey.results.length} of ${survey.total} channels done.`}
          {survey.held > 0 ? ` ${survey.held} held.` : ""}
        </p>
      )}
      {survey?.error != null && (
        <p className="radio-survey-message" role="alert" data-testid="survey-error">
          {survey.error}
        </p>
      )}
      {survey?.notice != null && (
        <p className="radio-survey-message" data-testid="survey-notice">
          {survey.notice}
        </p>
      )}
      {notice !== undefined && (
        <p className="radio-survey-message" role="alert" data-testid="survey-host-notice">
          {notice.text}
        </p>
      )}
      {map?.available === false ? (
        <p className="radio-survey-no-map" data-testid="radio-no-map">
          This registry has no channel map.
        </p>
      ) : (
        <div className="radio-survey-chart" data-testid="radio-survey-chart">
          <RadioMapChart
            scores={map?.scores ?? []}
            results={survey?.results ?? []}
            robots={map?.robots ?? []}
            currentChannel={running ? (survey.channel ?? null) : null}
          />
        </div>
      )}
    </section>
  );
}
