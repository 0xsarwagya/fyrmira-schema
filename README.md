# Fyrmira schema compiler

Describe your Bluetooth device once, in one schema file. The compiler turns it into:

- a **firmware C header**, with the wire codec for each value, its limits and its GATT flags;
- the **GATT tables** for **Zephyr** and for **NimBLE on ESP-IDF**, which serve reads, check writes and push notifications;
- a **typed TypeScript client** for your app or dashboard;
- the **docs** for the device's Bluetooth interface.

Change the schema and regenerate, and the firmware, the app and the docs stay in step. Before a release, `check` tells you whether the change breaks apps and firmware already in the field.

Try it in your browser, with nothing to install: [fyrmira.dev/playground](https://www.fyrmira.dev/playground/).

## The schema

```yaml
# schema/station.yaml
battery: { standard: battery_level, access: [read, notify] }
temperature: { standard: temperature, access: [read, notify], measurement: { application: outdoor, sampling: instantaneous } }
indoor_temperature: { standard: temperature, access: [read], measurement: { application: indoor, sampling: arithmetic_mean, period: 60 } }
humidity: { standard: humidity, access: [read, notify] }
wind_speed: { standard: true_wind_speed, access: [read, notify] }
pressure_trend: { standard: barometric_pressure_trend, access: [read] }
firmware_revision: { standard: firmware_revision, max: 16, access: [read] }
tx_power: { standard: tx_power_level, access: [read] }
find_me: { standard: immediate_alert_level, access: [write_without_response] }
status: { type: flags, bits: [charging, low_battery, sensor_fault, alerting], access: [read, notify], description: "Station status" }
samples: { type: series, items: i16, max_length: 8, interval: 100, scale: 0.01, unit: "°C", access: [notify], description: "Temperature samples" }
tilt: { type: struct, fields: { x: i16, y: i16, z: i16, moving: bool }, scale: 0.001, unit: "g", access: [notify] }
mode: { type: enum, values: [off, eco, boost], access: [read, write], description: "Power mode" }
alarm: { type: bool, access: [read, indicate], security: authenticated }
led: { type: bool, access: [write_without_response] }
factory_reset: { type: command, access: [write], security: encrypted, confirm: true }
interval: { type: u16, unit: "ms", min: 100, max: 60000, access: [read, write], service: settings, description: "Sampling interval" }
thresholds: { type: array, items: i16, length: 2, scale: 0.01, unit: "°C", min: -40, max: 85, access: [read, write], service: settings, description: "Alarm thresholds, low then high" }
schedule: { type: array, items: u8, max_length: 24, min: 0, max: 100, unit: "%", access: [write], service: settings, description: "Fan duty for each hour" }
calibration: { type: struct, fields: { offset: { type: i16, scale: 0.01, unit: "°C", min: -5, max: 5 }, gain: { type: f32, min: 0.5, max: 2 } }, access: [read, write], service: settings }
wifi_ssid: { type: string, max: 32, access: [read, write], service: settings }
wifi_key: { type: secret, max: 64, access: [write], service: settings }
dfu: { transport: mcumgr, bootloader: mcuboot }
```

The device takes its name from the file: `station.yaml` generates `station.h`, `station_zephyr.c`, `station_nimble.c`, `station.ts` and `station.md`.

| Field                  | Meaning                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`                 | `bool`, `u8`, `u16`, `u32`, `i8`, `i16`, `i32`, `f32`, `string`, `secret`, `enum`, `flags`, `struct`, `array`, `series` or `command`. Required, unless `standard` is set.                                                                                                                                    |
| `access`               | Any of `read`, `write`, `write_without_response`, `notify` and `indicate`. Required. A `secret` is never read back, so it takes `[write]` only. A `command` carries no value, so it takes `write` or `write_without_response`. A `series` is sent by the device, so it takes `read`, `notify` or `indicate`. |
| `security`             | `none`, `encrypted` (the phone must pair first) or `authenticated` (pairing must also be protected against a man in the middle). A `secret` defaults to `encrypted` and can't be `none`; everything else defaults to `none`.                                                                                 |
| `unit`                 | For numbers, arrays and series: the unit, such as `"°C"`. It also names the value in the generated code.                                                                                                                                                                                                     |
| `scale`                | For numbers, arrays and series: the size of one raw step, such as `0.01`. The firmware sends whole numbers and the client converts them.                                                                                                                                                                     |
| `min`, `max`           | For numbers, arrays and struct fields: the allowed range, in the unit. For `string` and `secret`: `max` is the length in bytes, from 1 to 512, and is required.                                                                                                                                              |
| `values`               | For `enum`: the names of its values, in order. It travels as one byte, the position in the list.                                                                                                                                                                                                             |
| `bits`                 | For `flags`: the name of each bit, lowest first, up to 32. They travel as one unsigned number, 1, 2 or 4 bytes wide.                                                                                                                                                                                         |
| `fields`               | For `struct`: its fields in order, each `bool` or a number type. A field written as a bare type, such as `x: i16`, shares the struct's `scale` and `unit`; a field in braces, such as `gain: { type: f32, unit: "dB", min: 0.5, max: 2 }`, sets its own, and its own range.                                  |
| `items`                | For `array` and `series`: the number type of each value.                                                                                                                                                                                                                                                     |
| `length`, `max_length` | For `array`: exactly one of them, for always that many values or up to that many. For `series`: `max_length`, the most samples in one notification.                                                                                                                                                          |
| `interval`             | For `series`: the milliseconds between samples. Each notification starts with a `u32` sequence, the number of samples sent before its first one, so the app can place samples in time and notice a lost notification.                                                                                        |
| `confirm`              | For a `command` that can't be undone, such as a factory reset: `true` makes the phone read a fresh 8-byte challenge and write it back to run it, so a stray or replayed write can't. The client does both steps; ask the user before you call it.                                                            |
| `description`          | One line, up to 100 characters, that names the value in generic Bluetooth apps, as its User Description descriptor (0x2901), and in the docs.                                                                                                                                                                |
| `service`              | The name of another service of your own to put the value in, such as `service: settings`. Leave it out for the device's main service.                                                                                                                                                                        |
| `uuid`                 | A 128-bit UUID of your own, in quotes, for a characteristic that must keep an existing one.                                                                                                                                                                                                                  |

The reserved names:

- `standard: <name>` uses a Bluetooth SIG characteristic, with its 16-bit UUID, its format and its service. The compiler knows:
  - `battery_level` (Battery);
  - `temperature`, `humidity`, `pressure`, `dew_point`, `heat_index`, `wind_chill`, `uv_index`, `irradiance`, `rainfall`, `true_wind_speed`, `true_wind_direction`, `apparent_wind_speed`, `apparent_wind_direction`, `gust_factor`, `magnetic_declination` and `barometric_pressure_trend` (Environmental Sensing);
  - `manufacturer_name`, `model_number`, `serial_number`, `hardware_revision`, `firmware_revision` and `software_revision` (Device Information, strings that need `max`);
  - `tx_power_level` (Tx Power), `immediate_alert_level` (Immediate Alert, for Find Me) and `link_loss_alert_level` (Link Loss);
  - `heart_rate_measurement` and `body_sensor_location` (Heart Rate);
  - `temperature_measurement`, `temperature_type` and `measurement_interval` (Health Thermometer).

  Each needs the access its service requires, such as `read` or `notify`, and allows only the access the SIG allows. Each format was checked against the SIG's GATT Specification Supplement. Heart Rate Measurement sends beats per minute in one byte up to 255 and in the 16-bit form above that, as the SIG asks, without contact, energy or RR intervals; Temperature Measurement sends Celsius as a medfloat32 (`i32` hundredths in C), without a time stamp or type.
- `measurement: { application: outdoor, sampling: instantaneous }` tells apart Environmental Sensing values of the same kind, such as an outdoor and an indoor `temperature`. Each such repeat needs one, and no two may match. It becomes the ES Measurement descriptor (0x290C): `application` is one of the SIG's places, such as `indoor`, `outdoor`, `soil` or `water`, and `sampling`, `period`, `update_interval` (both in seconds) and `uncertainty` are optional. The SIG sets `uncertainty` as the maximum error in percent of the reported value, not in its unit, in steps of 0.5: a sensor good to ±0.5 °C at 25 °C has an uncertainty of 2.
- `service: { uuid: "…" }` sets the UUID of the device's own service.
- `services: { settings: { uuid: "…" } }` sets the UUID of another service of your own. A service without one gets a UUID derived from the device and service names.
- `dfu: { transport: mcumgr, bootloader: mcuboot }` declares firmware updates over mcumgr's SMP service, with the MCUboot bootloader.

### In your editor

`fyrmira.schema.json` describes the schema for editors. Put this line at the top of the schema file:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/0xsarwagya/fyrmira-schema/v0.8.0/fyrmira.schema.json
```

VS Code with Red Hat's YAML extension, and any other editor that runs yaml-language-server, then completes field names, types and SIG names as you type, and underlines an unknown type, a missing `access` or a secret that can be read. The compiler still has the last word: it also checks ranges, sizes and reused UUIDs, which a JSON Schema can't express. `npx fyrmira-schema json-schema` prints the same file for offline use.

## What it generates

| Access                   | Firmware                                        | TypeScript client                              |
| ------------------------ | ----------------------------------------------- | ---------------------------------------------- |
| `notify`                 | `int station_battery_notify(uint8_t percent);`  | `station.battery.subscribe((percent) => …)`    |
| `indicate`               | `int station_alarm_indicate(bool on);`          | `station.alarm.subscribe((on) => …)`           |
| `read`                   | `int station_mode_set(enum station_mode mode);` | `await station.mode.read()`                    |
| `write`                  | `void station_on_interval_write(uint16_t ms);`  | `await station.interval.write(500)`            |
| `write_without_response` | the same callback as `write`                    | `await station.led.writeWithoutResponse(true)` |
| `command`                | `void station_on_factory_reset(void);`          | `await station.factoryReset()`                 |

Your firmware implements each `_on_` callback; the generated `_zephyr.c` or `_nimble.c` implements the rest.

### The header

- Each value gets `_encode`, which checks the limits, returns `-EINVAL` for a value outside them, and otherwise writes its wire bytes and returns their length, and, when the app writes it, `_decode`, which checks the length and the limits and returns `-EMSGSIZE` or `-EINVAL` for a value the firmware must refuse. The limits are the schema's: a struct field's range, an enum's last value, the named bits of flags, each item of an array or series. A SIG value's `_UNKNOWN` always passes. They are plain C11 with no packed structs, so they give the same bytes on any compiler and either byte order.
- A struct becomes a C struct, an enum a C enum, flags a set of bit macros such as `STATION_STATUS_LOW_BATTERY` with `_ALL`, an array a C array with `_LENGTH` or `_MAX_LENGTH`, and a series a sequence, a pointer and a count, with `_INTERVAL_MS`.
- Limits become macros, such as `STATION_INTERVAL_MIN` and `STATION_CALIBRATION_GAIN_MAX`, and a SIG value that can say "not known" gets `_UNKNOWN`, such as `STATION_TEMPERATURE_UNKNOWN` (0x8000). A command gets `STATION_RUN_COMMAND`, the one byte that runs it, and a confirmed command `STATION_CHALLENGE_BYTES`, the length of its challenge.
- Each characteristic gets its GATT flags for the Bluetooth host, so its security is enforced by the stack and not only declared: `_ZEPHYR_PROPERTIES`, `_ZEPHYR_PERMISSIONS` and `_ZEPHYR_CCC_PERMISSIONS` for Zephyr, and `_NIMBLE_FLAGS` for NimBLE. A secured value that is notified or indicated also secures its subscription.

### The GATT tables

`station_zephyr.c` defines every service with `BT_GATT_SERVICE_DEFINE`, so building it in is all Zephyr needs: add it to your app's sources, with `CONFIG_BT_PERIPHERAL=y`, and leave `CONFIG_BT_BAS`, `CONFIG_BT_DIS`, `CONFIG_BT_HRS`, `CONFIG_BT_IAS` and `CONFIG_BT_TPS` off, because the file serves those services itself. `station_nimble.c` builds NimBLE's service table; call `station_nimble_register()` after `nimble_port_init()` and before the host starts.

Both tables:

- keep the last value of each readable characteristic and serve reads from it, and answer a read with Unlikely Error until the firmware sets a value, so a phone never reads a zero as a measurement; a SIG value with a not-known value, such as Temperature, starts at it instead;
- run a command only on a write of exactly `_RUN_COMMAND` (0x01), and refuse any other byte with Value Not Allowed and any other length with Invalid Attribute Value Length;
- give a confirmed command a fresh challenge from `bt_rand()` or `esp_fill_random()` on each read, run it only on a write of that challenge, and use the challenge up on every write;
- clear a secret's buffers once its `_on_` callback returns, so copy the text out, not the pointer;
- decode each write, refuse a wrong length with Invalid Attribute Value Length and a value outside its limits with Value Not Allowed, and only then call your `_on_` callback;
- notify or indicate each subscribed phone; on Zephyr, each phone gets its own indication, and `_indicate` returns `-EBUSY` while the last one waits for its confirmation;
- add the User Description descriptor (0x2901) for a `description`, and the Presentation Format descriptor (0x2904) for a number, bool or string of your own, with its SIG unit when it has one, so generic apps such as nRF Connect show the value in its unit;
- add the ES Measurement descriptor (0x290C) for a `measurement`, and the ES Trigger Setting descriptor (0x290D), set to notify when the value changes, for each Environmental Sensing value that is notified; its `_notify` keeps that promise, and returns 0 without notifying when the value is the one it last sent. The descriptor is read-only, which the ESS allows, so phones can't change the condition.

[`examples/zephyr`](examples/zephyr) and [`examples/esp-idf`](examples/esp-idf) build `examples/station.yaml` for the nRF52840, nRF5340 and nRF54L15 DKs on Zephyr and for the ESP32 on ESP-IDF, around one shared [`station_app.c`](examples/firmware/station_app.c).

### The client

- Structs, flags and series become TypeScript types with decoders; an enum becomes a union, and the client reads a position it doesn't know as `undefined`.
- A SIG value that can say "not known" reads as `undefined`.
- The client checks ranges, enum values, array lengths and string lengths before it writes, and refuses a fraction for a value counted in whole steps; a scaled value rounds to its nearest step. It refuses a value from the device of the wrong length with an error that names the characteristic.
- Each characteristic gets a UUID derived from the device and characteristic names, so reordering the schema keeps every UUID.

The client talks to the device through a transport you provide. Each call gets the characteristic's address, `{ serviceUuid, characteristicUuid, instance }`, which is what Web Bluetooth and the React Native libraries look a characteristic up by. `instance` counts from 0 among characteristics with the same UUID in the same service, in the order the device lists them, so a transport picks the indoor `temperature` with `getCharacteristics(uuid)[instance]`:

```ts
import { createStation } from './gen/station.ts'

const station = createStation({
  read: (characteristic) => …,                // resolve to a DataView of the value
  write: (characteristic, bytes) => …,        // write the bytes and wait for the response
  writeWithoutResponse: (characteristic, bytes) => …,
  subscribe: (characteristic, listener) => …, // call listener with each notification, resolve to an unsubscribe function
})
```

`writeWithoutResponse` is there only when a characteristic uses `write_without_response`, as `led` does here. `STATION_SERVICE_UUIDS` lists every service, to filter a scan or to ask for access in Web Bluetooth.

### The warnings

Warnings don't stop the build. You get one for:

- a value that is notified or indicated and can be longer than 20 bytes, which is all a notification carries until the app asks for a bigger MTU;
- a number, array or struct field the app writes with no `min` or `max`, so the app can write anything its type holds;
- a value of your own that looks like a SIG characteristic, such as a `room_temperature` in °C, which any Bluetooth app would read if it used `standard: temperature`.

## Run it

Node 20 or later.

```sh
npm install --save-dev @fyrmira/schema-compiler
npx fyrmira-schema schema/station.yaml --out gen
```

Problems are reported with their line, such as `schema/station.yaml:4: led needs access, such as access: [read, notify]`, and the command exits with status 1. Warnings are reported the same way and don't stop the build.

### Check a change before you ship it

```sh
npx fyrmira-schema check shipped/station.yaml schema/station.yaml
```

`check` compares the schema in the firmware you shipped with the one you are about to ship, and lists each change as `breaking` or `compatible`. It exits with status 1 when any change is breaking, so it can guard a release in CI. Breaking changes include a removed characteristic, a changed UUID, type or struct layout, a characteristic moved to another service, removed or reordered enum values or flag bits, removed access, stricter security, a narrower range or a shorter text or array limit on a value apps write, a longer one on a value apps read, a series sampled at a new interval, a changed `measurement`, and repeated SIG values in a new order.

From code:

```ts
import { compileSchema, findSchemaChanges } from "@fyrmira/schema-compiler";

const { files, problems, warnings } = compileSchema(
  source,
  "schema/station.yaml"
);
const { changes } = findSchemaChanges(
  shippedSource,
  source,
  "schema/station.yaml"
);
```

## Develop

Node 24 runs the tests straight from the TypeScript source.

```sh
npm ci
npm run lint
npm test
```

Linting and formatting are [Ultracite](https://www.ultracite.ai/) on Biome; `npm run lint:fix` applies them. `fyrmira.schema.json` is generated from the compiler's own rules: after changing what a schema may contain, run `npm run json-schema`, or a test fails.

The tests compile a C program against a generated header with `-Wall -Wextra -Werror -pedantic` and check that the C codecs and the TypeScript client agree byte for byte, both ways, for every kind of value. CI also compiles the headers and clients generated from both examples, and builds `examples/station.yaml` into a real app on Zephyr v4.5.0 for the nRF52840, nRF5340 and nRF54L15 DKs and on ESP-IDF v5.5.6 and v6.1.1 for the ESP32.

CI then runs the Zephyr tables. It builds the station for BabbleSim's simulated nRF52, nRF5340 and nRF54L15, with Zephyr's own Bluetooth stack, and a second simulated device, an nRF52, [`test/bsim`](test/bsim/src/main.c), that connects over the simulated radio and uses the tables as a phone would: it reads SIG and custom values, tells the two temperatures apart by their ES Measurement, writes and reads back, has bad writes refused with the right ATT error, including a confirmed factory reset written before any challenge, with a wrong or used challenge, or with the wrong length, subscribes and receives a notification, and pairs to unlock an encrypted command, while an authenticated subscription stays refused over Just Works. The NimBLE tables are built, not run.

To build an example yourself, generate its files first:

```sh
node src/cli.ts examples/station.yaml --out examples/generated
west build -b nrf52840dk/nrf52840 examples/zephyr   # in a Zephyr workspace
west build --sysbuild -b nrf5340dk/nrf5340/cpuapp examples/zephyr   # adds the network core's Bluetooth controller
idf.py -C examples/esp-idf build                     # with ESP-IDF's environment loaded
```

## Licence

The compiler is MIT licensed. The files it generates are yours, to use under any licence, without attribution.

The compiler is free on its own. [Fyrmira](https://www.fyrmira.dev/) is the paid starter kit built around it: an Expo companion app with pairing, bonding and reconnects, reference firmware for Nordic's nRF52, nRF53 and nRF54L and for the ESP32 ([every chip](https://docs.fyrmira.dev/hardware)) with Wi-Fi provisioning and MCUboot updates, a fleet dashboard and a factory script, all wired to this schema.
