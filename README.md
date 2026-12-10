# Fyrmira schema compiler

Describe your Bluetooth device once, in one schema file. The compiler turns it into:

- a **firmware C header**, with a function to notify each value and a callback for each write;
- a **typed TypeScript client** for your app or dashboard;
- the **docs** for the device's Bluetooth interface.

Change the schema and regenerate, and the firmware, the app and the docs stay in step. Before a release, `check` tells you whether the change breaks apps and firmware already in the field.

Try it in your browser, with nothing to install: [fyrmira.dev/playground](https://www.fyrmira.dev/playground/).

## The schema

```yaml
# schema/thermo.yaml
battery: { standard: battery_level, access: [read, notify] }
temperature: { standard: temperature, access: [read, notify] }
firmware_revision: { standard: firmware_revision, max: 16, access: [read] }
motion: { type: struct, fields: { x: i16, y: i16, z: i16 }, scale: 0.001, unit: "g", access: [notify] }
mode: { type: enum, values: [off, eco, boost], access: [read, write] }
interval: { type: u16, unit: "ms", min: 100, access: [read, write] }
wifi_ssid: { type: string, max: 32, access: [write] }
wifi_key: { type: secret, max: 64, access: [write] }
alarm: { type: bool, access: [indicate], security: authenticated }
factory_reset: { type: command, access: [write] }
dfu: { transport: mcumgr, bootloader: mcuboot }
```

The device takes its name from the file: `thermo.yaml` generates `thermo.h`, `thermo.ts` and `thermo.md`.

| Field        | Meaning                                                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`       | `bool`, `u8`, `u16`, `u32`, `i8`, `i16`, `i32`, `f32`, `string`, `secret`, `enum`, `struct` or `command`. Required, unless `standard` is set.                                                                                          |
| `access`     | Any of `read`, `write`, `write_without_response`, `notify` and `indicate`. Required. A `secret` is never read back, so it takes `[write]` only. A `command` carries no value, so it takes `write` or `write_without_response`.         |
| `security`   | `none`, `encrypted` (the phone must pair first) or `authenticated` (pairing must also be protected against a man in the middle). A `secret` defaults to `encrypted` and can't be `none`; everything else defaults to `none`.           |
| `unit`       | For numbers: the unit, such as `"°C"`. It also names the value in the generated code.                                                                                                                                                  |
| `scale`      | For numbers: the size of one raw step, such as `0.01`. The firmware sends whole numbers and the client converts them.                                                                                                                  |
| `min`, `max` | For numbers: the allowed range, in the unit. For `string` and `secret`: `max` is the length in bytes, from 1 to 512, and is required.                                                                                                  |
| `values`     | For `enum`: the names of its values, in order. It travels as one byte, the position in the list.                                                                                                                                       |
| `fields`     | For `struct`: its fields in order, each `bool` or a number type. A field written as a bare type, such as `x: i16`, shares the struct's `scale` and `unit`; a field in braces, such as `gain: { type: f32, unit: "dB" }`, sets its own. |
| `uuid`       | A 128-bit UUID of your own, in quotes, for a characteristic that must keep an existing one.                                                                                                                                            |

The reserved names:

- `standard: <name>` uses a Bluetooth SIG characteristic, with its 16-bit UUID, its format and its service. The compiler knows `battery_level` (Battery service); `temperature`, `humidity` and `pressure` (Environmental Sensing); and `manufacturer_name`, `model_number`, `serial_number`, `hardware_revision`, `firmware_revision` and `software_revision` (Device Information, strings that need `max`). Each must be readable and allows only the access the SIG allows.
- `service: { uuid: "…" }` sets the UUID of the device's own service.
- `dfu: { transport: mcumgr, bootloader: mcuboot }` declares firmware updates over mcumgr's SMP service, with the MCUboot bootloader.

### In your editor

`fyrmira.schema.json` describes the schema for editors. Put this line at the top of the schema file:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/0xsarwagya/fyrmira-schema/v0.4.0/fyrmira.schema.json
```

VS Code with Red Hat's YAML extension, and any other editor that runs yaml-language-server, then completes field names, types and SIG names as you type, and underlines an unknown type, a missing `access` or a secret that can be read. The compiler still has the last word: it also checks ranges, sizes and reused UUIDs, which a JSON Schema can't express. `npx fyrmira-schema json-schema` prints the same file for offline use.

## What it generates

| Access                   | Firmware header                                | TypeScript client                             |
| ------------------------ | ---------------------------------------------- | --------------------------------------------- |
| `notify`                 | `int thermo_battery_notify(uint8_t percent);`  | `thermo.battery.subscribe((percent) => …)`    |
| `indicate`               | `int thermo_alarm_indicate(bool on);`          | `thermo.alarm.subscribe((on) => …)`           |
| `read`                   | `void thermo_mode_set(enum thermo_mode mode);` | `await thermo.mode.read()`                    |
| `write`                  | `void thermo_on_interval_write(uint16_t ms);`  | `await thermo.interval.write(500)`            |
| `write_without_response` | the same callback as `write`                   | `await thermo.stream.writeWithoutResponse(9)` |
| `command`                | `void thermo_on_factory_reset(void);`          | `await thermo.factoryReset()`                 |

- A struct becomes a packed C struct with a `_Static_assert` on its size, and a TypeScript type with a decoder. The header stops the build with `#error` on a compiler or target that would lay the struct out differently from the wire: anything but GCC or Clang on a little-endian target, or floats that aren't IEEE 754 single precision.
- An enum becomes a C enum and a TypeScript union; the client reads a position it doesn't know as `undefined`.
- A SIG value that can say "not known" reads as `undefined` in the client, and the header names it for the firmware, such as `THERMO_TEMPERATURE_UNKNOWN` (0x8000).
- Each characteristic gets a UUID derived from the device and characteristic names, so reordering the schema keeps every UUID.
- The client checks ranges, enum values and string lengths before it writes, and refuses a fraction for a value counted in whole steps; a scaled value rounds to its nearest step. It refuses a value from the device of the wrong length with an error that names the characteristic.
- Each characteristic gets its GATT flags for the Bluetooth host, so its security is enforced by the stack and not only declared: `THERMO_WIFI_KEY_ZEPHYR_PROPERTIES` and `_ZEPHYR_PERMISSIONS` (and `_ZEPHYR_CCC_PERMISSIONS` for a pushed value) for Zephyr, and `THERMO_WIFI_KEY_NIMBLE_FLAGS` for NimBLE on ESP-IDF. A secured value that is notified or indicated also secures its subscription.
- A value that is notified or indicated and can be longer than 20 bytes gets a warning: that is all a notification carries until the app asks for a bigger MTU.

The client talks to the device through a transport you provide:

```ts
import { createThermo } from './gen/thermo.ts'

const thermo = createThermo({
  read: (uuid) => …,                // resolve to a DataView of the value
  write: (uuid, bytes) => …,        // write the bytes and wait for the response
  subscribe: (uuid, listener) => …, // call listener with each notification, resolve to an unsubscribe function
})
```

`writeWithoutResponse: (uuid, bytes) => …` joins them when a characteristic uses `write_without_response`.

The compiler generates the interface, not the firmware: the header declares the functions and flags, and your firmware registers the GATT table, handles subscriptions and runs firmware updates. [Fyrmira's reference firmware](https://www.fyrmira.dev/) does that for nRF52 on Zephyr and ESP32 on ESP-IDF.

## Run it

Node 20 or later.

```sh
npm install --save-dev github:0xsarwagya/fyrmira-schema
npx fyrmira-schema schema/thermo.yaml --out gen
```

Problems are reported with their line, such as `schema/thermo.yaml:4: led needs access, such as access: [read, notify]`, and the command exits with status 1. Warnings are reported the same way and don't stop the build.

### Check a change before you ship it

```sh
npx fyrmira-schema check shipped/thermo.yaml schema/thermo.yaml
```

`check` compares the schema in the firmware you shipped with the one you are about to ship, and lists each change as `breaking` or `compatible`. It exits with status 1 when any change is breaking, so it can guard a release in CI. Breaking changes include a removed characteristic, a changed UUID, type or struct layout, removed or reordered enum values, removed access, stricter security, and a narrower range or a shorter text limit on a value apps write.

From code:

```ts
import { compileSchema, findSchemaChanges } from "@fyrmira/schema-compiler";

const { files, problems, warnings } = compileSchema(
  source,
  "schema/thermo.yaml"
);
const { changes } = findSchemaChanges(
  shippedSource,
  source,
  "schema/thermo.yaml"
);
```

## Develop

Node 24 runs the tests straight from the TypeScript source.

```sh
npm ci
npm run lint
npm test
```

Linting and formatting are [Ultracite](https://www.ultracite.ai/) on Biome; `npm run lint:fix` applies them. `fyrmira.schema.json` is generated from the compiler's own rules: after changing what a schema may contain, run `npm run json-schema`, or a test fails. CI also compiles the header generated from `examples/thermo.yaml` with `-Wall -Wextra -Werror -pedantic`, and the client with `tsc --strict`.

## Licence

The compiler is MIT licensed. The files it generates are yours, to use under any licence, without attribution.

The compiler is free on its own. [Fyrmira](https://www.fyrmira.dev/) is the paid starter kit built around it: an Expo companion app, reference firmware for nRF52 and ESP32, a fleet dashboard and a factory script, all wired to this schema.
