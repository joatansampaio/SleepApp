# SleepApp

A web app that controls a Sleep Number bed directly over Bluetooth: head and foot position, presets,
firmness and the under-bed light. No account, no server and no tracking. Everything happens between
the phone and the bed.

It works with the older Sleep Number protocol ("MCR"), for beds that advertise the Bluetooth service
`ffffd1fd-388d-938b-344a-939d1f6efee0`. Newer Climate 360 style beds use a different one.

**Use at your own risk.** This is a personal project, not made or approved by Sleep Number. It moves
furniture: look around the bed first, and keep its own remote nearby.

## Use it on an iPhone

Safari cannot use Bluetooth by itself. Install the free
[Bluefy](https://apps.apple.com/app/id1492822055) browser, open the page there, close the SleepIQ app
and tap Connect. "Try the demo bed" works in any browser and needs no bed.

## Develop

    python3 -m http.server 8137 -d web    # then open http://localhost:8137
    npm test                              # Node 22 or later, no packages needed

Pushing to `main` runs the tests and publishes `web/`.

| Path | What it is |
|---|---|
| `web/js/protocol.js` | Message format |
| `web/js/bed.js` | Bed control and safety checks |
| `web/js/sim.js` | The pretend bed used by the demo and tests |
| `docs/PROTOCOL.md` | What is known about the protocol, and what was tried |
| `tools/` | Python scripts for exploring a bed from a computer |

## Bed Wi-Fi

Connect over Bluetooth and open **Bed Wi-Fi → Set up Wi-Fi → Scan from bed**.
The list comes from the pump. A first scan may be empty while the pump searches.

- On the tested 360 pump, choose **Disconnect for setup** and follow the
  [Sleep Number Wi-Fi instructions](https://support.sleepnumber.com/hc/en-us/articles/360000163334-Connect-Your-Sleep-Number-Smart-Bed-to-Wi-Fi).
  Close Sleep Number and reconnect here to check connectivity.
- Pumps reporting setup version 1 offer experimental direct setup. Choose a network or enter
  its name, select WPA2 or WPA3, and confirm the transfer. Use a guest network you control.
  SleepApp cannot verify Bluetooth encryption. It does not persist passwords or send them
  to a web service. The bed may contact Sleep Number once connected.
- **Try the demo bed** uses simulated networks and a sample password. Direct setup has only
  been tested in this simulation. A transfer acknowledgement does not confirm a connection.

## Built-in pressure checks

Responsive Air lets the bed maintain each side's selected firmness with SleepApp closed.
The bed chooses when to add or release air. It checks roughly hourly during sleep and
every four hours by day. A custom time or an inflate-only cycle is unavailable in SleepApp.

360 beds must stay online. SleepApp displays the saved settings and connection status.
With the Python dependencies below installed, run `.venv/bin/python tools/native_status.py`
for a read-only setup check. It reads the address from `.bed-address` and prints no network names.

For [official setup](https://support.sleepnumber.com/hc/en-us/articles/115003248614-How-to-turn-on-Responsive-Air-technology),
disconnect SleepApp, confirm the bed is online in the Sleep Number app, open **Smart Bed**,
select the side and turn on **Responsive Air**. Close that app and reconnect to check the flags.
See [protocol observations](docs/PROTOCOL.md#automatic-pressure-checks) for limitations.

## Scheduled firmness check (Linux, optional)

`tools/restore_firmness.py` compares each side with the Favorite firmness saved in the bed and puts it
back if it differs. SleepApp saves every firmness change as the Favorite. Write the bed's address to
`.bed-address`, run `uv venv .venv && uv pip install --python .venv/bin/python bleak` once, then schedule it for every 3 hours, day and night:

    systemctl --user link "$PWD"/schedule/sleepapp-firmness.service
    systemctl --user enable --now "$PWD"/schedule/sleepapp-firmness.timer

The scheduled job uses only Bluetooth and is blocked from the internet. The unit expects the project in `~/Projects/SleepApp`.

## Credit

The protocol knowledge comes from [ha_smartbed](https://github.com/kristofferR/ha_smartbed) by
kristofferR and its contributors (MIT license).
