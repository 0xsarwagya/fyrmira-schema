import type { Characteristic, ScaledNumber } from "./value-types.ts";

// Fyrmira's base UUID; the first 32 bits come from the name, so reordering the schema keeps every UUID
const UUID_TAIL = "6b1d-4c8e-9f2a-3e7d5c1b0a94";

const UNIT_WORDS = new Map<string, string>(
  Object.entries({
    "%": "percent",
    "%RH": "percent",
    "°C": "celsius",
    "°F": "fahrenheit",
    "°": "degrees",
    K: "kelvin",
    ms: "ms",
    s: "seconds",
    min: "minutes",
    h: "hours",
    V: "volts",
    mV: "millivolts",
    A: "amps",
    mA: "milliamps",
    W: "watts",
    mW: "milliwatts",
    Hz: "hertz",
    dBm: "dbm",
    Pa: "pascals",
    hPa: "hectopascals",
    lx: "lux",
    m: "metres",
    mm: "millimetres",
    g: "grams",
    kg: "kilograms",
    bpm: "bpm",
    rpm: "rpm",
    ppm: "ppm",
    "m/s": "metres_per_second",
    "W/m²": "watts_per_square_metre",
  })
);

const SCALE_PREFIXES = new Map([
  [0.1, "deci"],
  [0.01, "centi"],
  [0.001, "milli"],
]);

const RESERVED_WORDS = new Set([
  "auto",
  "await",
  "bool",
  "break",
  "case",
  "catch",
  "char",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "double",
  "else",
  "enum",
  "export",
  "extends",
  "extern",
  "false",
  "finally",
  "float",
  "for",
  "function",
  "goto",
  "if",
  "import",
  "in",
  "inline",
  "instanceof",
  "int",
  "let",
  "long",
  "new",
  "null",
  "register",
  "restrict",
  "return",
  "short",
  "signed",
  "sizeof",
  "static",
  "struct",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "union",
  "unsigned",
  "var",
  "void",
  "volatile",
  "while",
  "with",
  "yield",
]);

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const PATH_SEPARATOR_PATTERN = /[\\/]/u;
const YAML_EXTENSION_PATTERN = /\.ya?ml$/iu;
const NON_NAME_CHARACTERS_PATTERN = /[^a-z0-9]+/gu;
const UNTRIMMED_NAME_EDGES_PATTERN = /^[^a-z]+|_+$/gu;
const SNAKE_CASE_JOIN_PATTERN = /_+(?<letter>[a-z0-9])/gu;
const STARTS_WITH_LETTER_PATTERN = /^[a-z]/u;

function hashFnv1a(text: string) {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of new TextEncoder().encode(text)) {
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a is defined by XOR and 32-bit multiplication
    hash ^= byte;
    // biome-ignore lint/suspicious/noBitwiseOperators: keeps the product an unsigned 32-bit number
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash;
}

export function formatUuid(seed: string) {
  return `${hashFnv1a(seed).toString(16).padStart(8, "0")}-${UUID_TAIL}`;
}

export function findFileName(filePath: string) {
  return filePath.split(PATH_SEPARATOR_PATTERN).at(-1) ?? filePath;
}

export function formatDeviceName(schemaPath: string) {
  const baseName = findFileName(schemaPath).replace(YAML_EXTENSION_PATTERN, "");
  const snakeName = baseName
    .toLowerCase()
    .replace(NON_NAME_CHARACTERS_PATTERN, "_")
    .replace(UNTRIMMED_NAME_EDGES_PATTERN, "");
  return snakeName || "device";
}

export function toCamelCase(snakeName: string) {
  return snakeName.replace(SNAKE_CASE_JOIN_PATTERN, (_match, letter: string) =>
    letter.toUpperCase()
  );
}

export function toPascalCase(snakeName: string) {
  const camelName = toCamelCase(snakeName);
  return camelName[0].toUpperCase() + camelName.slice(1);
}

function avoidReservedWord(name: string) {
  return RESERVED_WORDS.has(name) ? `${name}_value` : name;
}

function nameAfterKey(key: string) {
  const lastWord = key.split("_").filter(Boolean).at(-1) ?? key;
  return STARTS_WITH_LETTER_PATTERN.test(lastWord) ? lastWord : key;
}

// The value a function receives, in the unit the schema gives: percent, celsius, ssid
// Numbers, arrays and series carry a scale and a unit
function findScaledNumber(
  characteristic: Characteristic
): ScaledNumber | undefined {
  const { kind } = characteristic;
  return kind === "number" || kind === "array" || kind === "series"
    ? characteristic
    : undefined;
}

export function nameValueInUnit(characteristic: Characteristic) {
  if (characteristic.kind === "bool") {
    return "on";
  }
  const unit = findScaledNumber(characteristic)?.unit;
  if (unit) {
    return avoidReservedWord(
      UNIT_WORDS.get(unit) ?? nameAfterKey(characteristic.key)
    );
  }
  return avoidReservedWord(nameAfterKey(characteristic.key));
}

// The value as the firmware holds it before scaling: centi_celsius for i16 × 0.01 °C
export function nameRawValue(characteristic: Characteristic) {
  const nameInUnit = nameValueInUnit(characteristic);
  const scale = findScaledNumber(characteristic)?.scale ?? 1;
  if (scale === 1) {
    return nameInUnit;
  }
  return `${SCALE_PREFIXES.get(scale) ?? "raw"}_${nameInUnit}`;
}

// A struct member keeps its schema name; its scale and unit go in a comment beside it
export function nameStructMember(fieldName: string) {
  return avoidReservedWord(fieldName);
}
