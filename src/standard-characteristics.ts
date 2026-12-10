import type { Access, LimitedNumber, NumberFraming } from "./value-types.ts";

// UUIDs and formats from the Bluetooth SIG's assigned numbers and GATT Specification Supplement
interface StandardService {
  shortUuid: number;
  title: string;
}

type StandardValue =
  | ({ kind: "number" } & LimitedNumber & NumberFraming)
  | { kind: "enum"; values: string[]; firstCode?: number }
  | { kind: "text" };

export interface StandardCharacteristic {
  allowedAccess: readonly Access[];
  requiredAccess: readonly Access[];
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
    tx_power: { title: "Tx Power", shortUuid: 0x1804 },
    immediate_alert: { title: "Immediate Alert", shortUuid: 0x1802 },
    link_loss: { title: "Link Loss", shortUuid: 0x1803 },
    heart_rate: { title: "Heart Rate", shortUuid: 0x180d },
    health_thermometer: { title: "Health Thermometer", shortUuid: 0x1809 },
  })
);

// The one SIG service where a characteristic can repeat, told apart by an ES Measurement descriptor
export const ENVIRONMENTAL_SENSING = "environmental_sensing";

const READ: readonly Access[] = ["read"];
const MEASUREMENT_ACCESS: readonly Access[] = ["read", "notify"];

const DEVICE_INFORMATION_STRING = {
  serviceName: "device_information",
  value: { kind: "text" },
  allowedAccess: READ,
  requiredAccess: READ,
} as const;

const ENVIRONMENTAL_MEASUREMENT = {
  serviceName: ENVIRONMENTAL_SENSING,
  allowedAccess: MEASUREMENT_ACCESS,
  requiredAccess: READ,
} as const;

const ALERT_LEVELS: StandardValue = {
  kind: "enum",
  values: ["no_alert", "mild_alert", "high_alert"],
};

// A medfloat32 mantissa is 24 bits; the values at both ends mean NaN, infinity and not at this resolution
const MEDICAL_FLOAT_MANTISSA_LIMIT = 0x7f_ff_fd;
const HUNDREDTHS = 100;
const NO_FLAGS = 0x00;
const HEART_RATE_UINT16_FORMAT = 0x01;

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
      requiredAccess: READ,
    },
    temperature: {
      title: "Temperature",
      shortUuid: 0x2a6e,
      value: {
        kind: "number",
        type: "i16",
        scale: 0.01,
        unit: "°C",
        minimum: -273.15,
        maximum: 327.67,
        unknownRawValue: -0x8000,
      },
      ...ENVIRONMENTAL_MEASUREMENT,
    },
    humidity: {
      title: "Humidity",
      shortUuid: 0x2a6f,
      value: {
        kind: "number",
        type: "u16",
        scale: 0.01,
        unit: "%",
        minimum: 0,
        maximum: 100,
        unknownRawValue: 0xffff,
      },
      ...ENVIRONMENTAL_MEASUREMENT,
    },
    pressure: {
      title: "Pressure",
      shortUuid: 0x2a6d,
      value: { kind: "number", type: "u32", scale: 0.1, unit: "Pa" },
      ...ENVIRONMENTAL_MEASUREMENT,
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
    tx_power_level: {
      title: "Tx Power Level",
      shortUuid: 0x2a07,
      serviceName: "tx_power",
      value: {
        kind: "number",
        type: "i8",
        scale: 1,
        unit: "dB",
        minimum: -100,
        maximum: 20,
      },
      allowedAccess: READ,
      requiredAccess: READ,
    },
    immediate_alert_level: {
      title: "Alert Level",
      shortUuid: 0x2a06,
      serviceName: "immediate_alert",
      value: ALERT_LEVELS,
      allowedAccess: ["write_without_response"],
      requiredAccess: ["write_without_response"],
    },
    link_loss_alert_level: {
      title: "Alert Level",
      shortUuid: 0x2a06,
      serviceName: "link_loss",
      value: ALERT_LEVELS,
      allowedAccess: ["read", "write"],
      requiredAccess: ["read", "write"],
    },
    heart_rate_measurement: {
      title: "Heart Rate Measurement",
      shortUuid: 0x2a37,
      serviceName: "heart_rate",
      value: {
        kind: "number",
        type: "u16",
        scale: 1,
        unit: "bpm",
        prefix: [NO_FLAGS],
        wideFormatFlag: HEART_RATE_UINT16_FORMAT,
      },
      allowedAccess: ["notify"],
      requiredAccess: ["notify"],
    },
    body_sensor_location: {
      title: "Body Sensor Location",
      shortUuid: 0x2a38,
      serviceName: "heart_rate",
      value: {
        kind: "enum",
        values: [
          "other",
          "chest",
          "wrist",
          "finger",
          "hand",
          "ear_lobe",
          "foot",
        ],
      },
      allowedAccess: READ,
      requiredAccess: READ,
    },
    temperature_measurement: {
      title: "Temperature Measurement",
      shortUuid: 0x2a1c,
      serviceName: "health_thermometer",
      value: {
        kind: "number",
        type: "i32",
        scale: 0.01,
        unit: "°C",
        minimum: -MEDICAL_FLOAT_MANTISSA_LIMIT / HUNDREDTHS,
        maximum: MEDICAL_FLOAT_MANTISSA_LIMIT / HUNDREDTHS,
        prefix: [NO_FLAGS],
        isMedicalFloat: true,
      },
      allowedAccess: ["indicate"],
      requiredAccess: ["indicate"],
    },
    temperature_type: {
      title: "Temperature Type",
      shortUuid: 0x2a1d,
      serviceName: "health_thermometer",
      value: {
        kind: "enum",
        firstCode: 1,
        values: [
          "armpit",
          "body",
          "ear",
          "finger",
          "gastrointestinal_tract",
          "mouth",
          "rectum",
          "toe",
          "tympanum",
        ],
      },
      allowedAccess: READ,
      requiredAccess: READ,
    },
    measurement_interval: {
      title: "Measurement Interval",
      shortUuid: 0x2a21,
      serviceName: "health_thermometer",
      value: { kind: "number", type: "u16", scale: 1, unit: "s" },
      allowedAccess: ["read", "indicate"],
      requiredAccess: READ,
    },
  })
);

export function formatBluetoothUuid(shortUuid: number) {
  return `${shortUuid.toString(16).padStart(8, "0")}${BLUETOOTH_BASE_UUID_TAIL}`;
}

export function isBluetoothBaseUuid(uuid: string) {
  return uuid.endsWith(BLUETOOTH_BASE_UUID_TAIL);
}
