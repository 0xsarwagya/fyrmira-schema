# Fyrmira schema compiler

Describe your Bluetooth device once, in one schema file. The compiler turns it into:

- a **firmware C header**, with a function to notify each value and a callback for each write;
- a **typed TypeScript client** for your app or dashboard;
- the **docs** for the device's Bluetooth interface.

Change the schema and regenerate, and the firmware, the app and the docs stay in step.

Try it in your browser, with nothing to install: [fyrmira.dev/playground](https://www.fyrmira.dev/playground/).

## The schema

```yaml
# schema/thermo.yaml
battery: { type: u8, unit: "%", access: [read, notify] }
temp: { type: i16, scale: 0.01, unit: "°C", access: [notify] }
interval: { type: u16, unit: "ms", min: 100, access: [read, write] }
led: { type: bool, access: [write] }
wifi_ssid: { type: string, max: 32, access: [write] }
wifi_key: { type: secret, max: 64, access: [write] }
dfu: { transport: mcumgr, bootloader: mcuboot }
factory_reset: { type: command, access: [write] }
```

The device takes its name from the file: `thermo.yaml` generates `thermo.h`, `thermo.ts` and `thermo.md`.

| Field | Meaning |
| --- | --- |
| `type` | `bool`, `u8`, `u16`, `u32`, `i8`, `i16`, `i32`, `f32`, `string`, `secret` or `command`. Required. |
| `access` | Any of `read`, `write` and `notify`. Required. A `secret` is never read back and a `command` carries no value, so both take `[write]` only. |
| `unit` | For numbers: the unit, such as `"°C"`. It also names the value in the generated code. |
| `scale` | For numbers: the size of one raw step, such as `0.01`. The firmware sends whole numbers and the client converts them. |
| `min`, `max` | For numbers: the allowed range, in the unit. For `string` and `secret`: `max` is the length in bytes, from 1 to 512, and is required. |

`dfu: { transport: mcumgr, bootloader: mcuboot }` declares firmware updates over mcumgr's SMP service, with the MCUboot bootloader.

## What it generates

| Access | Firmware header | TypeScript client |
| --- | --- | --- |
| `notify` | `int thermo_battery_notify(uint8_t percent);` | `thermo.battery.subscribe((percent) => …)` |
| `read` | `void thermo_uptime_set(uint32_t seconds);` | `await thermo.uptime.read()` |
| `write` | `void thermo_on_interval_write(uint16_t ms);` | `await thermo.interval.write(500)` |
| `command` | `void thermo_on_factory_reset(void);` | `await thermo.factoryReset()` |

Each characteristic gets a UUID derived from the device and characteristic names, so reordering the schema keeps every UUID. The client checks ranges and string lengths before it writes, and talks to the device through a transport you provide:

```ts
import { createThermo } from './gen/thermo.ts'

const thermo = createThermo({
  read: (uuid) => …,             // resolve to a DataView of the value
  write: (uuid, bytes) => …,     // write the bytes
  subscribe: (uuid, listener) => …, // call listener with each notification, resolve to an unsubscribe function
})
```

## Run it

Node 20 or later.

```sh
npm install --save-dev github:0xsarwagya/fyrmira-schema
npx fyrmira-schema schema/thermo.yaml --out gen
```

Problems are reported with their line, such as `schema/thermo.yaml:4: led needs access, such as access: [read, notify]`, and the command exits with status 1.

From code:

```ts
import { compileSchema } from '@fyrmira/schema-compiler'

const { files, problems } = compileSchema(source, 'schema/thermo.yaml')
```

## Licence

The compiler is MIT licensed. The files it generates are yours, to use under any licence, without attribution.

The compiler is free on its own. [Fyrmira](https://www.fyrmira.dev/) is the paid starter kit built around it: an Expo companion app, reference firmware for nRF52 and ESP32, a fleet dashboard and a factory script, all wired to this schema.
