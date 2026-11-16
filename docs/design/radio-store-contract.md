# Robot radio-store contract

What a robot's firmware must answer so the robot-console can read, set and
clear the robot's stored radio address. The console side is
`packages/host/src/radio/robotRadioStore.ts`; `radio/testing/fakeRobotRadio.ts`
is a test double that speaks exactly this contract.

## Transport

Commands are `RUN` commands with an underscore-prefixed name, registered with
`onRun` and `runSignature` in `setupRobot()` beside `_netshow`, `_netset`,
`_netclear` and `_reboot`. The console sends each as a normal sequenced wire
line, for example `RUN _radioset 63 30 #7`, and waits for a `radiostore.*`
line, a `nack`, or 1500 ms.

Arguments reach the handler as space-separated text (`runArgText`,
`runArgCount`). A reply is one JSON object per line built with
`report("radiostore.values")...send()` followed by `flushReports()`, exactly as
`reportWifiAddress()` does. Several reports may be packed into one frame
separated by `\n`; the console splits them. The firmware acks a `RUN` when it
accepts it and runs the handler afterwards, so the `ack` comes first and the
reply follows it (measured on tigez, pxt-nezha-diffdrive v1.20261115.2).

Reply lines other than `radiostore.*` (`DBG:`, status, other events) may appear
in the same window and are ignored.

## Stored settings

The stored address lives under `#`-prefixed settings keys, so it survives
flashing a different program. Channel is an integer 0-83, group an integer
0-255. Both are stored together or not at all.

## Boot order

The address the radio runs at boot is chosen in this order:

1. The compiled program called `setupRadio(ch, grp)` itself: `src` is `"program"`.
2. Otherwise the stored address, if there is one: `src` is `"stored"`.
3. Otherwise the address derived from the micro:bit name: `src` is `"name"`.

## Commands

### `RUN _radioshow`

Reports the stored and in-use values. No arguments. Changes nothing.

### `RUN _radioset <channel> <group>`

Writes the stored address, then replies with the same `radiostore.values` line
`_radioshow` would send, read back from storage. It does not change the radio
in use; the new address applies at the next boot.

Errors, answered with `radiostore.fail` and nothing written:

| `why` | When |
|---|---|
| `"args"` | not exactly two arguments, or an argument is not a whole decimal integer (`1.5`, `abc`, empty) |
| `"range"` | channel outside 0-83, or group outside 0-255 |

### `RUN _radioclear`

Removes the stored address and replies with `radiostore.values` where `stored`
is 0 and `ch`/`grp` are absent. The radio in use does not change until the
next boot, when the order above falls through to the name-derived address.

### `RUN _reboot`

Already exists. The console sends it after `_radioset`/`_radioclear` so the new
address takes effect. No `radiostore` reply.

## Replies

### `radiostore.values`

| Field | Type | Meaning |
|---|---|---|
| `ev` | string | `"radiostore.values"` |
| `ch` | integer | stored channel; absent when nothing is stored |
| `grp` | integer | stored group; absent when nothing is stored |
| `stored` | integer | 1 when an address is stored, otherwise 0 |
| `use_ch` | integer | channel the radio is running this boot |
| `use_grp` | integer | group the radio is running this boot |
| `src` | string | `"program"`, `"stored"` or `"name"`: how the in-use address was chosen |

`ch` and `grp` are present together or absent together, and `stored` is 1
exactly when they are present. The console also accepts JSON `null` for absent.
A `values` line missing `stored`, `use_ch`, `use_grp` or a valid `src` is
treated as not a radio-store reply.

### `radiostore.fail`

| Field | Type | Meaning |
|---|---|---|
| `ev` | string | `"radiostore.fail"` |
| `why` | string | `"args"` or `"range"` |

## Detection of firmware without the feature

A robot whose firmware lacks these commands answers `_radioshow` with a `nack`
(unknown run name) or with nothing. The console treats a nack, or no
`radiostore.*` line within 1500 ms of sending, as
"this robot has no stored radio setting" and offers nothing that depends on it.
A firmware that implements the feature must therefore always answer all three
commands with a `radiostore.*` line, even when the stored state is empty.

## Example exchanges

Nothing stored, running the name-derived address:

```
-> RUN _radioshow #3
<- ack 3
<- {"ev":"radiostore.values","stored":0,"use_ch":12,"use_grp":30,"src":"name"}
```

Store channel 63, group 30 (the radio in use is unchanged until reboot):

```
-> RUN _radioset 63 30 #4
<- ack 4
<- {"ev":"radiostore.values","ch":63,"grp":30,"stored":1,"use_ch":12,"use_grp":30,"src":"name"}
```

After `RUN _reboot`, the same query reports the stored address in use:

```
-> RUN _radioshow #1
<- ack 1
<- {"ev":"radiostore.values","ch":63,"grp":30,"stored":1,"use_ch":63,"use_grp":30,"src":"stored"}
```

Program sets its own address, which wins over a stored one:

```
-> RUN _radioshow #1
<- ack 1
<- {"ev":"radiostore.values","ch":63,"grp":30,"stored":1,"use_ch":5,"use_grp":9,"src":"program"}
```

Rejected values:

```
-> RUN _radioset 90 30 #5
<- ack 5
<- {"ev":"radiostore.fail","why":"range"}
-> RUN _radioset 12 #6
<- ack 6
<- {"ev":"radiostore.fail","why":"args"}
```

Clear:

```
-> RUN _radioclear #7
<- ack 7
<- {"ev":"radiostore.values","stored":0,"use_ch":63,"use_grp":30,"src":"stored"}
```

Firmware without the feature:

```
-> RUN _radioshow #1
<- nack 1 0 none
```
