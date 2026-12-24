# Bed Bluetooth protocol

Two kinds of fact here: **observed** on this bed (2026-12-23), and **from source**, meaning read in
[ha_smartbed](https://github.com/kristofferR/ha_smartbed) (MIT, commit 251ac6c) and not yet tried here.

## This bed (observed)

| | |
|---|---|
| Bluetooth name | The bed's own Bluetooth address, as text (left out here) |
| Maker / model strings | `Select Comfort/BAM` / `SMART Sleep Smart Pump` |
| Hardware / firmware | `EVT3` / `0.4.1d9` |
| Protocol family | MCR (the older one; not Fuzion / Climate 360) |
| Air chambers | Two, left and right |
| Base | "360 FF2" by the project's rules: head and foot motors per side, under-bed light, no massage, no foot warming |
| Presets, by the project's rules | Favorite, Flat, Zero G, Snore |
| Pairing | Not needed for status reads or the light |

Nothing in Bluetooth names the retail model, so "i10" is neither confirmed nor ruled out.

## Services (observed)

| UUID | Use |
|---|---|
| `ffffd1fd-388d-938b-344a-939d1f6efee0` | Service, advertised, so an app can scan for it |
| `ffffd1fd-388d-938b-344a-939d1f6efee1` | Bed to app: notify |
| `ffffd1fd-388d-938b-344a-939d1f6efee2` | App to bed: write without response |

Writes and notifications arrive in pieces of up to 20 bytes at the default MTU. iOS hides Bluetooth
addresses, so an iPhone app must find the bed by service UUID and name.

## Frame (observed)

    16 16 | node | client(2) | bed(2) | node | client(2) | function | sub<<4 + length | payload(0-15) | checksum(2)

- Numbers in the header are big-endian. Replies have the function's top bit set and node minus 1.
- Checksum: over everything after `16 16`, keep a running sum of bytes and add up the running sums; low 16 bits.
- Bind first: node `02`, function `00`, both addresses 0, payload = 8 random bytes that the app keeps.
  The reply gives the client address (payload bytes 8-9) and the bed address (the reply's first address field).
- Side: right = 0, left = 1. Replies list right first.

## Status reads (observed)

| Read | Node, function, sub | Reply payload | Meaning |
|---|---|---|---|
| Parts present | `72 12 0` | `71 01 51 41` | `41` is the base |
| Chambers | `02 61 2` + `00 00` | `01 00 01 00` | Both present, standard type |
| Firmness | `02 12 0` | `00 64 64 00 00` | Not adjusting, right 100, left 100 |
| Favorite firmness | `02 14 0` | `64 64` | Right 100, left 100 |
| Base features | `42 25 0` | `01 64 64 15 15 00 00` | Flags `15`: dual board, foot, light |
| Base position | `42 12 0` | `42 03 02 00 00 ...` | Still, configured, no homing needed; heads 3 and 2, feet 0 |
| Under-bed light | `42 14 3` | `00 00 00` | Off |
| Auto-adjust (Responsive Air) | `52 1C 0` + text `LRSG` | first byte `03` | Bit 0 right, bit 1 left: on for both |

Base position with sub 2 or 3 is not a plain read: it means "keep moving".

## Control commands (from source; rows marked Observed have been tried on this bed)

| Action | Node, function, sub | Payload |
|---|---|---|
| Under-bed light | `42 13 3` | `01 00 00` on, `00 00 00` off. **Observed:** bed acknowledged both and read back on, then off; the owner saw it light up |
| Stop the pump | `02 02 0` | none |
| Set firmness | `02 11 side` | `00`, value 5-100 in steps of 5. Stop the pump first. **Observed:** left 100 to 95 took about 10 s, back to 100 about 6 s, right side stayed at 100 |
| Save Favorite firmness | `02 13 side` | value |
| Preset | `42 15 side` | preset, `00`. Favorite 1, Flat 4, Zero G 5, Snore 6 |
| Head / foot position | `42 11 side` | 12 bytes of `FF`; head: bytes 0-1 = target, `00`; foot: bytes 2-3. **Observed:** left head 2 to 10 in under 4 s and back to 1; no other section moved |
| Auto-adjust on/off | `52 1B 0` | text `LRRE` (right) or `LRLE` (left), then `00 00 00 01` on or `00 00 00 00` off. **Observed:** off worked for the left side; on was acknowledged every time but stayed off, also with the number as `01 00 00 00`. Sleep Number says the bed must be online for this feature. **Do not send off: there is no known way back over Bluetooth** |
| Stop the base | `52 1B 0` | text `MFHR110` (right) or `MFHL110` (left). **Observed:** left accepted while still; not yet tried mid-movement |

- A position move needs repeated position reads with sub 2 (right) or 3 (left), about 3 per second, until it
  stops; then send the stop.
- Do not send the stop after a preset finishes: it clears the active preset.
- Before moving, read the position and refuse if a fault or "needs homing" is reported. The project also
  checks the pinch sensors (`42 28 0`) before and after.

- Firmness reads show the new number within about 2 s, while the pump is still running. Use the `adjusting` byte,
  not the number, to tell when it has finished (observed).
- Asked for 105, the bed acknowledged, ran the pump about 8 s and still reported 100 (observed). Whether it added
  pressure is unknown. Set back to 100, it briefly read 95, so the number seems to be measured.
- Stopping an idle pump gets a reply with sub 15 (observed; meaning unknown). The set that follows still works.

- Observed: moves finished normally with position reads about once per second. Final positions can be off by 1.

## Automatic pressure checks

**Observed** (2026-12-23, read only). A subsequent LRSG reply was
`01 00 00 0e 10 00 14 00 00 07 08 00 00 78 01`. Only the right flag was set.
The four bytes after the flags equal 3600 as a big-endian integer. This is consistent with
an hourly interval in seconds, but its meaning and writability are unconfirmed. Only decode
the flags. They do not establish connectivity or prove the pump ran.

**From source.** The [MCR command list](https://github.com/kristofferR/ha_smartbed/blob/a7b2f5c/docs/beds/sleep-number-services.md#older-mcr-commands)
has per-side Responsive Air enable and status. Its preset timer concerns base positions.
There is no documented timed firmness write in that list.

[Sleep Number](https://support.sleepnumber.com/hc/en-us/articles/115000111913-What-Is-Responsive-Air-Technology-and-How-Does-It-Work)
describes approximate hourly checks while sleeping, four-hour daytime checks and possible
reinflation 30 minutes after everyone leaves. Above Snore, a smart adjustable base can
prevent adjustments. [360 beds require an online connection](https://support.sleepnumber.com/hc/en-us/articles/115000114274-Troubleshooting-Responsive-Air).
These are manufacturer descriptions, unverified on this pump.

### Connectivity and setup

**From source** (Sleep Number Android 5.4.11, base APK SHA-256
`8b0ab92839ddf064caea701b571282efc3f4b5bbd3d25f6a2582a68da7ae6474`,
matching [SleepNumberApp's analysis](https://github.com/newtro/SleepNumberApp/blob/f06dace/docs/PROTOCOL-FROM-APK.md)).
The MCR GetResponsiveAirCall decodes only the two flags. SetResponsiveAirCall writes
one per-side boolean as a big-endian 32-bit integer. No interval setter was found.

- Read keys via `52 1C 0`. For long values the [MCR implementation](https://github.com/kristofferR/ha_smartbed/blob/a7b2f5c/custom_components/adjustable_bed/beds/sleep_number/mcr.py)
  uses `52 1D 2` with the same key, then empty requests cycling subs 12 through 14.
  The header contains big-endian CRC32 and byte length. Sub 15 rejects the request.
- `SYST` bytes 0–2 are Wi-Fi, internet and server status. The app's WifiStatus,
  InternetStatus and ServerStatus enums give the mappings in `tools/native_status.py`.
  Wi-Fi 1 or 2 means associated, 6 means Ethernet. Internet and server each use 1
  for connected. This is a readiness check only.
- `SWSI` returns JSON on supported firmware. WifiSetupInformation version 1 selects
  single-network support. UniversalWifiConfigurator can then use `SWSS` for credentials.
  On failure the app falls back to an account API for adding Wi-Fi. LegacyBedConfigurator
  also uses server-provided configuration. SleepApp only offers direct setup after
  a positive version 1 response, and checks again before sending.
- From source (GetSleepExpertWifiListCall, SetWifiCredentialsCall and SeDataManager).
  Read `SWSC` as a JSON array. Sort by signal, keep one row per SSID. For version 1,
  send `SWSS` with JSON fields `ssid`, `password` and `security`. The long write header
  is `52 1D 1`, key, CRC32 and length (both big-endian 32-bit). Cycle subs 9–11 in
  15-byte chunks, ending with a short chunk. No direct write has been verified on hardware.

**Observed** (2026-12-23). `SYST` returned four bytes, starting `03 02 04`
(searching, connecting, server disconnected). The long read header also reported four
bytes. `SWSI` was rejected on the short path and returned sub 15 on the long path.
This does not establish support for sending network credentials directly.
A long `SWSC` read returned an empty array initially. A later read returned a
checksum-valid list that the SleepApp decoder parsed successfully. No credentials were sent.

## Practical notes

- The project says the bed accepts one Bluetooth client at a time, so close the SleepIQ app first.
- From this computer the signal was weak (about -70 to -83 dBm) and one connection attempt dropped.
  Expect to retry.

## Tools

    uv run tools/gatt_dump.py <address>      # services only, sends no commands
    uv run tools/bed_status.py <address>     # status reads; refuses any other command
    uv run tools/light_test.py <address>     # light on for 10 s, then off
    uv run tools/firmness_test.py <address> left  # down 5, then restore
    uv run tools/head_test.py <address>      # MOVES THE BED: left head to 10 and back
    python3 tools/bed_status.py --self-test  # encoder check, no bed needed
