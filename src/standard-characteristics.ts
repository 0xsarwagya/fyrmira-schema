import type { Access, LimitedNumber } from "./value-types.ts";

// UUIDs and formats from the Bluetooth SIG's assigned numbers and GATT Specification Supplement
interface StandardService {
  shortUuid: number;
  title: string;
}

type StandardValue =
  | ({ kind: "number" } & LimitedNumber)
  | { kind: "enum"; values: string[] }
  | { kind: "text" };

export interface StandardCharacteristic {
  allowedAccess: readonly Access[];
  serviceName: string;
  shortUuid: number;
  title: string;
  value: StandardValue;
}

const BLUETOOTH_BASE_UUID_TAIL = "-0000-1000-8000-00805f9b34fb";

export const STANDARD_SERVICES = new Map<string, StandardService>(
  Object.entries({
    battery: { title: "Battery", shortUuid: 0x180f },
    device_information: { title: "Device Information", shortUuid: 0x180a },
    environmental_sensing: {
      title: "Environmental Sensing",
      shortUuid: 0x181a,
    },
  })
);

const DEVICE_INFORMATION_STRING = {
  serviceName: "device_information",
  value: { kind: "text" },
  allowedAccess: ["read"],
} as const;

const MEASUREMENT_ACCESS: readonly Access[] = ["read", "notify"];

const ENVIRONMENTAL_MEASUREMENT = {
  serviceName: "environmental_sensing",
  allowedAccess: MEASUREMENT_ACCESS,
} as const;

const WHOLE_DEGREES_CELSIUS = {
  kind: "number",
  type: "i8",
  scale: 1,
  unit: "°C",
} as const;

const HUNDREDTHS_OF_A_DEGREE = {
  kind: "number",
  type: "u16",
  scale: 0.01,
  unit: "°",
  minimum: 0,
  maximum: 359.99,
} as const;

const HUNDREDTHS_OF_A_METRE_PER_SECOND = {
  kind: "number",
  type: "u16",
  scale: 0.01,
  unit: "m/s",
} as const;

export const STANDARD_CHARACTERISTICS = new Map<string, StandardCharacteristic>(
  Object.entries({
    battery_level: {
      title: "Battery Level",
      shortUuid: 0x2a19,
      serviceName: "battery",
      value: {
        kind: "number",
        type: "u8",
        scale: 1,
        unit: "%",
        minimum: 0,
        maximum: 100,
      },
      allowedAccess: MEASUREMENT_ACCESS,
    },
    temperature: {
      title: "Temperature",
      shortUuid: 0x2a6e,
      serviceName: "environmental_sensing",
      value: {
        kind: "number",
        type: "i16",
        scale: 0.01,
        unit: "°C",
        minimum: -273.15,
        maximum: 327.67,
        unknownRawValue: -0x8000,
      },
      allowedAccess: MEASUREMENT_ACCESS,
    },
    humidity: {
      title: "Humidity",
      shortUuid: 0x2a6f,
      serviceName: "environmental_sensing",
      value: {
        kind: "number",
        type: "u16",
        scale: 0.01,
        unit: "%",
        minimum: 0,
        maximum: 100,
        unknownRawValue: 0xffff,
      },
      allowedAccess: MEASUREMENT_ACCESS,
    },
    pressure: {
      title: "Pressure",
      shortUuid: 0x2a6d,
      serviceName: "environmental_sensing",
      value: { kind: "number", type: "u32", scale: 0.1, unit: "Pa" },
      allowedAccess: MEASUREMENT_ACCESS,
    },
    dew_point: {
      title: "Dew Point",
      shortUuid: 0x2a7b,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: WHOLE_DEGREES_CELSIUS,
    },
    heat_index: {
      title: "Heat Index",
      shortUuid: 0x2a7a,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: WHOLE_DEGREES_CELSIUS,
    },
    wind_chill: {
      title: "Wind Chill",
      shortUuid: 0x2a79,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: WHOLE_DEGREES_CELSIUS,
    },
    uv_index: {
      title: "UV Index",
      shortUuid: 0x2a76,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: { kind: "number", type: "u8", scale: 1 },
    },
    irradiance: {
      title: "Irradiance",
      shortUuid: 0x2a77,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: { kind: "number", type: "u16", scale: 0.1, unit: "W/m²" },
    },
    rainfall: {
      title: "Rainfall",
      shortUuid: 0x2a78,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: { kind: "number", type: "u16", scale: 1, unit: "mm" },
    },
    true_wind_speed: {
      title: "True Wind Speed",
      shortUuid: 0x2a70,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: HUNDREDTHS_OF_A_METRE_PER_SECOND,
    },
    true_wind_direction: {
      title: "True Wind Direction",
      shortUuid: 0x2a71,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: HUNDREDTHS_OF_A_DEGREE,
    },
    apparent_wind_speed: {
      title: "Apparent Wind Speed",
      shortUuid: 0x2a72,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: HUNDREDTHS_OF_A_METRE_PER_SECOND,
    },
    apparent_wind_direction: {
      title: "Apparent Wind Direction",
      shortUuid: 0x2a73,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: HUNDREDTHS_OF_A_DEGREE,
    },
    gust_factor: {
      title: "Gust Factor",
      shortUuid: 0x2a74,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: { kind: "number", type: "u8", scale: 0.1 },
    },
    magnetic_declination: {
      title: "Magnetic Declination",
      shortUuid: 0x2a2c,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: HUNDREDTHS_OF_A_DEGREE,
    },
    barometric_pressure_trend: {
      title: "Barometric Pressure Trend",
      shortUuid: 0x2aa3,
      ...ENVIRONMENTAL_MEASUREMENT,
      value: {
        kind: "enum",
        values: [
          "unknown",
          "continuously_falling",
          "continuously_rising",
          "falling_then_steady",
          "rising_then_steady",
          "falling_before_lesser_rise",
          "falling_before_greater_rise",
          "rising_before_greater_fall",
          "rising_before_lesser_fall",
          "steady",
        ],
      },
    },
    manufacturer_name: {
      title: "Manufacturer Name String",
      shortUuid: 0x2a29,
      ...DEVICE_INFORMATION_STRING,
    },
    model_number: {
      title: "Model Number String",
      shortUuid: 0x2a24,
      ...DEVICE_INFORMATION_STRING,
    },
    serial_number: {
      title: "Serial Number String",
      shortUuid: 0x2a25,
      ...DEVICE_INFORMATION_STRING,
    },
    hardware_revision: {
      title: "Hardware Revision String",
      shortUuid: 0x2a27,
      ...DEVICE_INFORMATION_STRING,
    },
    firmware_revision: {
      title: "Firmware Revision String",
      shortUuid: 0x2a26,
      ...DEVICE_INFORMATION_STRING,
    },
    software_revision: {
      title: "Software Revision String",
      shortUuid: 0x2a28,
      ...DEVICE_INFORMATION_STRING,
    },
  })
);

export function formatBluetoothUuid(shortUuid: number) {
  return `${shortUuid.toString(16).padStart(8, "0")}${BLUETOOTH_BASE_UUID_TAIL}`;
}

export function isBluetoothBaseUuid(uuid: string) {
  return uuid.endsWith(BLUETOOTH_BASE_UUID_TAIL);
}
