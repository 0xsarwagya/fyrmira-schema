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

function readSensorFileEndingWith(suffix: string, source = SENSOR_SCHEMA) {
  return (
    compileSensor(source).files.find((file) => file.path.endsWith(suffix))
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

interface CharacteristicAddress {
  characteristicUuid: string;
  serviceUuid: string;
}

interface RecordedWrite extends CharacteristicAddress {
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
    (method: string) =>
    (characteristic: CharacteristicAddress, value: Uint8Array) => {
      writes.push({ method, ...characteristic, value: [...value] });
      return Promise.resolve();
    };
  const unsubscribe = () => undefined;
  return {
    read: () => Promise.resolve(notifiedValue()),
    write: recordWrite("write"),
    writeWithoutResponse: recordWrite("writeWithoutResponse"),
    subscribe: (
      _characteristic: CharacteristicAddress,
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

test("a struct's wire size is the sum of its fields' sizes", () => {
  assert.match(readSensorFile("c"), /^#define SENSOR_MOTION_MAX_BYTES 6$/mu);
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

const VECTOR_SCHEMA = `sample: { type: struct, fields: { x: i16, moving: bool, gain: { type: f32, unit: "dB", min: -10, max: 10 }, count: { type: u32 } }, scale: 0.001, unit: "g", access: [read, write] }
level: { type: i16, scale: 0.01, unit: "°C", min: -40, max: 85, access: [read, write] }
status: { type: flags, bits: [charging, low_battery, fault, door_open, lid_open, tamper, overheat, underheat, service_due], access: [read, write] }
thresholds: { type: array, items: i16, length: 3, scale: 0.01, unit: "°C", min: -40, max: 85, access: [read, write] }
schedule: { type: array, items: u8, max_length: 24, min: 0, max: 100, access: [read, write] }
label: { type: string, max: 8, access: [read, write] }
mode: { type: enum, values: [off, eco, boost], access: [read, write] }
samples: { type: series, items: i16, max_length: 4, interval: 10, scale: 0.01, unit: "°C", access: [notify] }
`;

// Encodes each vector with no arguments; decodes and re-encodes the bytes given after a key
const VECTOR_PROGRAM = `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "vectors.h"

#define MAX_BYTES 64

static void print_bytes(const char *key, const uint8_t *bytes, int length)
{
\tprintf("%s", key);
\tfor (int index = 0; index < length; index++) {
\t\tprintf(" %d", bytes[index]);
\t}
\tprintf("\\n");
}

static void encode_vectors(void)
{
\tuint8_t bytes[MAX_BYTES];
\tconst struct vectors_sample sample = { .x = -1234, .moving = true, .gain = 1.5f, .count = 70000 };
\tprint_bytes("sample", bytes, vectors_sample_encode(bytes, &sample));
\tprint_bytes("level", bytes, vectors_level_encode(bytes, -1234));
\tprint_bytes("status", bytes, vectors_status_encode(bytes, VECTORS_STATUS_CHARGING | VECTORS_STATUS_SERVICE_DUE));
\tconst int16_t thresholds[VECTORS_THRESHOLDS_LENGTH] = { -4000, 0, 8500 };
\tprint_bytes("thresholds", bytes, vectors_thresholds_encode(bytes, thresholds));
\tconst uint8_t schedule[] = { 0, 50, 100 };
\tprint_bytes("schedule", bytes, vectors_schedule_encode(bytes, schedule, 3));
\tprint_bytes("label", bytes, vectors_label_encode(bytes, "fyrmira"));
\tprint_bytes("mode", bytes, vectors_mode_encode(bytes, VECTORS_MODE_BOOST));
\tconst int16_t samples[] = { 2100, -50 };
\tprint_bytes("samples", bytes, vectors_samples_encode(bytes, 7, samples, 2));
\tconst struct vectors_sample loud_sample = { .x = 0, .moving = false, .gain = 11.0f, .count = 0 };
\tprintf("refused_sample %d\\n", vectors_sample_encode(bytes, &loud_sample));
\tprintf("refused_level %d\\n", vectors_level_encode(bytes, 8501));
\tprintf("refused_status %d\\n", vectors_status_encode(bytes, 0x0200));
\tconst int16_t hot_thresholds[VECTORS_THRESHOLDS_LENGTH] = { -4000, 0, 8501 };
\tprintf("refused_thresholds %d\\n", vectors_thresholds_encode(bytes, hot_thresholds));
\tconst uint8_t full_schedule[] = { 0, 101 };
\tprintf("refused_schedule %d\\n", vectors_schedule_encode(bytes, full_schedule, 2));
\tprintf("refused_mode %d\\n", vectors_mode_encode(bytes, (enum vectors_mode)3));
}

static int reencode(const char *key, const uint8_t *received, size_t length, uint8_t *bytes)
{
\tif (strcmp(key, "sample") == 0) {
\t\tstruct vectors_sample sample;
\t\tconst int error = vectors_sample_decode(received, length, &sample);
\t\treturn error != 0 ? error : vectors_sample_encode(bytes, &sample);
\t}
\tif (strcmp(key, "level") == 0) {
\t\tint16_t level;
\t\tconst int error = vectors_level_decode(received, length, &level);
\t\treturn error != 0 ? error : vectors_level_encode(bytes, level);
\t}
\tif (strcmp(key, "status") == 0) {
\t\tuint16_t status;
\t\tconst int error = vectors_status_decode(received, length, &status);
\t\treturn error != 0 ? error : vectors_status_encode(bytes, status);
\t}
\tif (strcmp(key, "thresholds") == 0) {
\t\tint16_t thresholds[VECTORS_THRESHOLDS_LENGTH];
\t\tconst int error = vectors_thresholds_decode(received, length, thresholds);
\t\treturn error != 0 ? error : vectors_thresholds_encode(bytes, thresholds);
\t}
\tif (strcmp(key, "schedule") == 0) {
\t\tuint8_t schedule[VECTORS_SCHEDULE_MAX_LENGTH];
\t\tsize_t count;
\t\tconst int error = vectors_schedule_decode(received, length, schedule, &count);
\t\treturn error != 0 ? error : vectors_schedule_encode(bytes, schedule, count);
\t}
\tif (strcmp(key, "label") == 0) {
\t\tchar label[VECTORS_LABEL_MAX_LENGTH + 1];
\t\tconst int error = vectors_label_decode(received, length, label);
\t\treturn error != 0 ? error : vectors_label_encode(bytes, label);
\t}
\tenum vectors_mode mode;
\tconst int error = vectors_mode_decode(received, length, &mode);
\treturn error != 0 ? error : vectors_mode_encode(bytes, mode);
}

int main(int argc, char **argv)
{
\tif (argc < 2) {
\t\tencode_vectors();
\t\treturn 0;
\t}
\tuint8_t received[MAX_BYTES];
\tsize_t length = 0;
\tfor (int index = 2; index < argc; index++) {
\t\treceived[length++] = (uint8_t)atoi(argv[index]);
\t}
\tuint8_t bytes[MAX_BYTES];
\tconst int encoded = reencode(argv[1], received, length, bytes);
\tif (encoded < 0) {
\t\treturn 1;
\t}
\tprint_bytes(argv[1], bytes, encoded);
\treturn 0;
}
`;

const WIRE_VECTORS = [
  {
    key: "sample",
    appValue: { x: -1.234, moving: true, gain: 1.5, count: 70_000 },
  },
  { key: "level", appValue: -12.34 },
  {
    key: "status",
    appValue: {
      charging: true,
      lowBattery: false,
      fault: false,
      doorOpen: false,
      lidOpen: false,
      tamper: false,
      overheat: false,
      underheat: false,
      serviceDue: true,
    },
  },
  { key: "thresholds", appValue: [-40, 0, 85] },
  { key: "schedule", appValue: [0, 50, 100] },
  { key: "label", appValue: "fyrmira" },
  { key: "mode", appValue: "boost" },
];
const GAIN_OFFSET = 3;
const ELEVEN_AS_F32 = [0x00, 0x00, 0x30, 0x41];
const UNNAMED_FLAG = [0x00, 0x02];

let vectorProgram: Promise<string> | undefined;

async function compileVectorProgram() {
  const folder = await mkdtemp(join(tmpdir(), "fyrmira-vectors-"));
  const [header] = compileSchema(VECTOR_SCHEMA, "schema/vectors.yaml").files;
  const programPath = join(folder, "vectors.c");
  const executablePath = join(folder, "vectors");
  await writeFile(join(folder, header.path), header.contents);
  await writeFile(programPath, VECTOR_PROGRAM);
  execFileSync("cc", [
    "-std=c11",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-pedantic",
    "-o",
    executablePath,
    programPath,
  ]);
  return executablePath;
}

function parseVectorLines(output: string) {
  return new Map(
    output
      .trim()
      .split("\n")
      .map((line) => {
        const [key, ...bytes] = line.split(" ");
        return [key, bytes.map(Number)];
      })
  );
}

async function runVectorProgram(programArguments: string[] = []) {
  vectorProgram ??= compileVectorProgram();
  const output = execFileSync(await vectorProgram, programArguments, {
    encoding: "utf8",
  });
  return parseVectorLines(output);
}

async function encodeWithFirmware(key: string) {
  return (await runVectorProgram()).get(key) ?? [];
}

async function reencodeWithFirmware(key: string, bytes: number[]) {
  const output = await runVectorProgram([key, ...bytes.map(String)]);
  return output.get(key) ?? [];
}

async function loadVectorClient(notifiedBytes: number[] = []) {
  const client = compileSchema(VECTOR_SCHEMA, "schema/vectors.yaml").files.find(
    (file) => file.language === "typescript"
  );
  const { createVectors } = await importClient(
    client?.contents ?? "",
    "vectors"
  );
  const writes: RecordedWrite[] = [];
  return {
    vectors: createVectors(createRecordingTransport(notifiedBytes, writes)),
    writes,
  };
}

async function writeWithClient(key: string, appValue: unknown) {
  const { vectors, writes } = await loadVectorClient();
  await vectors[key].write(appValue);
  return writes[0].value;
}

for (const { key, appValue } of WIRE_VECTORS) {
  test(`the client writes ${key} as the bytes the firmware encodes`, async () => {
    assert.deepEqual(
      await writeWithClient(key, appValue),
      await encodeWithFirmware(key)
    );
  });

  test(`the firmware decodes the client's ${key} and encodes the same bytes`, async () => {
    const clientBytes = await writeWithClient(key, appValue);
    assert.deepEqual(await reencodeWithFirmware(key, clientBytes), clientBytes);
  });

  test(`the client reads the ${key} the firmware encodes`, async () => {
    const { vectors } = await loadVectorClient(await encodeWithFirmware(key));
    assert.deepEqual(await vectors[key].read(), appValue);
  });
}

test("the client decodes a series the firmware encodes", async () => {
  const { vectors } = await loadVectorClient(
    await encodeWithFirmware("samples")
  );
  const series = await new Promise((resolve) =>
    vectors.samples.subscribe(resolve)
  );
  assert.deepEqual(series, { sequence: 7, samples: [21, -0.5] });
});

const EINVAL = 22;

for (const key of [
  "sample",
  "level",
  "status",
  "thresholds",
  "schedule",
  "mode",
]) {
  test(`the firmware refuses to encode a ${key} outside the schema`, async () => {
    assert.deepEqual(await encodeWithFirmware(`refused_${key}`), [-EINVAL]);
  });
}

test("the firmware refuses a struct field above its max", async () => {
  const bytes = await encodeWithFirmware("sample");
  bytes.splice(GAIN_OFFSET, ELEVEN_AS_F32.length, ...ELEVEN_AS_F32);
  await assert.rejects(reencodeWithFirmware("sample", bytes));
});

test("the firmware refuses a flag bit that has no name", async () => {
  await assert.rejects(reencodeWithFirmware("status", UNNAMED_FLAG));
});

test("the client refuses an array of the wrong length", async () => {
  const { vectors } = await loadVectorClient();
  assert.throws(
    () => vectors.thresholds.write([1, 2]),
    /thresholds needs 3 values, got 2/u
  );
});

const SERVICES_SCHEMA = `${SENSOR_SCHEMA}interval: { type: u16, unit: "ms", min: 100, max: 60000, access: [read, write], service: settings }
services: { settings: { uuid: "6E400001-B5A3-F393-E0A9-E50E24DCCA9E" } }
`;

test("the client finds a characteristic in the service it names", async () => {
  const { createSensor } = await importClient(
    readSensorFile("typescript", SERVICES_SCHEMA),
    "sensor"
  );
  const writes: RecordedWrite[] = [];
  await createSensor(createRecordingTransport([], writes)).interval.write(200);
  assert.equal(writes[0].serviceUuid, "6e400001-b5a3-f393-e0a9-e50e24dcca9e");
});

test("a service of your own gets its own GATT table in Zephyr", () => {
  assert.match(
    readSensorFileEndingWith("_zephyr.c", SERVICES_SCHEMA),
    /^BT_GATT_SERVICE_DEFINE\(sensor_settings_service,$/mu
  );
});

test("a SIG service named in service: is refused", () => {
  assert.match(
    firstSensorProblemOf(
      "level: { type: u8, access: [read], service: battery }"
    ).message,
    /the name of a SIG service/u
  );
});

test("a service with no characteristics is refused", () => {
  assert.match(
    firstSensorProblemOf(
      `${SENSOR_SCHEMA}services: { spare: { uuid: "6E400001-B5A3-F393-E0A9-E50E24DCCA9E" } }\n`
    ).message,
    /The spare service has no characteristics/u
  );
});

test("an array needs length or max_length", () => {
  assert.match(
    firstSensorProblemOf("levels: { type: array, items: u8, access: [read] }")
      .message,
    /levels needs length for a fixed number of items or max_length/u
  );
});

test("a series the app can write is refused", () => {
  assert.match(
    firstSensorProblemOf(
      "trace: { type: series, items: i16, max_length: 8, interval: 10, access: [write] }"
    ).message,
    /trace is a series the device sends, so its access must be read, notify, or indicate/u
  );
});

test("a description becomes a user description descriptor in Zephyr", () => {
  const source = `${SENSOR_SCHEMA.replace("access: [read, write] }", 'access: [read, write], description: "Power mode" }')}`;
  assert.match(
    readSensorFileEndingWith("_zephyr.c", source),
    /^\tBT_GATT_CUD\("Power mode", BT_GATT_PERM_READ\),$/mu
  );
});

test("a description becomes a user description descriptor in NimBLE", () => {
  const source = `${SENSOR_SCHEMA.replace("access: [read, write] }", 'access: [read, write], description: "Power mode" }')}`;
  assert.match(
    readSensorFileEndingWith("_nimble.c", source),
    /BLE_UUID16_DECLARE\(0x2901\).*\(void \*\)"Power mode"/u
  );
});

test("a quote in a description is escaped in the C string", () => {
  const source = `${SENSOR_SCHEMA.replace("access: [read, write] }", "access: [read, write], description: 'Say \"hi\"' }")}`;
  assert.match(
    readSensorFileEndingWith("_zephyr.c", source),
    /BT_GATT_CUD\("Say \\"hi\\"", /u
  );
});

test("a number in a SIG unit gets a presentation format with that unit", () => {
  assert.match(
    readSensorFileEndingWith("_zephyr.c", SERVICES_SCHEMA),
    /\.unit = 0x2703,/u
  );
});

test("Zephyr notifies a value through its value attribute", () => {
  assert.match(
    readSensorFileEndingWith("_zephyr.c"),
    /bt_gatt_notify\(NULL, &sensor_service\.attrs\[2\], /u
  );
});

test("Zephyr indicates a value after descriptors through its value attribute", () => {
  assert.match(
    readSensorFileEndingWith("_zephyr.c"),
    /\.attr = &sensor_service\.attrs\[12\],/u
  );
});

test("Zephyr refuses a write at an offset", () => {
  assert.match(
    readSensorFileEndingWith("_zephyr.c"),
    /BT_GATT_ERR\(BT_ATT_ERR_INVALID_OFFSET\)/u
  );
});

test("NimBLE registers the device's services", () => {
  assert.match(
    readSensorFileEndingWith("_nimble.c"),
    /ble_gatts_add_svcs\(sensor_services\)/u
  );
});

test("the client reads a SIG wind speed in metres per second", async () => {
  const { createSensor } = await importClient(
    readSensorFile(
      "typescript",
      "wind: { standard: true_wind_speed, access: [read] }"
    ),
    "sensor"
  );
  const sensor = createSensor(createRecordingTransport([0xe8, 0x03], []));
  assert.equal(await sensor.wind.read(), 10);
});

test("the client reads the SIG's not-known humidity as undefined", async () => {
  const { createSensor } = await importClient(
    readSensorFile(
      "typescript",
      "humidity: { standard: humidity, access: [read] }"
    ),
    "sensor"
  );
  const sensor = createSensor(createRecordingTransport([0xff, 0xff], []));
  assert.equal(await sensor.humidity.read(), undefined);
});

test("a writable number without limits carries a warning", () => {
  const { warnings } = compileSensor("level: { type: u8, access: [write] }");
  assert.match(warnings[0].message, /level has no min or max/u);
});

test("a value that looks like a SIG characteristic carries a warning", () => {
  const { warnings } = compileSensor(
    'room_temperature: { type: i16, scale: 0.01, unit: "°C", access: [read] }'
  );
  assert.match(warnings[0].message, /use standard: temperature/u);
});

test("a readable string made longer is a breaking change", () => {
  const longer = SENSOR_SCHEMA.replace("max: 16", "max: 32");
  assert.equal(findSensorChanges(longer)[0].isBreaking, true);
});

test("a write-only secret made longer is a compatible change", () => {
  const longer = SENSOR_SCHEMA.replace("max: 64", "max: 128");
  assert.equal(findSensorChanges(longer)[0].isBreaking, false);
});

test("a characteristic moved to another service is a breaking change", () => {
  const moved = SENSOR_SCHEMA.replace(
    "access: [read, write] }",
    "access: [read, write], service: settings }"
  );
  assert.equal(findSensorChanges(moved)[0].isBreaking, true);
});

test("a narrower range on a writable struct field is a breaking change", () => {
  const shipped =
    "gain: { type: struct, fields: { left: { type: i8, min: -10, max: 10 } }, access: [write] }";
  const narrower = shipped.replace("max: 10", "max: 5");
  assert.equal(
    findSchemaChanges(shipped, narrower, "schema/sensor.yaml").changes[0]
      .isBreaking,
    true
  );
});

test("a new flag bit is a compatible change", () => {
  const shipped = "status: { type: flags, bits: [charging], access: [read] }";
  const extended = shipped.replace("[charging]", "[charging, fault]");
  assert.equal(
    findSchemaChanges(shipped, extended, "schema/sensor.yaml").changes[0]
      .isBreaking,
    false
  );
});

test("a series sampled at a new interval is a breaking change", () => {
  const shipped =
    "trace: { type: series, items: i16, max_length: 8, interval: 10, access: [notify] }";
  const slower = shipped.replace("interval: 10", "interval: 20");
  assert.equal(
    findSchemaChanges(shipped, slower, "schema/sensor.yaml").changes[0]
      .isBreaking,
    true
  );
});

const SENSING_SCHEMA = `outdoor: { standard: temperature, access: [read, notify], measurement: { application: outdoor, sampling: instantaneous, uncertainty: 1.5 } }
indoor: { standard: temperature, access: [read], measurement: { application: indoor, sampling: arithmetic_mean, period: 60 } }
`;

function compileSensing(source = SENSING_SCHEMA) {
  return compileSchema(source, "schema/sensing.yaml");
}

function readSensingFileEndingWith(suffix: string, source = SENSING_SCHEMA) {
  return (
    compileSensing(source).files.find((file) => file.path.endsWith(suffix))
      ?.contents ?? ""
  );
}

test("a SIG sensing value repeats when each has its own measurement", () => {
  assert.deepEqual(compileSensing().problems, []);
});

test("a repeated SIG sensing value without a measurement is refused", () => {
  const source = `${SENSING_SCHEMA}attic: { standard: temperature, access: [read] }`;
  assert.match(
    compileSensing(source).problems[0].message,
    /attic needs a measurement that tells them apart/u
  );
});

test("a missing measurement is suggested with an application not yet used", () => {
  const source = `${SENSING_SCHEMA}attic: { standard: temperature, access: [read] }`;
  assert.match(
    compileSensing(source).problems[0].message,
    /such as measurement: \{ application: air \}/u
  );
});

test("a repeated SIG sensing value with the same measurement is refused", () => {
  const source = `${SENSING_SCHEMA}porch: { standard: temperature, access: [read], measurement: { application: outdoor, sampling: instantaneous, uncertainty: 1.5 } }`;
  assert.match(
    compileSensing(source).problems[0].message,
    /porch has the same measurement as outdoor/u
  );
});

test("a measurement on a SIG value outside Environmental Sensing is refused", () => {
  assert.match(
    compileSensing(
      "battery: { standard: battery_level, access: [read], measurement: { application: main } }"
    ).problems[0].message,
    /only Environmental Sensing characteristics take a measurement/u
  );
});

test("the ES Measurement descriptor carries the measurement's codes", () => {
  assert.match(
    readSensingFileEndingWith("_zephyr.c"),
    /sensing_outdoor_measurement_bytes\[\] = \{ 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x13, 0x03 \};/u
  );
});

test("the header gives the uncertainty as a percent of the value", () => {
  assert.match(
    readSensingFileEndingWith(".h"),
    /measures outdoor, instantaneous, ±1\.5 % of the value/u
  );
});

test("a notified sensing value gets an ES Trigger Setting descriptor in Zephyr", () => {
  assert.match(
    readSensingFileEndingWith("_zephyr.c"),
    /BT_GATT_DESCRIPTOR\(BT_UUID_DECLARE_16\(0x290D\), BT_GATT_PERM_READ, sensing_read_descriptor, NULL, \(void \*\)&sensing_outdoor_trigger_setting\)/u
  );
});

test("a sensing value that is only read has no ES Trigger Setting descriptor", () => {
  assert.doesNotMatch(
    readSensingFileEndingWith("_zephyr.c"),
    /sensing_indoor_trigger_setting/u
  );
});

test("Zephyr skips a sensing notification that repeats the last value", () => {
  assert.match(
    readSensingFileEndingWith("_zephyr.c"),
    /if \(!sensing_store_value\(&sensing_outdoor_value, bytes, \(uint16_t\)length\)\) \{\n\t\treturn 0;\n\t\}\n\treturn bt_gatt_notify/u
  );
});

test("NimBLE skips a sensing notification that repeats the last value", () => {
  assert.match(
    readSensingFileEndingWith("_nimble.c"),
    /if \(!sensing_store_value\(&sensing_outdoor_value, bytes, \(uint16_t\)length\)\) \{\n\t\treturn 0;\n\t\}\n\tble_gatts_chr_updated/u
  );
});

test("NimBLE carries the ES Measurement descriptor", () => {
  assert.match(
    readSensingFileEndingWith("_nimble.c"),
    /BLE_UUID16_DECLARE\(0x290C\), .*\.arg = \(void \*\)&sensing_indoor_measurement/u
  );
});

test("the client addresses a repeated characteristic by its instance", async () => {
  const { SENSING_CHARACTERISTICS } = await importClient(
    readSensingFileEndingWith(".ts"),
    "sensing"
  );
  assert.equal(SENSING_CHARACTERISTICS.indoor.instance, 1);
});

test("swapping two instances of a SIG characteristic is a breaking change", () => {
  const swapped = SENSING_SCHEMA.split("\n").reverse().join("\n");
  const { changes } = findSchemaChanges(
    SENSING_SCHEMA,
    swapped,
    "schema/sensing.yaml"
  );
  assert.ok(changes.some((change) => change.isBreaking));
});

test("a changed measurement is a breaking change", () => {
  const moved = SENSING_SCHEMA.replace(
    "application: indoor",
    "application: inside"
  );
  const { changes } = findSchemaChanges(
    SENSING_SCHEMA,
    moved,
    "schema/sensing.yaml"
  );
  assert.match(changes[0].message, /indoor measured indoor, arithmetic mean/u);
});

const HEALTH_SCHEMA = `tx_power: { standard: tx_power_level, access: [read] }
alert: { standard: immediate_alert_level, access: [write_without_response] }
link_loss: { standard: link_loss_alert_level, access: [read, write] }
pulse: { standard: heart_rate_measurement, access: [notify] }
sensor_location: { standard: body_sensor_location, access: [read] }
body_temperature: { standard: temperature_measurement, access: [indicate] }
temperature_kind: { standard: temperature_type, access: [read] }
measurement_period: { standard: measurement_interval, access: [read, indicate] }
room_temperature: { standard: temperature, access: [read] }
reset: { type: command, access: [write] }
pin: { type: secret, max: 8, access: [write] }
`;

function compileHealth() {
  return compileSchema(HEALTH_SCHEMA, "schema/health.yaml");
}

function readHealthFile(language: GeneratedFile["language"]) {
  return (
    compileHealth().files.find((file) => file.language === language)
      ?.contents ?? ""
  );
}

async function loadHealthClient(notifiedBytes: number[] = []) {
  const { createHealth } = await importClient(
    readHealthFile("typescript"),
    "health"
  );
  return createHealth(createRecordingTransport(notifiedBytes, []));
}

// Prints the bytes each encoder writes, or its error code
const HEALTH_PROGRAM = `#include <stdio.h>
#include "health.h"

static void print_bytes(const uint8_t *bytes, int length)
{
\tfor (int index = 0; index < length; index++) {
\t\tprintf("%d ", bytes[index]);
\t}
\tprintf("\\n");
}

int main(void)
{
\tuint8_t bytes[HEALTH_BODY_TEMPERATURE_MAX_BYTES];
\tprint_bytes(bytes, health_body_temperature_encode(bytes, 3650));
\tprint_bytes(bytes, health_pulse_encode(bytes, 72));
\tprintf("%d\\n", health_body_temperature_encode(bytes, HEALTH_BODY_TEMPERATURE_MAX + 1));
\tprint_bytes(bytes, health_pulse_encode(bytes, 300));
\tprint_bytes(bytes, health_room_temperature_encode(bytes, HEALTH_ROOM_TEMPERATURE_UNKNOWN));
\tprintf("%d\\n", health_temperature_kind_encode(bytes, (enum health_temperature_kind)0));
\treturn 0;
}
`;

let healthOutput: Promise<string[]> | undefined;

async function runHealthProgram() {
  const folder = await mkdtemp(join(tmpdir(), "fyrmira-health-"));
  const [header] = compileHealth().files;
  const programPath = join(folder, "health.c");
  const executablePath = join(folder, "health");
  await writeFile(join(folder, header.path), header.contents);
  await writeFile(programPath, HEALTH_PROGRAM);
  execFileSync("cc", [
    "-std=c11",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-pedantic",
    "-o",
    executablePath,
    programPath,
  ]);
  return execFileSync(executablePath, { encoding: "utf8" }).trim().split("\n");
}

async function readHealthLine(index: number) {
  healthOutput ??= runHealthProgram();
  return (await healthOutput)[index];
}

async function readFirmwareBytes(index: number) {
  return (await readHealthLine(index)).trim().split(" ").map(Number);
}

test("the SIG services beyond battery, device information and sensing compile", () => {
  assert.deepEqual(compileHealth().problems, []);
});

test("the firmware sends a body temperature as flags then a medfloat32", async () => {
  assert.deepEqual(await readFirmwareBytes(0), [0x00, 0x42, 0x0e, 0x00, 0xfe]);
});

test("the client reads the body temperature the firmware indicates", async () => {
  const health = await loadHealthClient(await readFirmwareBytes(0));
  const celsius = await new Promise((resolve) =>
    health.bodyTemperature.subscribe(resolve)
  );
  assert.equal(celsius, 36.5);
});

test("the firmware refuses a body temperature beyond a medfloat32 mantissa", async () => {
  assert.equal(await readHealthLine(2), "-22");
});

test("the client reads a medfloat32 NaN as undefined", async () => {
  const health = await loadHealthClient([0x00, 0xff, 0xff, 0x7f, 0x00]);
  const celsius = await new Promise((resolve) =>
    health.bodyTemperature.subscribe(resolve)
  );
  assert.equal(celsius, undefined);
});

test("the client reads the heart rate the firmware notifies after its flags", async () => {
  const health = await loadHealthClient(await readFirmwareBytes(1));
  const bpm = await new Promise((resolve) => health.pulse.subscribe(resolve));
  assert.equal(bpm, 72);
});

test("the firmware sends a heart rate above 255 bpm in the 16-bit form", async () => {
  assert.deepEqual(await readFirmwareBytes(3), [0x01, 0x2c, 0x01]);
});

test("the client reads a heart rate the firmware sends in the 16-bit form", async () => {
  const health = await loadHealthClient(await readFirmwareBytes(3));
  const bpm = await new Promise((resolve) => health.pulse.subscribe(resolve));
  assert.equal(bpm, 300);
});

test("the firmware encodes the SIG's not-known temperature despite its minimum", async () => {
  assert.deepEqual(await readFirmwareBytes(4), [0x00, 0x80]);
});

test("the firmware refuses a SIG enum code below the SIG's first", async () => {
  assert.equal(await readHealthLine(5), "-22");
});

function readHealthFileEndingWith(suffix: string) {
  return (
    compileHealth().files.find((file) => file.path.endsWith(suffix))
      ?.contents ?? ""
  );
}

test("Zephyr refuses a command write other than the run byte", () => {
  assert.match(
    readHealthFileEndingWith("_zephyr.c"),
    /if \(\*\(const uint8_t \*\)buf != HEALTH_RUN_COMMAND\) \{\n\t\treturn BT_GATT_ERR\(BT_ATT_ERR_VALUE_NOT_ALLOWED\);/u
  );
});

test("Zephyr refuses a command write that is not one byte", () => {
  assert.match(
    readHealthFileEndingWith("_zephyr.c"),
    /if \(len != 1\) \{\n\t\treturn BT_GATT_ERR\(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN\);/u
  );
});

test("NimBLE refuses a command write other than the run byte", () => {
  assert.match(
    readHealthFileEndingWith("_nimble.c"),
    /if \(command != HEALTH_RUN_COMMAND\) \{\n\t\treturn BLE_ATT_ERR_VALUE_NOT_ALLOWED;/u
  );
});

test("Zephyr clears a secret once its callback returns", () => {
  assert.match(
    readHealthFileEndingWith("_zephyr.c"),
    /health_on_pin_write\(pin\);\n\thealth_clear_secret\(pin, sizeof pin\);/u
  );
});

test("NimBLE clears its copy of a secret's bytes after decoding", () => {
  assert.match(
    readHealthFileEndingWith("_nimble.c"),
    /health_pin_decode\(bytes, length, pin\);\n\thealth_clear_secret\(bytes, sizeof bytes\);/u
  );
});

test("a SIG value with a not-known value starts set to it", () => {
  assert.match(
    readHealthFileEndingWith("_zephyr.c"),
    /health_room_temperature_value = \{\n\t\.bytes = health_room_temperature_bytes,\n\t\.length = HEALTH_ROOM_TEMPERATURE_MAX_BYTES,\n\t\.is_set = true,\n\};/u
  );
});

test("a value without a not-known value starts unset", () => {
  assert.match(
    readHealthFileEndingWith("_zephyr.c"),
    /health_sensor_location_value = \{\n\t\.bytes = health_sensor_location_bytes,\n\};/u
  );
});

test("Zephyr answers a read of an unset value with Unlikely Error", () => {
  assert.match(
    readHealthFileEndingWith("_zephyr.c"),
    /value->is_set \? bt_gatt_attr_read\([^)]+\) : BT_GATT_ERR\(BT_ATT_ERR_UNLIKELY\)/u
  );
});

test("NimBLE answers a read of an unset value with Unlikely Error", () => {
  assert.match(
    readHealthFileEndingWith("_nimble.c"),
    /if \(!is_set\) \{\n\t\treturn BLE_ATT_ERR_UNLIKELY;/u
  );
});

test("a SIG enum that starts above 0 keeps the SIG's codes in C", () => {
  assert.match(
    readHealthFile("c"),
    /^\tHEALTH_TEMPERATURE_KIND_ARMPIT = 1,$/mu
  );
});

test("the client reads a SIG enum that starts above 0 by its code", async () => {
  const health = await loadHealthClient([1]);
  assert.equal(await health.temperatureKind.read(), "armpit");
});

test("a SIG characteristic without the access its service requires is refused", () => {
  assert.match(
    compileSensing(
      "link_loss: { standard: link_loss_alert_level, access: [read] }"
    ).problems[0].message,
    /which needs write; add it to its access/u
  );
});

test("Alert Level in two services is not a repeat", () => {
  assert.equal(
    compileHealth()
      .files.find((file) => file.language === "typescript")
      ?.contents.match(/characteristicUuid: '00002a06-[^']+', instance: 0/gu)
      ?.length,
    2
  );
});

const VAULT_SCHEMA = `wipe: { type: command, access: [write], security: encrypted, confirm: true }
`;

function compileVault(source = VAULT_SCHEMA) {
  return compileSchema(source, "schema/vault.yaml");
}

function readVaultFileEndingWith(suffix: string) {
  return (
    compileVault().files.find((file) => file.path.endsWith(suffix))?.contents ??
    ""
  );
}

test("a confirmed command compiles without problems", () => {
  assert.deepEqual(compileVault().problems, []);
});

test("confirm takes only true or false", () => {
  assert.match(
    compileVault(VAULT_SCHEMA.replace("confirm: true", "confirm: yes"))
      .problems[0]?.message ?? "",
    /wipe needs confirm: true or confirm: false/u
  );
});

test("confirming a shipped command is a breaking change", () => {
  const shipped = "wipe: { type: command, access: [write] }";
  const confirmed = shipped.replace("[write]", "[write], confirm: true");
  assert.equal(
    findSchemaChanges(shipped, confirmed, "schema/vault.yaml").changes[0]
      .isBreaking,
    true
  );
});

test("the header gives the challenge length", () => {
  assert.match(
    readVaultFileEndingWith(".h"),
    /#define VAULT_CHALLENGE_BYTES 8\n/u
  );
});

test("Zephyr lets a confirmed command be read for its challenge", () => {
  assert.match(
    readVaultFileEndingWith(".h"),
    /#define VAULT_WIPE_ZEPHYR_PROPERTIES \(BT_GATT_CHRC_READ \| BT_GATT_CHRC_WRITE\)/u
  );
});

test("NimBLE lets a confirmed command be read over an encrypted link", () => {
  assert.match(
    readVaultFileEndingWith(".h"),
    /VAULT_WIPE_NIMBLE_FLAGS \(BLE_GATT_CHR_F_READ \| BLE_GATT_CHR_F_WRITE \| BLE_GATT_CHR_F_READ_ENC/u
  );
});

test("Zephyr draws each challenge from the Bluetooth random source", () => {
  assert.match(
    readVaultFileEndingWith("_zephyr.c"),
    /if \(bt_rand\(vault_wipe_challenge, sizeof vault_wipe_challenge\) != 0\)/u
  );
});

test("Zephyr uses up the challenge on every write", () => {
  assert.match(
    readVaultFileEndingWith("_zephyr.c"),
    /const bool is_confirmed = vault_wipe_is_challenge_issued && is_length_right && memcmp\(buf, vault_wipe_challenge, VAULT_CHALLENGE_BYTES\) == 0;\n\tvault_wipe_is_challenge_issued = false;/u
  );
});

test("NimBLE draws each challenge from the ESP32's random source", () => {
  assert.match(
    readVaultFileEndingWith("_nimble.c"),
    /esp_fill_random\(vault_wipe_challenge, sizeof vault_wipe_challenge\);/u
  );
});

test("NimBLE refuses a confirmed command without its challenge", () => {
  assert.match(
    readVaultFileEndingWith("_nimble.c"),
    /if \(!is_confirmed\) \{\n\t\treturn BLE_ATT_ERR_VALUE_NOT_ALLOWED;\n\t\}\n\tvault_on_wipe\(\);/u
  );
});

test("the client writes back the challenge it reads for a confirmed command", async () => {
  const { createVault } = await importClient(
    readVaultFileEndingWith(".ts"),
    "vault"
  );
  const writes: RecordedWrite[] = [];
  const challenge = [1, 2, 3, 4, 5, 6, 7, 8];
  await createVault(createRecordingTransport(challenge, writes)).wipe();
  assert.deepEqual(writes[0].value, challenge);
});
