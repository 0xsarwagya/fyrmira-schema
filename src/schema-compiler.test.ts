import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { GeneratedFile } from "./index.ts";
import { compileSchema, findSchemaChanges, formatDeviceName } from "./index.ts";
import { createJsonSchema } from "./json-schema.ts";

const THERMO_SCHEMA = `battery: { type: u8, unit: "%", access: [read, notify] }
temp: { type: i16, scale: 0.01, unit: "°C", access: [notify] }
interval: { type: u16, unit: "ms", min: 100, access: [read, write] }
led: { type: bool, access: [write] }
wifi_ssid: { type: string, max: 32, access: [write] }
factory_reset: { type: command, access: [write] }
`;

const SENSOR_SCHEMA = `battery: { standard: battery_level, access: [read, notify] }
temperature: { standard: temperature, access: [read, notify] }
firmware_revision: { standard: firmware_revision, max: 16, access: [read] }
motion: { type: struct, fields: { x: i16, y: i16, z: i16 }, scale: 0.001, unit: "g", access: [notify] }
mode: { type: enum, values: [off, eco, boost], access: [read, write] }
wifi_key: { type: secret, max: 64, access: [write] }
stream: { type: u8, access: [write_without_response] }
alarm: { type: bool, access: [indicate], security: authenticated }
`;

function compileThermo(source = THERMO_SCHEMA) {
  return compileSchema(source, "schema/thermo.yaml");
}

function compileSensor(source = SENSOR_SCHEMA) {
  return compileSchema(source, "schema/sensor.yaml");
}

function readGeneratedFile(
  language: GeneratedFile["language"],
  source = THERMO_SCHEMA
) {
  return (
    compileThermo(source).files.find((file) => file.language === language)
      ?.contents ?? ""
  );
}

function readSensorFile(
  language: GeneratedFile["language"],
  source = SENSOR_SCHEMA
) {
  return (
    compileSensor(source).files.find((file) => file.language === language)
      ?.contents ?? ""
  );
}

function firstSensorProblemOf(source: string) {
  return compileSensor(source).problems[0];
}

function findSensorChanges(currentSource: string) {
  return findSchemaChanges(SENSOR_SCHEMA, currentSource, "schema/sensor.yaml")
    .changes;
}

function firstProblemOf(source: string) {
  return compileThermo(source).problems[0];
}

interface RecordedWrite {
  characteristicUuid: string;
  method: string;
  value: number[];
}

async function importClient(clientSource: string, deviceName: string) {
  const folder = await mkdtemp(join(tmpdir(), "fyrmira-client-"));
  const clientPath = join(folder, `${deviceName}.ts`);
  await writeFile(clientPath, clientSource);
  return import(pathToFileURL(clientPath).href);
}

function createRecordingTransport(
  notifiedBytes: number[],
  writes: RecordedWrite[]
) {
  const notifiedValue = () =>
    new DataView(new Uint8Array(notifiedBytes).buffer);
  const recordWrite =
    (method: string) => (characteristicUuid: string, value: Uint8Array) => {
      writes.push({ method, characteristicUuid, value: [...value] });
      return Promise.resolve();
    };
  const unsubscribe = () => undefined;
  return {
    read: () => Promise.resolve(notifiedValue()),
    write: recordWrite("write"),
    writeWithoutResponse: recordWrite("writeWithoutResponse"),
    subscribe: (
      _characteristicUuid: string,
      listener: (value: DataView) => void
    ) => {
      listener(notifiedValue());
      return Promise.resolve(unsubscribe);
    },
  };
}

async function loadThermoClient(notifiedBytes: number[] = []) {
  const { createThermo } = await importClient(
    readGeneratedFile("typescript"),
    "thermo"
  );
  const writes: RecordedWrite[] = [];
  return {
    thermo: createThermo(createRecordingTransport(notifiedBytes, writes)),
    writes,
  };
}

async function loadSensorClient(notifiedBytes: number[] = []) {
  const { createSensor } = await importClient(
    readSensorFile("typescript"),
    "sensor"
  );
  const writes: RecordedWrite[] = [];
  return {
    sensor: createSensor(createRecordingTransport(notifiedBytes, writes)),
    writes,
  };
}

test("the example schema compiles without problems", () => {
  assert.deepEqual(compileThermo().problems, []);
});

test("the device is named after the schema file", () => {
  assert.equal(formatDeviceName("schema/My-Sensor 2.yaml"), "my_sensor_2");
});

test("a notified value gets a notify function", () => {
  assert.match(
    readGeneratedFile("c"),
    /^int thermo_battery_notify\(uint8_t percent\);$/mu
  );
});

test("a written value gets a write callback", () => {
  assert.match(
    readGeneratedFile("c"),
    /^void thermo_on_interval_write\(uint16_t ms\);$/mu
  );
});

test("a scaled value reaches the firmware in its raw unit", () => {
  assert.match(
    readGeneratedFile("c"),
    /^int thermo_temp_notify\(int16_t centi_celsius\);$/mu
  );
});

test("a command gets a callback with no value", () => {
  assert.match(
    readGeneratedFile("c"),
    /^void thermo_on_factory_reset\(void\);$/mu
  );
});

test("the docs list every characteristic", () => {
  assert.equal(
    readGeneratedFile("markdown").match(/^\| `[a-z_]+` \|/gmu)?.length,
    6
  );
});

test("UUIDs stay the same when characteristics are reordered", () => {
  const reordered = THERMO_SCHEMA.split("\n").reverse().join("\n");
  assert.match(
    readGeneratedFile("c", reordered),
    /THERMO_LED_UUID "69df8da5-/u
  );
});

test("the client writes a number little-endian", async () => {
  const { thermo, writes } = await loadThermoClient();
  await thermo.interval.write(500);
  assert.deepEqual(writes[0].value, [0xf4, 0x01]);
});

test("the client scales a notified value into its unit", async () => {
  const { thermo } = await loadThermoClient([0x56, 0x08]);
  const celsius = await new Promise((resolve) =>
    thermo.temp.subscribe(resolve)
  );
  assert.equal(celsius, 21.34);
});

test("the client refuses a value below the schema minimum", async () => {
  const { thermo } = await loadThermoClient();
  assert.throws(() => thermo.interval.write(99), RangeError);
});

test("the client refuses text longer than the schema allows", async () => {
  const { thermo } = await loadThermoClient();
  assert.throws(() => thermo.wifiSsid.write("x".repeat(33)), RangeError);
});

test("an unknown type is reported on its line", () => {
  assert.equal(
    firstProblemOf(
      "battery: { type: u8, access: [read] }\ntemp: { type: u9, access: [notify] }"
    ).line,
    2
  );
});

test("broken YAML is reported on its line", () => {
  assert.equal(
    firstProblemOf(
      "battery: { type: u8, access: [read] }\ntemp: { type: i16, access: [notify]"
    ).line,
    2
  );
});

test("a secret that can be read back is refused", () => {
  assert.match(
    firstProblemOf("wifi_key: { type: secret, max: 64, access: [read, write] }")
      .message,
    /access must be write/u
  );
});

test("a string without a maximum length is refused", () => {
  assert.match(
    firstProblemOf("serial: { type: string, access: [read] }").message,
    /needs max/u
  );
});

test("a range the type cannot hold is refused", () => {
  assert.match(
    firstProblemOf("battery: { type: u8, max: 300, access: [read] }").message,
    /holds only 0 to 255/u
  );
});

test("the sensor example compiles without problems", () => {
  assert.deepEqual(compileSensor().problems, []);
});

test("a SIG characteristic keeps its assigned 16-bit UUID", () => {
  assert.match(readSensorFile("c"), /^#define SENSOR_BATTERY_UUID16 0x2A19$/mu);
});

test("a SIG characteristic is placed in its SIG service", () => {
  assert.match(
    readSensorFile("typescript"),
    /^ {2}environmentalSensing: '0000181a-0000-1000-8000-00805f9b34fb',$/mu
  );
});

test("the client scales a SIG temperature into degrees", async () => {
  const { sensor } = await loadSensorClient([0x56, 0x08]);
  const celsius = await new Promise((resolve) =>
    sensor.temperature.subscribe(resolve)
  );
  assert.equal(celsius, 21.34);
});

test("a SIG characteristic with access the SIG does not allow is refused", () => {
  assert.match(
    firstSensorProblemOf(
      "battery: { standard: battery_level, access: [write] }"
    ).message,
    /access must be read or notify/u
  );
});

test("a SIG characteristic used twice is refused", () => {
  const source =
    "battery: { standard: battery_level, access: [read] }\ncharge: { standard: battery_level, access: [read] }";
  assert.match(
    firstSensorProblemOf(source).message,
    /a device has one of each/u
  );
});

test("a struct becomes a packed C struct checked against its wire size", () => {
  assert.match(
    readSensorFile("c"),
    /^_Static_assert\(sizeof\(struct sensor_motion\) == 6, /mu
  );
});

test("the client decodes a notified struct field by field", async () => {
  const { sensor } = await loadSensorClient([
    0xe8, 0x03, 0x18, 0xfc, 0x00, 0x00,
  ]);
  const motion = await new Promise((resolve) =>
    sensor.motion.subscribe(resolve)
  );
  assert.deepEqual(motion, { x: 1, y: -1, z: 0 });
});

test("the client writes an enum as its position in the list", async () => {
  const { sensor, writes } = await loadSensorClient();
  await sensor.mode.write("boost");
  assert.deepEqual(writes[0].value, [2]);
});

test("the client reads an enum position it does not know as undefined", async () => {
  const { sensor } = await loadSensorClient([7]);
  assert.equal(await sensor.mode.read(), undefined);
});

test("write without response goes through the transport method of that name", async () => {
  const { sensor, writes } = await loadSensorClient();
  await sensor.stream.writeWithoutResponse(9);
  assert.equal(writes[0].method, "writeWithoutResponse");
});

test("a secret needs an encrypted link by default", () => {
  assert.match(
    readSensorFile("c"),
    /^#define SENSOR_WIFI_KEY_SECURITY_ENCRYPTED 1$/mu
  );
});

test("a secret sent over an unencrypted link is refused", () => {
  assert.match(
    firstSensorProblemOf(
      "wifi_key: { type: secret, max: 64, access: [write], security: none }"
    ).message,
    /must be encrypted or authenticated/u
  );
});

test("an indicated value gets an indicate function", () => {
  assert.match(
    readSensorFile("c"),
    /^int sensor_alarm_indicate\(bool on\);$/mu
  );
});

test("a notification longer than the default MTU carries a warning", () => {
  const { warnings } = compileSensor(
    "log: { type: string, max: 64, access: [notify] }"
  );
  assert.match(
    warnings[0].message,
    /carries 20 until the app asks for a bigger MTU/u
  );
});

test("a UUID of your own replaces the generated one", () => {
  const source =
    'rx: { type: u8, access: [write], uuid: "6E400002-B5A3-F393-E0A9-E50E24DCCA9E" }';
  assert.match(
    readSensorFile("c", source),
    /^#define SENSOR_RX_UUID "6e400002-b5a3-f393-e0a9-e50e24dcca9e"$/mu
  );
});

test("a Bluetooth SIG UUID in uuid: is refused", () => {
  const source =
    'level: { type: u8, access: [read], uuid: "00002a19-0000-1000-8000-00805f9b34fb" }';
  assert.match(firstSensorProblemOf(source).message, /use standard:/u);
});

test("a removed characteristic is a breaking change", () => {
  const withoutAlarm = SENSOR_SCHEMA.replace(/^alarm:.*\n/mu, "");
  assert.equal(findSensorChanges(withoutAlarm)[0].isBreaking, true);
});

test("a new characteristic is a compatible change", () => {
  const withLed = `${SENSOR_SCHEMA}led: { type: bool, access: [write] }\n`;
  assert.equal(findSensorChanges(withLed)[0].isBreaking, false);
});

test("reordered enum values are a breaking change", () => {
  const reordered = SENSOR_SCHEMA.replace(
    "values: [off, eco, boost]",
    "values: [eco, off, boost]"
  );
  assert.equal(findSensorChanges(reordered)[0].isBreaking, true);
});

test("an unchanged schema has no changes", () => {
  assert.deepEqual(findSensorChanges(SENSOR_SCHEMA), []);
});

test("a type named after an object property is an unknown type", () => {
  assert.match(
    firstSensorProblemOf("level: { type: constructor, access: [read] }")
      .message,
    /unknown type "constructor"/u
  );
});

test("a standard named after an object property is an unknown standard", () => {
  assert.match(
    firstSensorProblemOf("level: { standard: constructor, access: [read] }")
      .message,
    /unknown standard "constructor"/u
  );
});

test("a device named after an object property gets its own service", () => {
  const header = compileSchema(
    "level: { type: u8, access: [read] }",
    "schema/constructor.yaml"
  ).files[0].contents;
  assert.match(
    header,
    /^#define CONSTRUCTOR_SERVICE_UUID "[0-9a-f]{8}-6b1d-/mu
  );
});

test("a unit named after an object property names the value after its key", () => {
  const source = 'level: { type: u8, unit: "constructor", access: [notify] }';
  assert.match(
    readSensorFile("c", source),
    /^int sensor_level_notify\(uint8_t level\);$/mu
  );
});

test("the published JSON Schema is the one the compiler generates", () => {
  const publishedJsonSchema = JSON.parse(
    readFileSync(new URL("../fyrmira.schema.json", import.meta.url), "utf8")
  );
  assert.deepEqual(publishedJsonSchema, createJsonSchema());
});

test("the client reads the SIG's not-known temperature as undefined", async () => {
  const { sensor } = await loadSensorClient([0x00, 0x80]);
  assert.equal(await sensor.temperature.read(), undefined);
});

test("the header names the SIG's not-known temperature for the firmware", () => {
  assert.match(
    readSensorFile("c"),
    /^#define SENSOR_TEMPERATURE_UNKNOWN -32768$/mu
  );
});

test("the client refuses a value of the wrong length from the device", async () => {
  const { sensor } = await loadSensorClient([0x56]);
  await assert.rejects(
    sensor.temperature.read(),
    /temperature needs a 2-byte value, got a 1-byte value/u
  );
});

test("the client refuses a fraction for a whole-number value", async () => {
  const { thermo } = await loadThermoClient();
  assert.throws(
    () => thermo.interval.write(100.7),
    /interval must be a whole number, got 100\.7/u
  );
});

test("Zephyr subscriptions to an authenticated value need an authenticated link", () => {
  assert.match(
    readSensorFile("c"),
    /^#define SENSOR_ALARM_ZEPHYR_CCC_PERMISSIONS \(BT_GATT_PERM_READ \| BT_GATT_PERM_WRITE_AUTHEN\)$/mu
  );
});

test("NimBLE subscriptions to an authenticated value need an authenticated link", () => {
  assert.match(
    readSensorFile("c"),
    /^#define SENSOR_ALARM_NIMBLE_FLAGS \(BLE_GATT_CHR_F_INDICATE \| BLE_GATT_CHR_F_NOTIFY_INDICATE_AUTHEN\)$/mu
  );
});

test("NimBLE writes to a secret need an encrypted link", () => {
  assert.match(
    readSensorFile("c"),
    /^#define SENSOR_WIFI_KEY_NIMBLE_FLAGS \(BLE_GATT_CHR_F_WRITE \| BLE_GATT_CHR_F_WRITE_ENC\)$/mu
  );
});

const WIRE_SCHEMA =
  'sample: { type: struct, fields: { x: i16, moving: bool, gain: { type: f32, unit: "dB" }, count: { type: u32 } }, scale: 0.001, unit: "g", access: [write] }';
const WIRE_PROGRAM = `#include <stdio.h>
#include "wire.h"

int main(void) {
\tconst struct wire_sample sample = { .x = -1234, .moving = true, .gain = 1.5f, .count = 70000 };
\tconst unsigned char *bytes = (const unsigned char *)&sample;
\tfor (size_t index = 0; index < sizeof sample; index++) {
\t\tprintf("%d ", bytes[index]);
\t}
\treturn 0;
}
`;

async function writeStructBytesWithC(header: string) {
  const folder = await mkdtemp(join(tmpdir(), "fyrmira-wire-"));
  const programPath = join(folder, "wire.c");
  const executablePath = join(folder, "wire");
  await writeFile(join(folder, "wire.h"), header);
  await writeFile(programPath, WIRE_PROGRAM);
  execFileSync("cc", [
    "-std=c11",
    "-Wall",
    "-Werror",
    "-o",
    executablePath,
    programPath,
  ]);
  return execFileSync(executablePath, { encoding: "utf8" })
    .trim()
    .split(" ")
    .map(Number);
}

test("the client writes a struct as the same bytes as the C struct", async () => {
  const [header, client] = compileSchema(WIRE_SCHEMA, "schema/wire.yaml").files;
  const { createWire } = await importClient(client.contents, "wire");
  const writes: RecordedWrite[] = [];
  await createWire(createRecordingTransport([], writes)).sample.write({
    x: -1.234,
    moving: true,
    gain: 1.5,
    count: 70_000,
  });
  assert.deepEqual(
    writes[0].value,
    await writeStructBytesWithC(header.contents)
  );
});
