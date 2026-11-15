import type { ChannelScore, RadioMapRobot, SurveyChannelResult } from "@robot-console/host/src/radio/radioWire.js";
import "./RadioMapChart.css";

export const WARN_LOSS_PCT = 10;

const FIRST_CHANNEL = 11;
const LAST_CHANNEL = 83;
const WIDTH = 900;
const HEIGHT = 300;
const MARGIN = { top: 8, right: 12, bottom: 30, left: 36 };

export interface RadioMapChartProps {
  scores: ChannelScore[];
  results: SurveyChannelResult[];
  robots: RadioMapRobot[];
  currentChannel: number | null;
  firstChannel?: number;
  lastChannel?: number;
}

function successPct(lossPct: number): number {
  return Math.max(0, Math.min(100, 100 - lossPct));
}

export function RadioMapChart({
  scores,
  results,
  robots,
  currentChannel,
  firstChannel = FIRST_CHANNEL,
  lastChannel = LAST_CHANNEL,
}: RadioMapChartProps) {
  const count = lastChannel - firstChannel + 1;
  const plotW = WIDTH - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const colW = plotW / count;
  const barW = Math.max(1, colW * 0.7);
  const colX = (ch: number) => MARGIN.left + (ch - firstChannel) * colW;
  const barX = (ch: number) => colX(ch) + (colW - barW) / 2;
  const baseY = MARGIN.top + plotH;
  const inRange = (ch: number) => ch >= firstChannel && ch <= lastChannel;

  const live = new Map<number, SurveyChannelResult>();
  for (const r of results) {
    if (r.outcome === "measured" && r.lossPct !== null && inRange(r.channel)) live.set(r.channel, r);
  }
  const ghosts = scores.filter((s) => s.score !== null && inRange(s.channel) && !live.has(s.channel));

  const lossByChannel = new Map<number, number>();
  for (const s of scores) if (s.score !== null) lossByChannel.set(s.channel, s.score);
  for (const [ch, r] of live) lossByChannel.set(ch, r.lossPct as number);

  const placed = robots.filter((r) => r.channel !== null && inRange(r.channel));
  const slotOf = new Map<string, number>();
  const seen = new Map<number, number>();
  for (const r of placed) {
    const n = seen.get(r.channel as number) ?? 0;
    slotOf.set(r.name, n);
    seen.set(r.channel as number, n + 1);
  }

  const ticks: number[] = [];
  for (let ch = firstChannel; ch <= lastChannel; ch++) {
    if (ch === firstChannel || ch === lastChannel || ch % 10 === 0) ticks.push(ch);
  }

  return (
    <svg
      className="radio-chart"
      data-testid="radio-chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label="Radio channel success by channel"
    >
      {[0, 50, 100].map((p) => {
        const y = MARGIN.top + plotH * (1 - p / 100);
        return (
          <g key={p}>
            <line className="radio-chart-grid" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={y} y2={y} />
            <text className="radio-chart-axis" x={MARGIN.left - 4} y={y + 3} textAnchor="end">
              {p}%
            </text>
          </g>
        );
      })}

      {currentChannel !== null && inRange(currentChannel) && (
        <rect
          className="radio-chart-current"
          data-testid="radio-current"
          data-channel={currentChannel}
          x={colX(currentChannel)}
          y={MARGIN.top}
          width={colW}
          height={plotH}
        />
      )}

      {placed.map((r) => {
        const ch = r.channel as number;
        const warn = (lossByChannel.get(ch) ?? 0) >= WARN_LOSS_PCT;
        const flagged = r.conflict || r.mismatch;
        const slot = slotOf.get(r.name) ?? 0;
        const x = colX(ch) + colW / 2;
        const y = MARGIN.top;
        const cls = [
          "radio-chart-robot",
          warn ? "radio-chart-robot-warn" : "",
          flagged ? "radio-chart-robot-flag" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <g
            key={r.name}
            className={cls}
            data-testid={`radio-robot-${r.name}`}
            data-channel={ch}
            data-warning={warn ? "true" : "false"}
            data-conflict={r.conflict ? "true" : "false"}
            data-mismatch={r.mismatch ? "true" : "false"}
            data-kind={r.kind}
          >
            <line className="radio-chart-robot-line" x1={x} x2={x} y1={MARGIN.top} y2={baseY} />
            <text
              className="radio-chart-robot-label"
              transform={`translate(${x + slot * 11 + 3} ${y + 4}) rotate(90)`}
            >
              {flagged ? `! ${r.name}` : r.name}
            </text>
          </g>
        );
      })}

      {ghosts.map((s) => {
        const h = (plotH * successPct(s.score as number)) / 100;
        return (
          <rect
            key={s.channel}
            className="radio-chart-ghost"
            data-testid={`radio-ghost-${s.channel}`}
            data-success={successPct(s.score as number)}
            x={barX(s.channel)}
            y={baseY - h}
            width={barW}
            height={h}
          />
        );
      })}

      {[...live.values()].map((r) => {
        const pct = successPct(r.lossPct as number);
        const h = (plotH * pct) / 100;
        return (
          <rect
            key={r.channel}
            className="radio-chart-bar"
            data-testid={`radio-bar-${r.channel}`}
            data-success={pct}
            x={barX(r.channel)}
            y={baseY - h}
            width={barW}
            height={h}
          />
        );
      })}

      <line className="radio-chart-axis-line" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={baseY} y2={baseY} />
      {ticks.map((ch) => (
        <text key={ch} className="radio-chart-axis" x={colX(ch) + colW / 2} y={baseY + 14} textAnchor="middle">
          {ch}
        </text>
      ))}
    </svg>
  );
}
