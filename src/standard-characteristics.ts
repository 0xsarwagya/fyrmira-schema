import type { Access, ScaledNumber } from "./value-types.ts";

// UUIDs and formats from the Bluetooth SIG's assigned numbers and GATT Specification Supplement
interface StandardService {
  shortUuid: number;
  title: string;
}

type StandardValue =
  | ({
      kind: "number";
      minimum?: number;
      maximum?: number;
      unknownRawValue?: number;
    } & ScaledNumber)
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
