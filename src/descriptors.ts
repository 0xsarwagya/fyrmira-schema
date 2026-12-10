import { ENVIRONMENTAL_SENSING } from "./standard-characteristics.ts";
import type {
  Characteristic,
  Measurement,
  NumberTypeName,
} from "./value-types.ts";

// Characteristic Presentation Format (0x2904), from the SIG's format types and units in Assigned Numbers
export interface PresentationFormat {
  exponent: number;
  format: number;
  unit: number;
}

interface SigUnit {
  exponentOffset: number;
  uuid: number;
}

// A descriptor whose bytes never change, read straight from a constant
export interface FixedDescriptor {
  bytes: number[];
  name: string;
  shortUuid: number;
}

export const USER_DESCRIPTION_UUID = 0x2901;
export const PRESENTATION_FORMAT_UUID = 0x2904;
const ES_MEASUREMENT_UUID = 0x290c;
const ES_TRIGGER_SETTING_UUID = 0x290d;
export const SIG_NAMESPACE = 0x01;
export const UNKNOWN_DESCRIPTION = 0x0000;

const BOOLEAN_FORMAT = 0x01;
const UTF8_STRING_FORMAT = 0x19;
const UNITLESS = 0x2700;
const MIN_EXPONENT = -128;
const MAX_EXPONENT = 127;

const NUMBER_FORMATS: Record<NumberTypeName, number> = {
  u8: 0x04,
  u16: 0x06,
  u32: 0x08,
  i8: 0x0c,
  i16: 0x0e,
  i32: 0x10,
  f32: 0x14,
};

// A milli-unit is the SIG unit with three more decimal places: ms is seconds × 10^-3
const SIG_UNITS = new Map<string, SigUnit>(
  Object.entries({
    "%": { uuid: 0x27ad, exponentOffset: 0 },
    "%RH": { uuid: 0x27ad, exponentOffset: 0 },
    "°C": { uuid: 0x272f, exponentOffset: 0 },
    "°F": { uuid: 0x27ac, exponentOffset: 0 },
    K: { uuid: 0x2705, exponentOffset: 0 },
    "°": { uuid: 0x2763, exponentOffset: 0 },
    s: { uuid: 0x2703, exponentOffset: 0 },
    ms: { uuid: 0x2703, exponentOffset: -3 },
    min: { uuid: 0x2760, exponentOffset: 0 },
    h: { uuid: 0x2761, exponentOffset: 0 },
    V: { uuid: 0x2728, exponentOffset: 0 },
    mV: { uuid: 0x2728, exponentOffset: -3 },
    A: { uuid: 0x2704, exponentOffset: 0 },
    mA: { uuid: 0x2704, exponentOffset: -3 },
    W: { uuid: 0x2726, exponentOffset: 0 },
    mW: { uuid: 0x2726, exponentOffset: -3 },
    Hz: { uuid: 0x2722, exponentOffset: 0 },
    Pa: { uuid: 0x2724, exponentOffset: 0 },
    hPa: { uuid: 0x2724, exponentOffset: 2 },
    lx: { uuid: 0x2731, exponentOffset: 0 },
    m: { uuid: 0x2701, exponentOffset: 0 },
    mm: { uuid: 0x2701, exponentOffset: -3 },
    kg: { uuid: 0x2702, exponentOffset: 0 },
    "m/s": { uuid: 0x2712, exponentOffset: 0 },
    "W/m²": { uuid: 0x27b6, exponentOffset: 0 },
    bpm: { uuid: 0x27af, exponentOffset: 0 },
    rpm: { uuid: 0x27a8, exponentOffset: 0 },
    ppm: { uuid: 0x27c4, exponentOffset: 0 },
  })
);

const NO_UNIT: SigUnit = { uuid: UNITLESS, exponentOffset: 0 };

// The power of ten a scale stands for: 0.01 is -2; 0.5 has none
export function findDecimalExponent(scale: number) {
  const exponent = Math.round(Math.log10(scale));
  return Math.abs(10 ** exponent - scale) < scale * 1e-9 ? exponent : undefined;
}

function findNumberFormat(
  type: NumberTypeName,
  scale: number,
  unit: string | undefined
): PresentationFormat | undefined {
  const sigUnit = unit === undefined ? NO_UNIT : SIG_UNITS.get(unit);
  const scaleExponent = findDecimalExponent(scale);
  if (!sigUnit || scaleExponent === undefined) {
    return undefined;
  }
  const exponent = scaleExponent + sigUnit.exponentOffset;
  const isFloat = type === "f32";
  if (
    (isFloat && exponent !== 0) ||
    exponent < MIN_EXPONENT ||
    exponent > MAX_EXPONENT
  ) {
    return undefined;
  }
  return { format: NUMBER_FORMATS[type], exponent, unit: sigUnit.uuid };
}

// Only plain values get one: generic Bluetooth apps can then show them without the schema
export function findPresentationFormat(
  characteristic: Characteristic
): PresentationFormat | undefined {
  if (characteristic.standard) {
    return undefined;
  }
  if (characteristic.kind === "number") {
    return findNumberFormat(
      characteristic.type,
      characteristic.scale,
      characteristic.unit
    );
  }
  if (characteristic.kind === "bool") {
    return { format: BOOLEAN_FORMAT, exponent: 0, unit: UNITLESS };
  }
  if (characteristic.kind === "text" && !characteristic.isSecret) {
    return { format: UTF8_STRING_FORMAT, exponent: 0, unit: UNITLESS };
  }
  return undefined;
}

// The descriptor's 7 bytes: format, exponent, unit, namespace, description
export function encodePresentationFormat(presentation: PresentationFormat) {
  const BYTE_MASK = 0xff;
  const BITS_PER_BYTE = 8;
  return [
    presentation.format,
    // biome-ignore lint/suspicious/noBitwiseOperators: the exponent travels as a two's-complement byte
    presentation.exponent & BYTE_MASK,
    // biome-ignore lint/suspicious/noBitwiseOperators: the unit UUID travels little-endian
    presentation.unit & BYTE_MASK,
    // biome-ignore lint/suspicious/noBitwiseOperators: the unit UUID travels little-endian
    presentation.unit >> BITS_PER_BYTE,
    SIG_NAMESPACE,
    UNKNOWN_DESCRIPTION,
    UNKNOWN_DESCRIPTION,
  ];
}

// ES Measurement codes from the Environmental Sensing Service spec: each name's position is its code
export const SAMPLING_FUNCTIONS = [
  "unspecified",
  "instantaneous",
  "arithmetic_mean",
  "rms",
  "maximum",
  "minimum",
  "accumulated",
  "count",
];

export const MEASUREMENT_APPLICATIONS = [
  "unspecified",
  "air",
  "water",
  "barometric",
  "soil",
  "infrared",
  "map_database",
  "barometric_elevation_source",
  "gps_only_elevation_source",
  "gps_and_map_database_elevation_source",
  "vertical_datum_elevation_source",
  "onshore",
  "onboard_vessel_or_vehicle",
  "front",
  "back_rear",
  "upper",
  "lower",
  "primary",
  "secondary",
  "outdoor",
  "indoor",
  "top",
  "bottom",
  "main",
  "backup",
  "auxiliary",
  "supplementary",
  "inside",
  "outside",
  "left",
  "right",
  "internal",
  "external",
  "solar",
];

export const MAX_MEASUREMENT_SECONDS = 0xff_ff_ff;
export const MAX_UNCERTAINTY_PERCENT = 127;
export const UNCERTAINTY_STEP_PERCENT = 0.5;
const MEASUREMENT_SECONDS_BYTE_LENGTH = 3;
const NO_MEASUREMENT_FLAGS = [0x00, 0x00];
const UNCERTAINTY_NOT_AVAILABLE = 0xff;
const VALUE_CHANGED_CONDITION = 0x03;

function encodeSeconds(seconds: number) {
  const BYTE_RANGE = 256;
  return Array.from(
    { length: MEASUREMENT_SECONDS_BYTE_LENGTH },
    (_, index) => Math.floor(seconds / BYTE_RANGE ** index) % BYTE_RANGE
  );
}

// The ES Measurement descriptor's 11 bytes, least significant octet first
export function encodeMeasurement(measurement: Measurement) {
  const uncertainty =
    measurement.uncertainty === undefined
      ? UNCERTAINTY_NOT_AVAILABLE
      : measurement.uncertainty / UNCERTAINTY_STEP_PERCENT;
  return [
    ...NO_MEASUREMENT_FLAGS,
    SAMPLING_FUNCTIONS.indexOf(measurement.sampling),
    ...encodeSeconds(measurement.period),
    ...encodeSeconds(measurement.updateInterval),
    MEASUREMENT_APPLICATIONS.indexOf(measurement.application),
    uncertainty,
  ];
}

export function describeMeasurement(measurement: Measurement) {
  return [
    measurement.application,
    measurement.sampling !== "unspecified" && measurement.sampling,
    measurement.period > 0 && `over ${measurement.period} s`,
    measurement.updateInterval > 0 &&
      `updated every ${measurement.updateInterval} s`,
    measurement.uncertainty !== undefined &&
      `±${measurement.uncertainty} % of the value`,
  ]
    .filter((part) => typeof part === "string")
    .join(", ")
    .replaceAll("_", " ");
}

// Its ES Trigger Setting says value changed, so the glue skips a notification that repeats the last value
export function isNotifiedOnChange(characteristic: Characteristic) {
  return (
    characteristic.serviceName === ENVIRONMENTAL_SENSING &&
    characteristic.access.includes("notify")
  );
}

export function listEnvironmentalDescriptors(
  characteristic: Characteristic
): FixedDescriptor[] {
  return [
    ...(characteristic.measurement
      ? [
          {
            name: "measurement",
            shortUuid: ES_MEASUREMENT_UUID,
            bytes: encodeMeasurement(characteristic.measurement),
          },
        ]
      : []),
    ...(isNotifiedOnChange(characteristic)
      ? [
          {
            name: "trigger_setting",
            shortUuid: ES_TRIGGER_SETTING_UUID,
            bytes: [VALUE_CHANGED_CONDITION],
          },
        ]
      : []),
  ];
}
