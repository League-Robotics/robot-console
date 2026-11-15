/**
 * RadioAddressDialog.tsx — the header's "Radio" button. Channel and Group
 * sit on one row; "Select a free channel" fills them from the registry's
 * channel map; Save sends `radio-save`, and the host reserves the channel,
 * writes it to the robot when it can, and falls back to the console's own
 * address for the robot when it cannot. The dialog reports which of those
 * happened. The host also records the console-side override itself, so this
 * component never sends `set-radio-override` except for "Revert to derived".
 * A stored-address mismatch is kept in the WS store, so the trigger shows a
 * marker even while the dialog is closed.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { nameToRadioAddress } from "@robot-console/protocol";
import type { RadioSourceWire } from "@robot-console/host/src/wsMessages.js";
import type { AssignResult, AssignStep, ConsoleOnlyReason } from "@robot-console/host/src/radio/radioWire.js";
import { useRadioDevice, useRadioMap, useWsActions } from "../ws/WsProvider";
import { validateRadioOverrideInput } from "../lib/radioAddress";
import { Modal } from "./Modal";
import { WARN_LOSS_PCT } from "./RadioMapChart";
import "./FlashDialog.css";
import "./CredentialsDialog.css";
import "./RadioAddressDialog.css";

export interface RadioAddressDialogProps {
  deviceId: number;
  name: string;
  /** The device's resolved radio address; absent before a snapshot naming
   * this device arrives, then the name-derived default is used. */
  radio?: { channel: number; group: number; source: RadioSourceWire };
  triggerClassName?: string;
  triggerContent?: ReactNode;
}

const STEP_TEXT: Record<AssignStep, string> = {
  checking: "Checking the robot...",
  reserving: "Reserving the channel...",
  writing: "Writing the address to the robot...",
  committing: "Confirming the reservation...",
  rebooting: "Restarting the robot...",
  verifying: "Checking that the robot took it...",
};

const CONSOLE_ONLY_TEXT: Record<ConsoleOnlyReason, string> = {
  "not-writable": "The robot is not connected over USB to this computer.",
  "old-firmware": "The robot's firmware has no stored radio setting. It needs newer firmware.",
  "not-owner": "The robot is attached to another computer.",
  "no-channel-map": "The registry has no channel map.",
  "no-registry": "No channel registry is connected.",
};

export const CONSOLE_ONLY_LABEL = "console only: the robot itself is unchanged";

function ResultView({
  name,
  result,
  onUseChannel,
  onConfirm,
  onDismiss,
}: {
  name: string;
  result: AssignResult;
  onUseChannel: (channel: number) => void;
  onConfirm: (channel: number) => void;
  onDismiss: () => void;
}) {
  switch (result.outcome) {
    case "done":
      return (
        <div className="credentials-result credentials-result-ok" role="status" data-testid="radio-result-done">
          <p>
            Saved. {name} now uses channel {result.channel}, group {result.group}.
          </p>
          {result.displaces && <p>{result.displaces} was moved off this channel.</p>}
          {result.warning && (
            <p className="radio-warning" data-testid="radio-result-warning">
              {result.warning}
            </p>
          )}
        </div>
      );
    case "console-only":
      return (
        <div className="credentials-result credentials-result-ok" role="status" data-testid="radio-result-console-only">
          <p>
            <strong data-testid="radio-console-only-label">{CONSOLE_ONLY_LABEL}</strong>
          </p>
          <p>{CONSOLE_ONLY_TEXT[result.reason]}</p>
          <p>
            The console will use channel {result.channel}, group {result.group} for {name}.
          </p>
        </div>
      );
    case "refused": {
      const taken = result.code === "held" || result.code === "claimed";
      return (
        <div className="credentials-error" role="alert" data-testid="radio-result-refused">
          <p>
            {taken
              ? result.holder
                ? `Channel ${result.channel} is held by ${result.holder}.`
                : `Channel ${result.channel} is already taken.`
              : result.message}
          </p>
          {result.nextFree !== null && (
            <button type="button" data-testid="radio-use-next-free" onClick={() => onUseChannel(result.nextFree!)}>
              Use channel {result.nextFree}
            </button>
          )}
        </div>
      );
    }
    case "needs-confirm":
      return (
        <div className="credentials-error" role="alert" data-testid="radio-result-needs-confirm">
          <p>
            Channel {result.channel} belongs to {result.displaces}. Saving will move {result.displaces} to another
            channel.
          </p>
          <div className="radio-inline-actions">
            <button type="button" data-testid="radio-confirm-displace" onClick={() => onConfirm(result.channel)}>
              Move {result.displaces} and save
            </button>
            <button type="button" data-testid="radio-cancel-displace" onClick={onDismiss}>
              Cancel
            </button>
          </div>
        </div>
      );
    case "failed":
      return (
        <p className="credentials-error" role="alert" data-testid="radio-result-failed">
          The write did not take, so the channel was released and nothing changed. {result.message}
        </p>
      );
  }
}

export function RadioAddressDialog({ deviceId, name, radio, triggerClassName = "device-button", triggerContent }: RadioAddressDialogProps) {
  const { send } = useWsActions();
  const radioState = useRadioDevice(deviceId);
  const radioMap = useRadioMap();
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState("");
  const [group, setGroup] = useState("");
  const [reverted, setReverted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveBaseline, setSaveBaseline] = useState(-1);
  const [awaitFree, setAwaitFree] = useState<number | null>(null);
  const [freeNote, setFreeNote] = useState<string | null>(null);
  const [dismissedResult, setDismissedResult] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const saveSeqRef = useRef(-1);
  const freeSeqRef = useRef(-1);
  saveSeqRef.current = radioState?.save?.seq ?? -1;
  freeSeqRef.current = radioState?.free?.seq ?? -1;
  const hasRadio = radio !== undefined;
  const radioChannel = radio?.channel;
  const radioGroup = radio?.group;
  const radioSource = radio?.source;

  useEffect(() => {
    if (!open) {
      return;
    }
    const current = hasRadio
      ? { channel: radioChannel, group: radioGroup }
      : nameToRadioAddress(name);
    setChannel(String(current.channel));
    setGroup(String(current.group));
  }, [open, name, hasRadio, radioChannel, radioGroup, radioSource]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setReverted(false);
    setError(null);
    setFreeNote(null);
    setAwaitFree(null);
    setDismissedResult(false);
    setSaveBaseline(saveSeqRef.current);
  }, [open]);

  useEffect(() => {
    if (open && radioMap === undefined) {
      send({ type: "radio-map-get" });
    }
  }, [open, radioMap, send]);

  const free = radioState?.free;
  useEffect(() => {
    if (awaitFree === null || free === undefined || free.seq <= awaitFree) {
      return;
    }
    setAwaitFree(null);
    const best = free.channels[0];
    if (!free.available) {
      setFreeNote("This registry has no channel map, so a free channel cannot be chosen.");
    } else if (best === undefined) {
      setFreeNote("No free channel was found.");
    } else {
      setChannel(String(best.channel));
      if (free.group !== null) {
        setGroup(String(free.group));
      }
      setFreeNote(`Channel ${best.channel} is free. Click Save to use it.`);
    }
  }, [awaitFree, free]);

  function requestSave(ch: number, gr: number, confirmDisplace?: true): void {
    send({ type: "radio-save", deviceId, channel: ch, group: gr, ...(confirmDisplace ? { confirmDisplace } : {}) });
    setSaveBaseline(saveSeqRef.current);
    setDismissedResult(false);
    setError(null);
    setReverted(false);
  }

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    const ch = Number(channel);
    const gr = Number(group);
    const problem = validateRadioOverrideInput(ch, gr);
    if (problem) {
      setError(problem);
      return;
    }
    requestSave(ch, gr);
  }

  function handleSelectFree(): void {
    setAwaitFree(freeSeqRef.current);
    setFreeNote(null);
    send({ type: "radio-free-channels", deviceId });
  }

  function handleRevert(): void {
    send({ type: "set-radio-override", deviceId, clear: true });
    setError(null);
    setDismissedResult(true);
    setReverted(true);
  }

  function useChannel(next: number): void {
    setChannel(String(next));
    setDismissedResult(true);
    setFreeNote(`Channel ${next} selected. Click Save to use it.`);
  }

  const derived = nameToRadioAddress(name);
  const save = radioState?.save && radioState.save.seq > saveBaseline ? radioState.save : undefined;
  const saving = save?.step != null;
  const mismatch = radioState?.mismatch;
  const mapMissing = radioMap?.available === false;
  const robotLoss = radioMap?.robots.find((robot) => robot.name === name);
  const lossy = robotLoss?.lossPct != null && robotLoss.lossPct >= WARN_LOSS_PCT && robotLoss.channel !== null;

  function mismatchView(): ReactNode {
    if (!mismatch) {
      return null;
    }
    let text: string;
    let canRewrite = false;
    if (mismatch.reason === "old-firmware") {
      text = `${name} needs newer firmware before it can keep a radio address. The channel reserved for it is ${mismatch.expected}.`;
    } else if (mismatch.programOverride) {
      text = `${name}'s program sets its own radio channel, so writing the address again would not change it.`;
    } else if (mismatch.reason === "not-stored") {
      text = `${name} has no radio address stored. The channel reserved for it is ${mismatch.expected}.`;
      canRewrite = true;
    } else {
      text = `${name} is on channel ${mismatch.actual}, but the channel reserved for it is ${mismatch.expected}.`;
      canRewrite = true;
    }
    const rewriteGroup = mismatch.group ?? radioState?.free?.group ?? derived.group;
    return (
      <div className="credentials-error" role="alert" data-testid="radio-mismatch">
        <p>{text}</p>
        {canRewrite && (
          <button type="button" data-testid="radio-write-again" onClick={() => requestSave(mismatch.expected, rewriteGroup)}>
            Write it again
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className={triggerClassName}
        aria-haspopup="dialog"
        data-testid="radio-address-trigger"
        title={mismatch ? "The radio address on the robot does not match" : "Set radio address"}
        onClick={() => setOpen(true)}
      >
        {triggerContent ?? "Set Radio"}
        {mismatch && (
          <span className="radio-mismatch-badge" data-testid="radio-mismatch-badge" aria-label="radio address mismatch">
            !
          </span>
        )}
      </button>
      <Modal
        open={open}
        dialogRef={dialogRef}
        className="flash-dialog"
        ariaLabel="Set radio address"
        testId="radio-address-dialog"
        onClose={() => setOpen(false)}
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        <div className="flash-dialog-panel credentials-panel">
          <div className="flash-dialog-header">
            <h2>Radio address for {name}</h2>
            <button type="button" className="flash-dialog-close" onClick={() => setOpen(false)} aria-label="Close">
              ×
            </button>
          </div>
          <form className="credentials-form" onSubmit={handleSubmit}>
            <div className="radio-address-row" data-testid="radio-address-row">
              <label>
                <span>Channel</span>
                <input data-testid="radio-channel" inputMode="numeric" value={channel} onChange={(event) => setChannel(event.target.value)} />
              </label>
              <label>
                <span>Group</span>
                <input data-testid="radio-group" inputMode="numeric" value={group} onChange={(event) => setGroup(event.target.value)} />
              </label>
            </div>
            <div className="radio-inline-actions">
              <button type="button" data-testid="radio-free" disabled={mapMissing || saving} onClick={handleSelectFree}>
                Select a free channel
              </button>
            </div>
            {mapMissing && (
              <p className="credentials-note" data-testid="radio-free-unavailable">
                This registry has no channel map, so a free channel cannot be chosen.
              </p>
            )}
            {freeNote && (
              <p className="credentials-note" role="status" data-testid="radio-free-note">
                {freeNote}
              </p>
            )}
            {lossy && (
              <p className="radio-warning" role="alert" data-testid="radio-loss-warning">
                Channel {robotLoss?.channel} loses {Math.round(robotLoss?.lossPct ?? 0)}% of messages. A different channel
                may work better.
              </p>
            )}
            {mismatchView()}
            <p className="credentials-note">
              The console uses this address for {name} when connecting through a relay. Save also writes it to the
              robot when the robot is connected over USB to this computer. The name-derived default is{" "}
              {derived.channel}/{derived.group}.
            </p>
            {error && (
              <p className="credentials-error" role="alert" data-testid="radio-error">
                {error}
              </p>
            )}
            {saving && (
              <p className="credentials-note" role="status" data-testid="radio-progress">
                {STEP_TEXT[save!.step!]}
              </p>
            )}
            {save?.result && !dismissedResult && (
              <ResultView
                name={name}
                result={save.result}
                onUseChannel={useChannel}
                onConfirm={(ch) => requestSave(ch, Number(group), true)}
                onDismiss={() => setDismissedResult(true)}
              />
            )}
            {reverted && (
              <p className="credentials-result credentials-result-ok" role="status" data-testid="radio-reverted">
                Reverted. The next relay connection to {name} will use its derived address.
              </p>
            )}
            <div className="credentials-actions">
              <button type="submit" className="credentials-primary" data-testid="radio-save" disabled={saving}>
                Save
              </button>
              {radio?.source === "override" && (
                <button type="button" data-testid="radio-revert" onClick={handleRevert}>
                  Revert to derived
                </button>
              )}
              <button type="button" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </form>
        </div>
      </Modal>
    </>
  );
}
