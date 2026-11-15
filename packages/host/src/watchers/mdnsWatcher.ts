/**
 * mdnsWatcher.ts — keep `services`/`links(wifi|mbserial|mbrelay)` rows
 * current for whatever mDNS currently advertises (ticket 014-008 /
 * issue `rearch-03-mdns-watcher-rows-requery-aging-address-updates.md`;
 * `docs/design/architecture.md` §6.2). Wraps the existing
 * `discovery/mdnsDiscovery.ts` `MdnsBackend` seam directly — its parsers
 * are sound (per the issue), so this module's own job is the re-query
 * timer, per-type aging, and row-upsert glue that `MdnsDiscovery` itself
 * does not do. Deliberately does **not** go through the `MdnsDiscovery`
 * class: sprint 015 ticket 003 retires `deviceRegistry.ts` (that class's
 * only production caller before this sprint), but `server.ts` still
 * constructs and drives `MdnsDiscovery` directly until ticket 005's
 * composition root rewires it onto the reconciler (see
 * `discovery/mdnsDiscovery.ts`'s own doc comment) — this watcher's rows
 * are read-path-independent of it either way, so the two consumers just
 * happen to share one browse backend, browsed in two separate sessions
 * (an acceptable, called-out duplication until ticket 005 retires the
 * old path for good).
 *
 * ## Per-observation flow
 *
 * Browses all five service types from `specification.md` §4.4:
 * `_mbrelay._tcp`, `_mbserial._tcp`, `_mbflash._tcp`, `_robotlink._tcp`,
 * `_robotlink._udp`. Every `up` (first sight) or `onServiceChange`
 * (a SRV/TXT change on an already-known instance — see
 * `mdnsDiscovery.ts`'s `MdnsBrowser.onServiceChange` doc comment for why
 * this is a *separate* seam from `up`/`down`) upserts a `services` row,
 * then upserts the type's `links` row:
 *
 * - `_robotlink.*` → `links(wifi)`, keyed by TXT `name` (falling back to
 *   the instance name), address `{host, port, ip?}`. Both protocols
 *   collapse to the same link id, mirroring `mdnsDiscovery.ts`'s own
 *   `wifiRobotKey` rule.
 * - `_mbserial._tcp` → `links(mbserial)`; the instance name **is** the
 *   robot's name directly (`wsMessages.ts:572-575`).
 * - `_mbrelay._tcp` → `links(mbrelay)`, address including `registryPort`
 *   parsed from TXT `registry=<port>`.
 *
 * 018-007: `wifi`/`mbserial`/`mbrelay` addresses above all gain an
 * optional `ip` field — the first IPv4-shaped string in this
 * observation's own `MdnsService.addresses` (`firstIpv4`, below;
 * `undefined` when no A/AAAA answer came with this particular
 * observation). `tcpStream.ts` dials this directly instead of ever
 * resolving the `.local` `host` itself — root cause: macOS's dual-stack
 * `net.connect`-by-hostname path can stall ~5s past `LineLink`'s own
 * connect timeout, or return a dead/unscoped IPv6 link-local address,
 * before ever trying IPv4 (confirmed against real hardware — see
 * `sprint.md`). `host`/`port` are kept unconditionally alongside it, for
 * `tcpStream.ts`'s own bounded fallback lookup when no `ip` is stored
 * yet.
 * - `_mbflash._tcp` → `services` only, no `links` row (per the issue:
 *   "not browsed" today, added here, but nothing yet connects to it).
 *
 * A `wifi`/`mbserial` link attaches to a `devices` row by name only when
 * **exactly one owned** device has that name; a `mbrelay` link attaches
 * to a `devices(kind='relay')` row by name only when exactly one such
 * row exists. Either way, more than one match (a real possibility — see
 * architecture.md §4's collision math) leaves the link unassigned
 * (`device_id = NULL`) rather than guessing, same principle as
 * `usbWatcher.ts`'s own device-linking discipline. Ticket 016-008:
 * a `wifi`/`mbserial` link that attaches to an owned device this way is
 * also promoted `discovered` → `connectable` (`promoteOwnedLinkIfDiscovered`,
 * below), mirroring `usbWatcher.ts`'s own naming->connectable promotion,
 * so the reconciler's auto-connect (which only ever considers
 * `connectable` links) actually fires for an owned WiFi/mbserial robot;
 * an unassigned link is left `discovered`.
 *
 * Unlike `wifi`/`mbserial`, a `mbrelay` link with **zero** matching
 * `kind='relay'` devices does not stay unassigned: ticket 016-005 mints
 * one with a synthetic, name-derived id (`nameToValue(name)`, the same
 * convention `store/importers/knownRobots.ts` already uses for a
 * chip-id-less device), or, when the mDNS instance name isn't a
 * well-formed five-letter micro:bit name (e.g. `torture` — ticket
 * 016-008's bench finding), a stable hash of `mbrelay:<instance>` into
 * the negative id range instead (ticket 017-005; see `handleMbrelay`'s
 * own doc comment and `store/index.ts`'s narrowed
 * `deviceIdToName(id) === name` check). This gives a remote mbrelay pool
 * this host has never identified over USB a device row of its own
 * (SUC-005), whatever its advertised name looks like, rather than
 * requiring it to already be a known local relay first. The ambiguous
 * multiple-match case above is unaffected — it still leaves the link
 * unassigned, never minting a third row to "resolve" it.
 *
 * ## Address changes without `down`/`up`
 *
 * A re-announce with a new SRV host/port (or changed TXT) does not, on
 * its own service instance (`fqdn`), fire a fresh `up` — this is exactly
 * the bug the issue calls out. `onServiceChange` is `mdnsWatcher.ts`'s
 * hook for it: each such event still upserts `services`/`links` (so the
 * address is never stale), and if the row's *previous* address differed
 * (compared via the store — no private per-link cache survives a
 * restart), any open `sessions` row for that link is marked
 * `unresponsive` so the (future, sprint 015) reconciler reconnects.
 *
 * ## Re-query and aging
 *
 * `browser.update()` (an optional `MdnsBrowser` capability — see that
 * interface's own doc comment) is called on every browsed type every
 * {@link DEFAULT_REQUERY_INTERVAL_MS}, so a boot announcement missed
 * before this watcher started is recovered within one interval rather
 * than waiting for the advertiser's own periodic announcement. The same
 * interval tick also runs the aging pass — `ageLinks(transport, ttl)`
 * for `wifi`/`mbserial`/`mbrelay`, `pruneServices(type, ttl)` for all
 * five raw `services` rows — and heartbeats a `tasks` row. TTLs live in
 * one constants block below, per the issue's own instruction, and are
 * bench-tunable, not final (`sprint.md`'s Open Questions, "TTL values
 * per mDNS/link type").
 *
 * Per `architecture.md` §6.2 ("no service-type keeps a private liveness
 * map"), a `down` event is deliberately **not** treated as
 * authoritative here — this module ages everything off `last_seen`/TTL
 * instead, so `down` is a no-op below.
 *
 * ## Presence refresh for a continuously-advertised, idle instance
 * (bench defect 1, 2026-09-12)
 *
 * A service that is still present but never changes and never goes
 * away (the common case — a robot sitting idle on the network) fires
 * neither a fresh `up` (bonjour-service only emits that for an instance
 * it has not seen before) nor `onServiceChange` (nothing changed). Left
 * alone, its `last_seen` would only ever have been set once, at first
 * sight, and every such link/service would age to `stale` after one TTL
 * regardless of how continuously it is actually still being answered on
 * the wire — exactly the bench failure this fix addresses (`torture`,
 * every idle `wifi-*` link). `backend.onAnnounce` (an existing seam —
 * `discovery/mdnsDiscovery.ts` already defined and uses it for its own,
 * now-superseded, WiFi-only liveness bookkeeping) reports every raw PTR
 * answer heard on the wire, keyed by fqdn — a periodic re-query
 * (`browser.update()`, above) reliably provokes one from anything still
 * actually present. This module remembers, per fqdn, a small closure
 * that replays the last `up`/`onServiceChange`'s own `services`/`links`
 * touch (`knownByFqdn`, in `startMdnsWatcher` below); `onAnnounce`
 * invokes it, refreshing `last_seen` without pretending anything
 * changed. A backend without `onAnnounce` (or a fqdn this watcher never
 * remembered) simply never touches anything this way — everything ages
 * off `up`/`onServiceChange` alone, exactly as before this fix.
 *
 * ## WiFi on-demand fallback (019-002, replaced 020-002)
 *
 * The `_robotlink._tcp`/`._udp` responder the two sections above
 * describe only ever sends **unsolicited periodic** announcements — it
 * never answers a query, so an owned WiFi robot can go tens of seconds
 * (or longer — purely a function of where host start falls relative to
 * the robot's own announcement interval) with no `links(wifi)` row at
 * all, since nothing in the passive path above ever runs until an
 * announcement actually arrives, or until the next scheduled
 * {@link DEFAULT_REQUERY_INTERVAL_MS} re-query. Confirmed live and
 * intermittent against `tigez` on 2026-09-17: two full bench-harness
 * runs 15 minutes apart, no discovery code changed between them,
 * disagreed about whether its `wifi` link existed at Layer 3 probe time.
 *
 * **019-002's original fallback** (`discovery/wifiOnDemand.ts`'s bounded
 * `dns.lookup(<name>.local)` + TCP-7654-`HELLO` probe) is no longer
 * called from here as of 020-002. **020-001 diagnosed unbounded probe
 * concurrency as the cause of 019-009's 2/10 bench pass rate; that
 * diagnosis was itself incomplete, corrected during 020-002's own
 * measurement** (see `<scratchpad>/020-002/` for the full evidence
 * trail): a solo, completely uncontended `dns.lookup` for a name with no
 * live mDNS answer takes **~5000ms** on this platform (measured three
 * independent ways — a bare isolated script, `scripts/bench/layer1`'s
 * own unrelated `wifi-by-name` check, and a single-device, single-probe
 * repro with `probedNonTarget: false` proving zero contention) — an OS
 * mDNS negative-resolution floor, not a Node/threadpool artifact.
 * `discovery/wifiOnDemand.ts`'s own {@link
 * DEFAULT_WIFI_DNS_LOOKUP_TIMEOUT_MS} (2000ms, inherited from
 * `tcpStream.ts`'s unrelated already-resolved-host use case, never
 * measured against *this* cold-discovery use case) sits **below that
 * floor** — every cache-miss lookup is guaranteed to hit the timeout
 * before the OS would ever have answered, so the probe cannot
 * structurally distinguish "this robot is not there" from "this name is
 * not cached yet," regardless of concurrency. Concurrency was a real,
 * confirmed **multiplier** on top of that (5 concurrent uncapped lookups
 * measured at 2x the solo wall-clock time — each occupies a libuv
 * threadpool worker for its *entire* ~5s duration, `withTimeout` never
 * cancels the underlying call, so a "settled" (timed-out) lookup keeps
 * silently occupying a real thread for its full natural duration) — this
 * is why 020-001's `UV_THREADPOOL_SIZE=32` A/B looked like a fix: more
 * workers halve queueing delay stacked on top of a budget that was
 * already too tight, occasionally landing a lookup under 2000ms by luck.
 * It was never the primary cause.
 *
 * Rather than raise the timeout to match the measured floor (still a
 * multi-second user-facing wait, and still just widening a window a
 * future fleet/network could exceed again), **`triggerWifiOnDemandProbes`
 * now accelerates the exact same push-based mechanism the passive path
 * above already uses**: it re-issues `browser.update()` against the
 * `_robotlink._tcp`/`._udp` browsers immediately (rather than waiting for
 * the next scheduled {@link DEFAULT_REQUERY_INTERVAL_MS} tick) whenever
 * at least one owned, non-relay device has no live `wifi` link, and
 * repeats that at {@link DEFAULT_WIFI_FAST_REQUERY_INTERVAL_MS} for up to
 * {@link DEFAULT_WIFI_FAST_REQUERY_MAX_ATTEMPTS} attempts while any such
 * device remains unlinked. This has **no failure timeout to get wrong**:
 * `update()` just re-sends the same mDNS query the passive path already
 * relies on, any response arrives through the *already-wired*
 * `up`/`onServiceChange` handlers (`handleWifi`, the same one the passive
 * path uses — no new confirmation step, same trust model the
 * `mbserial`/`mbrelay` passive paths already use with no TCP/HELLO check
 * either), and a robot that is genuinely absent simply never answers —
 * exactly like today's plain passive path already behaves, just polled
 * far more eagerly while it matters. After
 * {@link DEFAULT_WIFI_FAST_REQUERY_MAX_ATTEMPTS} attempts (a device with
 * no actual WiFi path — a USB-only or relay-only owned robot — will never
 * answer), the fast interval clears itself and that device simply rides
 * the normal {@link DEFAULT_REQUERY_INTERVAL_MS} cadence forever after,
 * same as it always would have.
 *
 * `dns.resolve4` (020-001's other, "more robust" suggestion — c-ares
 * async I/O off the threadpool entirely) was evaluated and empirically
 * rejected for either design: it bypasses the system resolver entirely
 * and does not do mDNS at all, so it fails outright (`ENOTFOUND`) for the
 * exact `<name>.local` records this module needs — confirmed against two
 * real, live bench robots (`<scratchpad>/020-002/resolve-ab-run1.log`).
 * Raising `UV_THREADPOOL_SIZE` globally was also considered and rejected:
 * a blunt, process-wide lever affecting every other threadpool consumer
 * (`fs`, `crypto`, `zlib`, `better-sqlite3` I/O), and it does not remove
 * the underlying floor, only shrinks the odds of hitting it.
 *
 * ## Injectable seams
 *
 * `deps.backend` is a required {@link MdnsBackend} (this ticket does not
 * construct a default real backend — ticket 009 is the first thing that
 * runs this watcher for real and supplies one, e.g. sharing
 * `mdnsDiscovery.ts`'s own real backend construction). `deps.now`
 * defaults to `Date.now`. Tests substitute a fully synthetic fake
 * backend/browser (mirroring `mdnsDiscovery.test.ts`'s own fixtures) and
 * drive the re-query/aging interval via vitest's fake timers — no real
 * multicast socket and no real wall-clock wait anywhere in this
 * module's own suite.
 */
import { networkInterfaces } from "node:os";
import { nameToValue, nameToWifiAddress } from "@robot-console/protocol";
import { isLocalMdnsService } from "../localHost.js";
import { Store, type Transport } from "../store/index.js";
import type { MdnsBackend, MdnsBrowser, MdnsFindOptions, MdnsService } from "../discovery/mdnsDiscovery.js";
import { probeWifiOnDemand } from "../discovery/wifiOnDemand.js";

/** How often every browsed type's `browser.update()` re-issues its PTR
 * query, so a missed boot announcement is recovered within one
 * interval (issue rearch-03; architecture.md §6.2). Also the tick that
 * drives the aging pass below. Bench-tunable, not final — see
 * `sprint.md`'s Open Questions ("TTL values per mDNS/link type"). */
export const DEFAULT_REQUERY_INTERVAL_MS = 30_000;

/** Per-type `links`/`services` TTLs — one constants block, per the
 * issue's own instruction ("TTLs per type in one constants block").
 * ~180s matches today's WiFi sweep default (`mdnsDiscovery.ts`'s
 * `DEFAULT_WIFI_STALE_AFTER_MS`, 150s) plus slack for the 30s re-query
 * interval above, per `sprint.md`'s Open Questions suggestion. Every
 * value here is bench-tunable, not a final answer — confirm with the
 * stakeholder after the bench pass. */
export const DEFAULT_WIFI_TTL_MS = 180_000;
export const DEFAULT_MBSERIAL_TTL_MS = 180_000;
export const DEFAULT_MBRELAY_TTL_MS = 180_000;
/** `_mbflash._tcp` writes only a `services` row (no `links` row, see
 * the module doc comment) — same TTL family, applied to the `services`
 * prune pass only. */
export const DEFAULT_MBFLASH_TTL_MS = 180_000;
/** `links(radio)` TTL for {@link Store.ageRadioLinks} (ticket 018-005;
 * `docs/design/architecture.md` §6.2's aging rule, extended to `radio`).
 * Run from this same watcher's re-query/aging tick, not
 * `watchers/relaySweeper.ts`'s own scan tick, even though that module
 * is what actually creates/updates `links(radio)` rows
 * (`recordCandidateOutcome`) — deliberately, so radio-link aging keeps
 * running even when the sweeper itself is disabled
 * (`--no-sweep`/`ROBOT_CONSOLE_DISABLE_SWEEP=1`, `runtime.ts`'s own
 * `disableSweep`), exactly the bench harness's own Layer 2/3 host
 * instances (018-005 Step 0b). Matches the other TTLs above (180s) —
 * bench-tunable, not final. */
export const DEFAULT_RADIO_TTL_MS = 180_000;

/** 020-002: how often `triggerWifiOnDemandProbes` re-issues an
 * accelerated `browser.update()` for the `_robotlink._tcp`/`._udp`
 * browsers while at least one owned, non-relay device has no live `wifi`
 * link. Far tighter than {@link DEFAULT_REQUERY_INTERVAL_MS} (30s) —
 * this is the mechanism that closes the "wait up to a full tick" gap the
 * on-demand fallback exists for, without any per-call timeout to get
 * wrong (module doc comment's "WiFi on-demand fallback" section).
 * Bench-tunable via {@link MdnsWatcherOptions.wifiFastRequeryIntervalMs}. */
export const DEFAULT_WIFI_FAST_REQUERY_INTERVAL_MS = 2_000;

/** 020-002: how many {@link DEFAULT_WIFI_FAST_REQUERY_INTERVAL_MS} ticks
 * the accelerated re-query keeps running for a still-unlinked owned
 * device before giving up and falling back to the normal
 * {@link DEFAULT_REQUERY_INTERVAL_MS} cadence forever after (a device
 * with no actual WiFi path — USB-only or relay-only — will never answer,
 * and this bounds how long this module keeps polling it eagerly for
 * nothing). 10 attempts at the default 2s interval is 20s, comfortably
 * under one normal 30s tick, so a device that *does* have a WiFi path
 * gets every realistic chance to answer before falling back. Bench-
 * tunable via {@link MdnsWatcherOptions.wifiFastRequeryMaxAttempts}. */
export const DEFAULT_WIFI_FAST_REQUERY_MAX_ATTEMPTS = 10;

/** `tasks.name` this watcher heartbeats every browse cycle. */
const TASK_NAME = "mdnsWatcher";

const RELAY_FIND: MdnsFindOptions = { type: "mbrelay", protocol: "tcp" };
const SERIAL_FIND: MdnsFindOptions = { type: "mbserial", protocol: "tcp" };
const FLASH_FIND: MdnsFindOptions = { type: "mbflash", protocol: "tcp" };
const ROBOTLINK_TCP_FIND: MdnsFindOptions = { type: "robotlink", protocol: "tcp" };
const ROBOTLINK_UDP_FIND: MdnsFindOptions = { type: "robotlink", protocol: "udp" };

/** `services.type` column value for one browsed find -- unique per
 * type+protocol so `_robotlink._tcp`/`_robotlink._udp` (and any other
 * same-`type`-different-`protocol` pair) get distinct raw rows even
 * though `_robotlink.*` collapses to one `links(wifi)` row. */
function serviceRowType(find: MdnsFindOptions): string {
  return `${find.type}.${find.protocol}`;
}

/** `^\d{1,3}(\.\d{1,3}){3}$` — a plain dotted-quad shape check, not a
 * full validator (no per-octet 0-255 range check): `MdnsService.addresses`
 * only ever carries what `bonjour-service` itself parsed out of a real
 * A/AAAA answer, so an IPv4-shaped string here is already a real
 * address, never attacker- or user-supplied text this needs to defend
 * against. */
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * 018-007: the first IPv4-shaped address in `addresses` (mixed IPv4/
 * IPv6 strings — `MdnsService.addresses`'s own doc comment), or
 * `undefined` if none is present (e.g. a response this cycle carried
 * only an AAAA answer, or none at all). This is exactly the address
 * `tcpStream.ts` dials directly instead of ever resolving `host` (a
 * `.local` hostname) itself — root-causing the WiFi/mbserial connect
 * hang this ticket fixes (`sprint.md`'s own root-cause section).
 */
function firstIpv4(addresses: readonly string[] | undefined): string | undefined {
  const candidates = addresses?.filter((address) => IPV4_PATTERN.test(address)) ?? [];
  return candidates.find((address) => onLocalSubnet(address)) ?? candidates[0];
}

/** Whether `address` is on a subnet one of this host's interfaces is
 * attached to -- a host on two networks advertises both addresses, and
 * only one of them may be reachable from here. */
export function onLocalSubnet(address: string, interfaces = networkInterfaces()): boolean {
  const ip = ipv4ToInt(address);
  return Object.values(interfaces).some((entries) =>
    (entries ?? []).some((entry) => {
      if (entry.family !== "IPv4" || entry.internal) return false;
      const mask = ipv4ToInt(entry.netmask);
      return (ip & mask) === (ipv4ToInt(entry.address) & mask);
    }),
  );
}

function ipv4ToInt(address: string): number {
  return address.split(".").reduce((value, octet) => ((value << 8) | Number(octet)) >>> 0, 0);
}

/**
 * Parse a raw TXT `registry` field into a port number. Never throws —
 * mirrors `mdnsDiscovery.ts`'s own `parseRegistryPort` discipline
 * exactly (duplicated here, not imported, since that function is
 * private to that module and this one is a small, self-contained
 * parser rather than a shared dependency).
 */
function parseRegistryPort(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  return parsed > 0 && parsed <= 65535 ? parsed : undefined;
}

/** Injectable seams. See the module doc comment's "Injectable seams"
 * section. */
export interface MdnsWatcherDeps {
  /** The mDNS backend. No default — this ticket does not construct a
   * real one (ticket 009 is the first runner of this watcher and
   * supplies it). Tests inject a fully synthetic fake. */
  backend: MdnsBackend;
  /** Wall-clock reader for every store timestamp and TTL comparison.
   * Defaults to `Date.now`. */
  now?: () => number;
  /** The unicast-DNS robot probe. Defaults to {@link probeWifiOnDemand}. */
  probeWifi?: typeof probeWifiOnDemand;
}

export interface MdnsWatcherOptions {
  /** DNS domains (e.g. `home`) under which an owned robot with no live
   * `wifi` link is also looked up as `<name>.<domain>`, for networks
   * where mDNS does not reach this host. Defaults to none. */
  wifiDnsDomains?: readonly string[];
  /** Also try each such robot at the fixed address its name derives,
   * `10.55.<group>.<channel>`, before any DNS domain. Defaults to off. */
  wifiDerivedAddress?: boolean;
  /** How often `browser.update()` is called on every browsed type, and
   * how often the aging pass runs. Defaults to
   * {@link DEFAULT_REQUERY_INTERVAL_MS}. */
  requeryIntervalMs?: number;
  /** `links(wifi)` / matching `_robotlink.*` `services` TTL. Defaults
   * to {@link DEFAULT_WIFI_TTL_MS}. */
  wifiTtlMs?: number;
  /** `links(mbserial)` / `_mbserial._tcp` `services` TTL. Defaults to
   * {@link DEFAULT_MBSERIAL_TTL_MS}. */
  mbserialTtlMs?: number;
  /** `links(mbrelay)` / `_mbrelay._tcp` `services` TTL. Defaults to
   * {@link DEFAULT_MBRELAY_TTL_MS}. */
  mbrelayTtlMs?: number;
  /** `_mbflash._tcp` `services`-only TTL. Defaults to
   * {@link DEFAULT_MBFLASH_TTL_MS}. */
  mbflashTtlMs?: number;
  /** `links(radio)` TTL (018-005). Defaults to
   * {@link DEFAULT_RADIO_TTL_MS}. */
  radioTtlMs?: number;
  /** 020-002: how often the accelerated WiFi re-query fires while any
   * owned, non-relay device has no live `wifi` link. Defaults to
   * {@link DEFAULT_WIFI_FAST_REQUERY_INTERVAL_MS}. See the module doc
   * comment's "WiFi on-demand fallback" section. */
  wifiFastRequeryIntervalMs?: number;
  /** 020-002: how many accelerated-re-query attempts a still-unlinked
   * owned device gets before falling back to the normal
   * {@link DEFAULT_REQUERY_INTERVAL_MS} cadence. Defaults to
   * {@link DEFAULT_WIFI_FAST_REQUERY_MAX_ATTEMPTS}. */
  wifiFastRequeryMaxAttempts?: number;
  /** Sprint 018 ticket 006: browsed types to skip entirely — no
   * `backend.find()` call is ever made for a listed type, so no PTR
   * query is issued and no `services`/`links` row for it is ever
   * written. An additive constructor flag, not a code deletion: this
   * module's own `_mbrelay`/`_mbserial`/`_mbflash` handling (and this
   * suite's own tests for each) stay intact for when a future sprint
   * re-enables them. `"robotlink"` (WiFi, `_robotlink._tcp`/
   * `_robotlink._udp`) is deliberately not a value this accepts —
   * disabling WiFi discovery is out of scope for whatever calls this.
   * Defaults to `[]` (every type browsed — today's behavior unchanged
   * for any caller that does not pass this). */
  disabledTypes?: readonly ("mbserial" | "mbrelay" | "mbflash")[];
}

export interface MdnsWatcherHandle {
  /** Stop every browse session and the re-query/aging timer. Idempotent.
   * Leaves no in-memory state behind — everything this watcher tracked
   * lived in local closures over one `startMdnsWatcher` call, not a
   * class field, so a fresh `startMdnsWatcher` call after `stop()` never
   * inherits anything from the stopped run (architecture.md §6.2: "no
   * service-type keeps a private liveness map"). */
  stop(): void;
}

/**
 * Start the mDNS watcher against `store`. See the module doc comment
 * for the per-observation flow. Returns a handle whose `stop()` tears
 * everything down — there is no other way to stop this task
 * (architecture.md §3 rule 5: every long-lived task has
 * `start()`/`stop()`).
 */
export function startMdnsWatcher(
  store: Store,
  deps: MdnsWatcherDeps,
  opts: MdnsWatcherOptions = {},
): MdnsWatcherHandle {
  const backend = deps.backend;
  const now = deps.now ?? (() => Date.now());

  const requeryIntervalMs = opts.requeryIntervalMs ?? DEFAULT_REQUERY_INTERVAL_MS;
  const wifiTtlMs = opts.wifiTtlMs ?? DEFAULT_WIFI_TTL_MS;
  const mbserialTtlMs = opts.mbserialTtlMs ?? DEFAULT_MBSERIAL_TTL_MS;
  const mbrelayTtlMs = opts.mbrelayTtlMs ?? DEFAULT_MBRELAY_TTL_MS;
  const mbflashTtlMs = opts.mbflashTtlMs ?? DEFAULT_MBFLASH_TTL_MS;
  const radioTtlMs = opts.radioTtlMs ?? DEFAULT_RADIO_TTL_MS;
  const wifiFastRequeryIntervalMs = opts.wifiFastRequeryIntervalMs ?? DEFAULT_WIFI_FAST_REQUERY_INTERVAL_MS;
  const wifiFastRequeryMaxAttempts = opts.wifiFastRequeryMaxAttempts ?? DEFAULT_WIFI_FAST_REQUERY_MAX_ATTEMPTS;
  const disabledTypes = new Set(opts.disabledTypes ?? []);
  const wifiDnsDomains = opts.wifiDnsDomains ?? [];
  const wifiDerivedAddress = opts.wifiDerivedAddress ?? false;
  const probeWifi = deps.probeWifi ?? probeWifiOnDemand;

  /** Bench defect 1 (2026-09-12): fqdn -> replay closure that redoes the
   * last-known `services`/`links` touch for that instance. Populated by
   * every `up`/`onServiceChange`; invoked by `backend.onAnnounce` below
   * so a bare PTR answer for an already-known, otherwise-unchanged
   * instance still counts as "seen" and refreshes `last_seen` -- this is
   * what keeps a continuously-advertised, idle link from aging to
   * `stale` (module doc comment's own aging section): `bonjour-service`
   * never fires a fresh `up` for an instance it already knows (same
   * principle the "Address changes without down/up" section already
   * describes, applied here to "no change at all"). Keyed by fqdn,
   * falling back to the service's own name for a backend/service that
   * never sets one -- mirrors `discovery/mdnsDiscovery.ts`'s own
   * `wifiLiveness` key convention exactly. `MdnsBackend.onAnnounce` is
   * not a new seam -- that module already defined and uses it for its
   * own (superseded, per this module's doc comment) WiFi-only aging;
   * this is simply the first time `mdnsWatcher.ts` itself subscribes to
   * it, for every browsed type, not only WiFi. */
  const knownByFqdn = new Map<string, () => void>();

  function upsertServiceRow(find: MdnsFindOptions, service: MdnsService): void {
    store.upsertService({
      instance: service.name,
      type: serviceRowType(find),
      host: service.host,
      port: service.port,
      txt: service.txt,
      at: now(),
    });
  }

  /** Marks `linkId` `unresponsive` iff a `sessions` row is currently
   * open for it -- read via {@link Store.snapshotRows} (no raw SQL
   * outside `store/`, per that module's own rule). */
  function markUnresponsiveIfSessionOpen(linkId: string, reason: string): void {
    const hasOpenSession = store.snapshotRows().sessions.some((row) => row.link_id === linkId);
    if (hasOpenSession) {
      store.setLinkState({ id: linkId, state: "unresponsive", at: now(), reason });
    }
  }

  /** The link row's currently-stored `address`, JSON-parsed, or
   * `undefined` if the link does not exist yet (or its address can't be
   * parsed) -- so a link's *first* observation is never treated as a
   * "change". Read via `snapshotRows()`, not a private cache, so a
   * restart never carries a stale comparison forward. */
  function storedAddress(linkId: string): unknown {
    const row = store.snapshotRows().links.find((link) => link.id === linkId);
    if (row === undefined || typeof row.address !== "string") {
      return undefined;
    }
    try {
      return JSON.parse(row.address) as unknown;
    } catch {
      return undefined;
    }
  }

  /** An announcement that carries no IPv4 address (mDNS sends those
   * routinely) says nothing about where the host is: for the same host
   * and port, the ip already stored stands. */
  function keepKnownIp(previous: unknown, address: unknown): unknown {
    const before = previous as { host?: unknown; port?: unknown; ip?: unknown } | undefined;
    const after = address as { host?: unknown; port?: unknown; ip?: unknown } | undefined;
    if (
      typeof before?.ip === "string" &&
      typeof after?.host === "string" &&
      after.ip === undefined &&
      after.host === before.host &&
      after.port === before.port
    ) {
      return { ...after, ip: before.ip };
    }
    return address;
  }

  /** Upserts `linkId`'s row and, if its address actually changed since
   * the last-stored value, marks any open session on it `unresponsive`
   * (module doc comment, "Address changes without down/up"). */
  function upsertLinkAndDetectChange(
    linkId: string,
    transport: Transport,
    address: unknown,
    deviceId: number | null,
  ): void {
    const previous = storedAddress(linkId);
    const previousState = store.snapshotRows().links.find((link) => link.id === linkId)?.state;
    address = keepKnownIp(previous, address);
    store.upsertLink({ id: linkId, transport, address, deviceId, at: now() });
    // Stakeholder bench (2026-09-13): `torture` was being advertised
    // and seen every tick, yet sat under "Not seen recently" -- its link
    // had aged to `stale` once and `upsertLink` never touches `state`,
    // so nothing ever brought it back. A fresh sighting of a stale link
    // revives it to `discovered`; the owned-link promotion below (and
    // the reconciler) take it from there.
    if (previousState === "stale") {
      store.setLinkState({ id: linkId, state: "discovered", at: now(), reason: "seen again" });
    }
    if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(address)) {
      markUnresponsiveIfSessionOpen(linkId, "address changed");
    }
  }

  /** Exactly one `owned` device named `name`, or `null` — the
   * `wifi`/`mbserial` linking rule (module doc comment; architecture.md
   * §4's collision math is why this is "exactly one", not "any"). */
  function uniqueOwnedDeviceIdByName(name: string): number | null {
    const matches = store.snapshotRows().devices.filter((row) => row.name === name && Number(row.owned) === 1);
    return matches.length === 1 ? Number(matches[0]?.id) : null;
  }

  /** Exactly one `kind='relay'` device named `name`, or `null` — the
   * `mbrelay` linking rule ("a known relay", per the issue). */
  function uniqueRelayDeviceIdByName(name: string): number | null {
    const matches = store.snapshotRows().devices.filter((row) => row.name === name && row.kind === "relay");
    return matches.length === 1 ? Number(matches[0]?.id) : null;
  }

  /** Ticket 016-008's own carried fixup: promotes `linkId` from
   * `discovered` to `connectable` the instant it attaches to an owned
   * device, mirroring `usbWatcher.ts`'s own naming->connectable
   * promotion (`attach()`'s final `setLinkState` call) — without this,
   * a freshly mDNS-discovered `wifi`/`mbserial` link for an owned robot
   * sat in `discovered` forever, since nothing else in this module (or
   * the reconciler, whose auto-connect only ever considers
   * `connectable` links) ever promotes it. Reads the link's *current*
   * stored state — set by {@link upsertLinkAndDetectChange}'s own
   * `upsertLink` call just above, which only ever assigns `discovered`
   * to a brand-new row and never touches `state` on an existing one
   * (`Store.upsertLink`'s own doc comment) — so this only ever promotes
   * a link still sitting at that initial state. A link already further
   * along (`connectable`/`connecting`/`connected`/`closed_by_user`/...,
   * from a prior promotion or a live session) is left exactly as it is;
   * an unassigned link (`deviceId === null` — unowned, or still
   * ambiguous) is never touched either way. */
  function promoteOwnedLinkIfDiscovered(linkId: string, deviceId: number | null): void {
    if (deviceId === null) {
      return;
    }
    const row = store.snapshotRows().links.find((link) => link.id === linkId);
    if (row?.state === "discovered") {
      store.setLinkState({ id: linkId, state: "connectable", at: now(), reason: "mdns-owned-link" });
    }
  }

  // -------------------------------------------------------------------
  // 019-002/020-002: WiFi on-demand link discovery -- see the module doc
  // comment's own "WiFi on-demand fallback" section for why this
  // accelerates the passive browsers' own `update()` rather than running
  // an independent `dns.lookup`.
  // -------------------------------------------------------------------

  /** 020-002: set while {@link fastRequeryTimer} is running -- at most
   * one fast-requery cycle at a time, mirroring `timer`'s own one-timer
   * discipline below. */
  let fastRequeryTimer: ReturnType<typeof setInterval> | undefined;
  let fastRequeryAttempts = 0;

  /** Whether `name` already has a `links(wifi)` row this watcher
   * considers live -- present and not aged to `stale`. A `stale` row is
   * exactly "no current wifi link" for this fallback's own purposes,
   * same as {@link plan}'s (in `connect/reconciler.ts`) own
   * `isAutoConnectEligible` never treating `stale` as connectable. */
  function hasLiveWifiLink(name: string): boolean {
    const row = store.snapshotRows().links.find((link) => link.id === `wifi-${name}`);
    return row !== undefined && row.state !== "stale";
  }

  /** Every owned, non-relay device name with no current `wifi` link --
   * the set {@link triggerWifiOnDemandProbes} and the fast-requery timer
   * both need on every check. */
  function namesNeedingWifiLink(): string[] {
    const devices = store.snapshotRows().devices.filter((device) => Number(device.owned) === 1 && device.kind !== "relay");
    const names: string[] = [];
    for (const device of devices) {
      // `StoreSnapshot.devices` is a low-level `Record<string, unknown>[]`
      // passthrough (store/index.ts's own doc comment) -- narrowed here,
      // never assumed, since this is the first place in this module that
      // hands a device row's own `name` to something outside the store.
      const name = device.name;
      if (typeof name === "string" && !hasLiveWifiLink(name)) {
        names.push(name);
      }
    }
    return names;
  }

  /** Re-issues the mDNS query for both WiFi robotlink protocols right
   * now, rather than waiting for the next {@link DEFAULT_REQUERY_INTERVAL_MS}
   * tick. Purely a re-send of the same query the passive path already
   * relies on -- no failure/timeout semantics of its own; any response
   * arrives through the already-wired `up`/`onServiceChange` handlers
   * below (`handleWifi`). Safe to call as often as this module likes. */
  function requeryWifiBrowsersNow(): void {
    robotlinkTcpBrowser.update?.();
    robotlinkUdpBrowser.update?.();
  }

  /**
   * For every owned, non-relay device with no current `wifi` link,
   * accelerates discovery by re-querying the WiFi robotlink browsers
   * immediately and arming {@link fastRequeryTimer} to keep repeating
   * that at {@link DEFAULT_WIFI_FAST_REQUERY_INTERVAL_MS} until either a
   * link appears (via the ordinary `handleWifi` path) or
   * {@link DEFAULT_WIFI_FAST_REQUERY_MAX_ATTEMPTS} is reached, at which
   * point the fast timer clears itself and the device rides the normal
   * {@link DEFAULT_REQUERY_INTERVAL_MS} cadence forever after -- see the
   * module doc comment's "WiFi on-demand fallback" section. Never
   * throws, never blocks, safe to call from both the immediate at-start
   * kick and every `browseCycle` tick.
   */
  const dnsProbesInFlight = new Set<string>();

  /** Looks `name` up under each configured DNS domain in turn and, on
   * the first one that answers `HELLO` as `name`, records its `wifi`
   * link exactly as {@link handleWifi} would. */
  async function probeWifiByDns(name: string): Promise<void> {
    if (dnsProbesInFlight.has(name)) {
      return;
    }
    dnsProbesInFlight.add(name);
    try {
      const attempts: { domain?: string; address?: string }[] = wifiDnsDomains.map((domain) => ({ domain }));
      if (wifiDerivedAddress && FRIENDLY_NAME_PATTERN.test(name)) {
        attempts.unshift({ address: nameToWifiAddress(name) });
      }
      for (const attempt of attempts) {
        const result = await probeWifi(name, attempt);
        if (stopped || hasLiveWifiLink(name)) {
          return;
        }
        if (result.status === "found") {
          const linkId = `wifi-${name}`;
          const deviceId = uniqueOwnedDeviceIdByName(name);
          upsertLinkAndDetectChange(linkId, "wifi", { host: result.host, port: result.port, ip: result.ip }, deviceId);
          promoteOwnedLinkIfDiscovered(linkId, deviceId);
          return;
        }
      }
    } finally {
      dnsProbesInFlight.delete(name);
    }
  }

  function triggerWifiOnDemandProbes(): void {
    if (stopped) {
      return;
    }
    const pending = namesNeedingWifiLink();
    if (pending.length === 0) {
      return;
    }
    if (wifiDnsDomains.length > 0 || wifiDerivedAddress) {
      for (const name of pending) {
        void probeWifiByDns(name);
      }
    }
    requeryWifiBrowsersNow();
    if (fastRequeryTimer !== undefined) {
      return;
    }
    fastRequeryAttempts = 0;
    fastRequeryTimer = setInterval(() => {
      fastRequeryAttempts++;
      if (stopped || namesNeedingWifiLink().length === 0 || fastRequeryAttempts >= wifiFastRequeryMaxAttempts) {
        clearInterval(fastRequeryTimer);
        fastRequeryTimer = undefined;
        return;
      }
      requeryWifiBrowsersNow();
    }, wifiFastRequeryIntervalMs);
    fastRequeryTimer.unref?.();
  }

  /** 018-007: `{host, port}` plus the resolved IPv4 address (`ip`), when
   * this observation's own `addresses` carried one — additive, never
   * replacing `host`/`port` (`tcpStream.ts` still needs `host` for its
   * own bounded fallback lookup when no `ip` is stored yet). Shared by
   * `handleWifi`/`handleMbserial`/`handleMbrelay`, the three transports
   * this ticket's own address-shape change applies to. */
  function tcpAddress(service: MdnsService): { host: string; port: number; ip?: string } {
    const ip = firstIpv4(service.addresses);
    return { host: service.host, port: service.port, ...(ip !== undefined ? { ip } : {}) };
  }

  /** A link first found by DNS keeps its stored address when an mDNS
   * announcement names the same ip and port, so the differing hostname
   * alone never reads as an address change on an open session. */
  function wifiAddress(linkId: string, service: MdnsService): { host: string; port: number; ip?: string } {
    const observed = tcpAddress(service);
    const previous = storedAddress(linkId) as { host?: unknown; port?: unknown; ip?: unknown } | undefined;
    if (
      observed.ip !== undefined &&
      typeof previous?.host === "string" &&
      previous.ip === observed.ip &&
      previous.port === observed.port
    ) {
      return { host: previous.host, port: observed.port, ip: observed.ip };
    }
    return observed;
  }

  function handleWifi(service: MdnsService): void {
    const name = service.txt?.name ?? service.name;
    const linkId = `wifi-${name}`;
    const deviceId = uniqueOwnedDeviceIdByName(name);
    upsertLinkAndDetectChange(linkId, "wifi", wifiAddress(linkId, service), deviceId);
    promoteOwnedLinkIfDiscovered(linkId, deviceId);
  }

  function handleMbserial(service: MdnsService): void {
    // 018-010: never observe a service that resolves back to this very
    // machine (own hostname/loopback/own interface address) — see
    // `localHost.ts`'s own doc comment. Mirrors `handleMbrelay`'s
    // identical guard below.
    if (isLocalMdnsService(service)) {
      return;
    }
    const name = service.name;
    const linkId = `mbserial-${name}`;
    const deviceId = uniqueOwnedDeviceIdByName(name);
    upsertLinkAndDetectChange(linkId, "mbserial", tcpAddress(service), deviceId);
    promoteOwnedLinkIfDiscovered(linkId, deviceId);
  }

  /** `^[zvgpt][uoiea][zvgpt][uoiea][zvgpt]$` -- mirrors
   * `@robot-console/protocol`'s own (private) `NAME_PATTERN` in
   * `naming.ts` exactly, duplicated here rather than imported for the
   * same reason `parseRegistryPort` above duplicates
   * `mdnsDiscovery.ts`'s parser: a small, self-contained shape check
   * rather than a shared dependency. Used to pre-validate a name's shape
   * *before* calling `nameToValue` (never as try/catch control flow --
   * ticket 016-008's bench finding, below). */
  const FRIENDLY_NAME_PATTERN = /^[zvgpt][uoiea][zvgpt][uoiea][zvgpt]$/;

  /** FNV-1a (32-bit) hash of `mbrelay:<instance>`, mapped into the
   * negative id range. `devices.id` stays the same `INTEGER PRIMARY KEY`
   * shape (no schema change; SQLite integers are 64-bit, so no overflow
   * risk) -- only the id-generation formula differs from the fast path's
   * `nameToValue`. Negative ids are never real chip ids
   * (`FICR.DEVICEID[1]` is unsigned 32-bit) and never collide with the
   * `nameToValue` fast path's `[0, 3124]` range either, so this is a
   * disjoint, stable, per-name id: the same `name` always hashes to the
   * same negative id, and `Store.upsertDevice` is idempotent for repeat
   * observations. See `store/index.ts`'s narrowed
   * `deviceIdToName(id) === name` check (ticket 017-005) for the other
   * half of why this only works for `kind: 'relay'` rows. */
  function hashRelayNameToNegativeId(name: string): number {
    const key = `mbrelay:${name}`;
    let hash = 0x811c9dc5; // FNV-1a 32-bit offset basis
    for (let i = 0; i < key.length; i++) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193); // FNV-1a 32-bit prime
    }
    const unsigned = hash >>> 0; // [0, 2^32 - 1]
    return -unsigned - 1; // [-2^32, -1] -- always negative, never zero
  }

  /** Ticket 016-005's device-creation fallback: when **zero** existing
   * `kind='relay'` devices share `name` (never the ambiguous
   * multiple-match case, which is `uniqueRelayDeviceIdByName`'s own
   * `null` too and stays unassigned exactly as before — module doc
   * comment), mint one. Two id schemes, chosen by the name's own shape:
   *
   * - A well-formed five-letter micro:bit name (`FRIENDLY_NAME_PATTERN`)
   *   gets `nameToValue(name)`, the unique value in `[0, 3124]` whose
   *   `deviceIdToName` is exactly `name`
   *   (`store/importers/knownRobots.ts`'s own convention for a
   *   chip-id-less device, reused rather than duplicated).
   * - Any other shape (ticket 016-008's bench finding: a real bench
   *   relay was observed advertising as `torture`, seven letters, not
   *   that shape at all) gets {@link hashRelayNameToNegativeId}'s stable
   *   hash instead (ticket 017-005; sprint.md's 2026-09-12 Revision and
   *   Design Rationale) -- `nameToValue` cannot accept it (no id choice
   *   can ever make `deviceIdToName(id) === name` true for a non-grammar
   *   name), so the shape is checked *before* calling it, never via
   *   try/catch as control flow.
   *
   * Per sprint.md's own Design Rationale ("an mbrelay pool's device row
   * uses a synthetic id, not a chip-id placeholder that never gets
   * 'merged' later"), this device has no future merge path — there is no
   * physical chip that could later plug into this host over USB and
   * reconcile against it, unlike a USB placeholder. `upsertDevice` is
   * itself idempotent, so a repeat observation of an already-created
   * pool is a no-op past its first. */
  function createRelayDeviceIfAbsent(name: string): number | null {
    const matches = store.snapshotRows().devices.filter((row) => row.name === name && row.kind === "relay");
    if (matches.length > 0) {
      // Either already handled by the fast-path match above (never
      // reaches here) or ambiguous (>1) -- leave unassigned rather than
      // minting a third row that would not resolve the ambiguity.
      return null;
    }
    const id = FRIENDLY_NAME_PATTERN.test(name) ? nameToValue(name) : hashRelayNameToNegativeId(name);
    store.upsertDevice({ id, name, kind: "relay", at: now() });
    return id;
  }

  function handleMbrelay(service: MdnsService): void {
    // 018-010: never mint (or even observe) a relay device for a
    // service that resolves back to this very machine -- "you're going
    // to plug something in, and it's going to show up in the list; you
    // don't need to identify the host" (the stakeholder's own framing).
    // See `localHost.ts`'s own doc comment for the two signals checked.
    if (isLocalMdnsService(service)) {
      return;
    }
    const name = service.name;
    // The existing name-match fast path stays first, unchanged
    // (regression guard); the fallback below is additive, not a
    // replacement -- see the module doc comment.
    const deviceId = uniqueRelayDeviceIdByName(name) ?? createRelayDeviceIfAbsent(name);
    upsertLinkAndDetectChange(
      `mbrelay-${name}`,
      "mbrelay",
      { ...tcpAddress(service), registryPort: parseRegistryPort(service.txt?.registry) },
      deviceId,
    );
  }

  /** Wires one browsed type's `up`/`down`/`onServiceChange` into
   * `services` upserts plus `onObservation`'s `links` glue. `down` is
   * deliberately a no-op -- see the module doc comment. Returns the
   * browser so the caller can `update()`/`stop()` it later. */
  function subscribe(find: MdnsFindOptions, onObservation: (service: MdnsService) => void): MdnsBrowser {
    const browser = backend.find(find);
    /** Remembers `service` under its own fqdn (module doc comment,
     * `knownByFqdn`) so a later bare announce can replay the same touch
     * without waiting for a fresh `up`/`onServiceChange`. */
    function remember(service: MdnsService): void {
      const key = service.fqdn ?? service.name;
      knownByFqdn.set(key, () => {
        upsertServiceRow(find, service);
        onObservation(service);
      });
    }
    browser.on("up", (service) => {
      upsertServiceRow(find, service);
      onObservation(service);
      remember(service);
    });
    browser.on("down", () => {
      // Intentionally not authoritative -- architecture.md §6.2: aging
      // is `last_seen`/TTL-driven for every type, not event-driven, and
      // the issue's own complaint is that a re-announce with a new IP
      // fires neither `down` nor `up` anyway, so this watcher cannot
      // treat `down`'s mere presence as a reliable signal either.
    });
    browser.onServiceChange?.((service) => {
      upsertServiceRow(find, service);
      onObservation(service);
      remember(service);
    });
    return browser;
  }

  // Sprint 018 ticket 006: a disabled type's `subscribe()` is never
  // called at all -- no `backend.find()`, no PTR query, no `services`/
  // `links` row for it ever written. `_robotlink.*` (WiFi) is not a
  // value `disabledTypes` accepts, so it is always subscribed.
  const relayBrowser = disabledTypes.has("mbrelay") ? undefined : subscribe(RELAY_FIND, handleMbrelay);
  const serialBrowser = disabledTypes.has("mbserial") ? undefined : subscribe(SERIAL_FIND, handleMbserial);
  const flashBrowser = disabledTypes.has("mbflash")
    ? undefined
    : subscribe(FLASH_FIND, () => {
        // `_mbflash._tcp` writes `services` only -- `subscribe` already
        // upserted that row above; no `links` row for this type this
        // sprint (module doc comment).
      });
  const robotlinkTcpBrowser = subscribe(ROBOTLINK_TCP_FIND, handleWifi);
  const robotlinkUdpBrowser = subscribe(ROBOTLINK_UDP_FIND, handleWifi);

  const browsers: readonly MdnsBrowser[] = [
    relayBrowser,
    serialBrowser,
    flashBrowser,
    robotlinkTcpBrowser,
    robotlinkUdpBrowser,
  ].filter((browser): browser is MdnsBrowser => browser !== undefined);

  /** Bench defect 1: replay the remembered touch for whatever fqdn this
   * PTR answer named, refreshing `last_seen` without treating it as a
   * fresh `up` (module doc comment). A fqdn this watcher never
   * remembered (not one of the five browsed types, or announced before
   * this watcher's first `up` for it) is simply not in the map --
   * `Map.get` returns `undefined`, nothing happens, same as `onAnnounce`
   * being entirely absent. Optional on {@link MdnsBackend} (same
   * convention as `forget`/`update`/`onServiceChange`): a backend
   * without it just never calls this, and every browsed link ages off
   * `up`/`onServiceChange` alone, exactly as before this bench fix. */
  const unsubscribeAnnounce = backend.onAnnounce?.((fqdn) => {
    knownByFqdn.get(fqdn)?.();
  });

  function ageAndPruneOnce(): void {
    const at = now();
    store.ageLinks("wifi", wifiTtlMs, at);
    store.ageLinks("mbserial", mbserialTtlMs, at);
    store.ageLinks("mbrelay", mbrelayTtlMs, at);
    // 018-005: radio-link aging runs from this tick (not
    // `relaySweeper.ts`'s own scan tick) so it keeps running even with
    // the sweeper disabled -- see `DEFAULT_RADIO_TTL_MS`'s own doc
    // comment above for why.
    store.ageRadioLinks(radioTtlMs, at);
    store.pruneServices(serviceRowType(RELAY_FIND), mbrelayTtlMs, at);
    store.pruneServices(serviceRowType(SERIAL_FIND), mbserialTtlMs, at);
    store.pruneServices(serviceRowType(FLASH_FIND), mbflashTtlMs, at);
    store.pruneServices(serviceRowType(ROBOTLINK_TCP_FIND), wifiTtlMs, at);
    store.pruneServices(serviceRowType(ROBOTLINK_UDP_FIND), wifiTtlMs, at);
  }

  function browseCycle(): void {
    for (const browser of browsers) {
      browser.update?.();
    }
    ageAndPruneOnce();
    // 019-002: unawaited, on purpose -- see triggerWifiOnDemandProbes's
    // own doc comment and the module doc comment's "WiFi on-demand
    // fallback" section for why this must never block the synchronous
    // work above or below it.
    triggerWifiOnDemandProbes();
    store.heartbeat(TASK_NAME, now());
  }

  const timer: ReturnType<typeof setInterval> = setInterval(() => browseCycle(), requeryIntervalMs);
  timer.unref?.();

  let stopped = false;
  // 019-002: also kick off once immediately at start, rather than
  // waiting for the first requery-interval tick -- otherwise this
  // fallback would reintroduce a smaller version of the exact gap it
  // exists to close (an owned WiFi robot with no link for up to one
  // `requeryIntervalMs` after host start, every single start).
  triggerWifiOnDemandProbes();

  return {
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      clearInterval(timer);
      for (const browser of browsers) {
        browser.stop();
      }
      unsubscribeAnnounce?.();
      knownByFqdn.clear();
      if (fastRequeryTimer !== undefined) {
        clearInterval(fastRequeryTimer);
        fastRequeryTimer = undefined;
      }
    },
  };
}
