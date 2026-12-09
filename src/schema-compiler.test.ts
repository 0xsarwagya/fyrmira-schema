import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { compileSchema, formatDeviceName, type GeneratedFile } from './index.ts'

const THERMO_SCHEMA = `battery: { type: u8, unit: "%", access: [read, notify] }
temp: { type: i16, scale: 0.01, unit: "°C", access: [notify] }
interval: { type: u16, unit: "ms", min: 100, access: [read, write] }
led: { type: bool, access: [write] }
wifi_ssid: { type: string, max: 32, access: [write] }
factory_reset: { type: command, access: [write] }
`

function compileThermo(source = THERMO_SCHEMA) {
  return compileSchema(source, 'schema/thermo.yaml')
}

function readGeneratedFile(language: GeneratedFile['language'], source = THERMO_SCHEMA) {
  return compileThermo(source).files.find((file) => file.language === language)?.contents ?? ''
}

function firstProblemOf(source: string) {
  return compileThermo(source).problems[0]
}

type RecordedWrite = { characteristicUuid: string; value: number[] }

async function loadThermoClient(notifiedBytes: number[] = []) {
  const folder = await mkdtemp(join(tmpdir(), 'fyrmira-client-'))
  const clientPath = join(folder, 'thermo.ts')
  await writeFile(clientPath, readGeneratedFile('typescript'))
  const { createThermo } = await import(pathToFileURL(clientPath).href)
  const writes: RecordedWrite[] = []
  const transport = {
    read: async () => new DataView(new Uint8Array(notifiedBytes).buffer),
    write: async (characteristicUuid: string, value: Uint8Array) => {
      writes.push({ characteristicUuid, value: [...value] })
    },
    subscribe: async (_characteristicUuid: string, listener: (value: DataView) => void) => {
      listener(new DataView(new Uint8Array(notifiedBytes).buffer))
      return () => {}
    },
  }
  return { thermo: createThermo(transport), writes }
}

test('the example schema compiles without problems', () => {
  assert.deepEqual(compileThermo().problems, [])
})

test('the device is named after the schema file', () => {
  assert.equal(formatDeviceName('schema/My-Sensor 2.yaml'), 'my_sensor_2')
})

test('a notified value gets a notify function', () => {
  assert.match(readGeneratedFile('c'), /^int thermo_battery_notify\(uint8_t percent\);$/m)
})

test('a written value gets a write callback', () => {
  assert.match(readGeneratedFile('c'), /^void thermo_on_interval_write\(uint16_t ms\);$/m)
})

test('a scaled value reaches the firmware in its raw unit', () => {
  assert.match(readGeneratedFile('c'), /^int thermo_temp_notify\(int16_t centi_celsius\);$/m)
})

test('a command gets a callback with no value', () => {
  assert.match(readGeneratedFile('c'), /^void thermo_on_factory_reset\(void\);$/m)
})

test('the docs list every characteristic', () => {
  assert.equal(readGeneratedFile('markdown').match(/^\| `[a-z_]+` \|/gm)?.length, 6)
})

test('UUIDs stay the same when characteristics are reordered', () => {
  const reordered = THERMO_SCHEMA.split('\n').reverse().join('\n')
  assert.match(readGeneratedFile('c', reordered), /THERMO_LED_UUID "69df8da5-/)
})

test('the client writes a number little-endian', async () => {
  const { thermo, writes } = await loadThermoClient()
  await thermo.interval.write(500)
  assert.deepEqual(writes[0].value, [0xf4, 0x01])
})

test('the client scales a notified value into its unit', async () => {
  const { thermo } = await loadThermoClient([0x56, 0x08])
  const celsius = await new Promise((resolve) => thermo.temp.subscribe(resolve))
  assert.equal(celsius, 21.34)
})

test('the client refuses a value below the schema minimum', async () => {
  const { thermo } = await loadThermoClient()
  assert.throws(() => thermo.interval.write(99), RangeError)
})

test('the client refuses text longer than the schema allows', async () => {
  const { thermo } = await loadThermoClient()
  assert.throws(() => thermo.wifiSsid.write('x'.repeat(33)), RangeError)
})

test('an unknown type is reported on its line', () => {
  assert.equal(firstProblemOf('battery: { type: u8, access: [read] }\ntemp: { type: u9, access: [notify] }').line, 2)
})

test('broken YAML is reported on its line', () => {
  assert.equal(firstProblemOf('battery: { type: u8, access: [read] }\ntemp: { type: i16, access: [notify]').line, 2)
})

test('a secret that can be read back is refused', () => {
  assert.match(firstProblemOf('wifi_key: { type: secret, max: 64, access: [read, write] }').message, /must be \[write\]/)
})

test('a string without a maximum length is refused', () => {
  assert.match(firstProblemOf('serial: { type: string, access: [read] }').message, /needs max/)
})

test('a range the type cannot hold is refused', () => {
  assert.match(firstProblemOf('battery: { type: u8, max: 300, access: [read] }').message, /holds only 0 to 255/)
})
