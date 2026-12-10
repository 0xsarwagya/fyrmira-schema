/* A second simulated device that uses the station's GATT tables the way a phone would */
#include <string.h>

#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/conn.h>
#include <zephyr/bluetooth/gatt.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>

#include "posix_board_if.h"
#include "station.h"

#define SIG_UUID(short_uuid) "0000" short_uuid "-0000-1000-8000-00805f9b34fb"
#define PRIMARY_SERVICE_UUID SIG_UUID("2800")
#define CHARACTERISTIC_UUID SIG_UUID("2803")
#define USER_DESCRIPTION_UUID SIG_UUID("2901")
#define CCC_UUID SIG_UUID("2902")
#define PRESENTATION_FORMAT_UUID SIG_UUID("2904")
#define ES_MEASUREMENT_UUID SIG_UUID("290c")
#define ES_TRIGGER_SETTING_UUID SIG_UUID("290d")

#define MAX_ATTRIBUTES 160
#define MAX_VALUE_BYTES 64
#define REPLY_TIMEOUT K_SECONDS(10)
#define OUTDOOR 0x13
#define INDOOR 0x14
#define INSTANTANEOUS 0x01
#define ARITHMETIC_MEAN 0x02
#define INDOOR_PERIOD_SECONDS 60
#define NO_UNCERTAINTY 0xff
#define VALUE_CHANGED 0x03
#define INDOOR_CENTI_CELSIUS 2210
#define REFUSED_INTERVAL_MS 50
#define ACCEPTED_INTERVAL_MS 500

struct attribute {
	uint16_t handle;
	char uuid[BT_UUID_STR_LEN];
};

struct reply {
	uint8_t error;
	uint8_t bytes[MAX_VALUE_BYTES];
	uint16_t length;
};

static struct bt_conn *station;
static struct attribute attributes[MAX_ATTRIBUTES];
static size_t attribute_count;
static struct reply reply;
static struct bt_gatt_discover_params discover_params;
static struct bt_gatt_read_params read_params;
static struct bt_gatt_write_params write_params;
static struct bt_gatt_subscribe_params status_subscription;
static struct bt_gatt_subscribe_params alarm_subscription;

static K_SEM_DEFINE(connected, 0, 1);
static K_SEM_DEFINE(secured, 0, 1);
static K_SEM_DEFINE(reply_ready, 0, 1);
static K_SEM_DEFINE(alert_notified, 0, 1);

static void fail(const char *check)
{
	printk("FAIL: %s\n", check);
	posix_exit(1);
}

static void expect(bool is_met, const char *check)
{
	if (!is_met) {
		fail(check);
	}
	printk("ok: %s\n", check);
}

static void wait_for(struct k_sem *event, const char *check)
{
	if (k_sem_take(event, REPLY_TIMEOUT) != 0) {
		fail(check);
	}
}

static void on_device_found(const bt_addr_le_t *address, int8_t rssi, uint8_t type, struct net_buf_simple *advertising_data)
{
	ARG_UNUSED(rssi);
	ARG_UNUSED(advertising_data);
	if (type != BT_GAP_ADV_TYPE_ADV_IND || bt_le_scan_stop() != 0) {
		return;
	}
	if (bt_conn_le_create(address, BT_CONN_LE_CREATE_CONN, BT_LE_CONN_PARAM_DEFAULT, &station) != 0) {
		fail("connect to the station");
	}
}

static void on_connected(struct bt_conn *conn, uint8_t error)
{
	ARG_UNUSED(conn);
	if (error != 0) {
		fail("connect to the station");
	}
	k_sem_give(&connected);
}

static void on_security_changed(struct bt_conn *conn, bt_security_t level, enum bt_security_err error)
{
	ARG_UNUSED(conn);
	if (error != BT_SECURITY_ERR_SUCCESS || level < BT_SECURITY_L2) {
		fail("pair with Just Works");
	}
	k_sem_give(&secured);
}

BT_CONN_CB_DEFINE(connection_callbacks) = {
	.connected = on_connected,
	.security_changed = on_security_changed,
};

/* Writes 16-bit UUIDs in full, as station.h does */
static void format_uuid(const struct bt_uuid *uuid, char text[BT_UUID_STR_LEN])
{
	if (uuid->type == BT_UUID_TYPE_16) {
		snprintk(text, BT_UUID_STR_LEN, SIG_UUID("%04x"), BT_UUID_16(uuid)->val);
		return;
	}
	bt_uuid_to_str(uuid, text, BT_UUID_STR_LEN);
}

static uint8_t on_attribute_found(struct bt_conn *conn, const struct bt_gatt_attr *attr, struct bt_gatt_discover_params *params)
{
	ARG_UNUSED(conn);
	ARG_UNUSED(params);
	if (attr == NULL) {
		k_sem_give(&reply_ready);
		return BT_GATT_ITER_STOP;
	}
	if (attribute_count < MAX_ATTRIBUTES) {
		attributes[attribute_count].handle = attr->handle;
		format_uuid(attr->uuid, attributes[attribute_count].uuid);
		attribute_count++;
	}
	return BT_GATT_ITER_CONTINUE;
}

static void discover_attributes(void)
{
	discover_params.func = on_attribute_found;
	discover_params.type = BT_GATT_DISCOVER_ATTRIBUTE;
	discover_params.start_handle = BT_ATT_FIRST_ATTRIBUTE_HANDLE;
	discover_params.end_handle = BT_ATT_LAST_ATTRIBUTE_HANDLE;
	if (bt_gatt_discover(station, &discover_params) != 0) {
		fail("discover the attributes");
	}
	wait_for(&reply_ready, "discover the attributes");
}

static bool is_declaration(const struct attribute *attribute)
{
	return strcmp(attribute->uuid, PRIMARY_SERVICE_UUID) == 0 || strcmp(attribute->uuid, CHARACTERISTIC_UUID) == 0;
}

/* Counts characteristics with the same UUID in table order, as the TypeScript client's instance does */
static size_t find_value_index(const char *uuid, size_t instance)
{
	size_t instances_seen = 0;
	for (size_t index = 1; index < attribute_count; index++) {
		const bool is_value = strcmp(attributes[index - 1].uuid, CHARACTERISTIC_UUID) == 0;
		if (!is_value || strcmp(attributes[index].uuid, uuid) != 0) {
			continue;
		}
		if (instances_seen == instance) {
			return index;
		}
		instances_seen++;
	}
	fail(uuid);
	return 0;
}

static uint16_t find_value_handle(const char *uuid, size_t instance)
{
	return attributes[find_value_index(uuid, instance)].handle;
}

static uint16_t find_descriptor_handle(const char *characteristic_uuid, size_t instance, const char *descriptor_uuid)
{
	for (size_t index = find_value_index(characteristic_uuid, instance) + 1; index < attribute_count && !is_declaration(&attributes[index]); index++) {
		if (strcmp(attributes[index].uuid, descriptor_uuid) == 0) {
			return attributes[index].handle;
		}
	}
	return 0;
}

static uint8_t on_read(struct bt_conn *conn, uint8_t error, struct bt_gatt_read_params *params, const void *data, uint16_t length)
{
	ARG_UNUSED(conn);
	ARG_UNUSED(params);
	if (error != 0 || data == NULL) {
		reply.error = error;
		k_sem_give(&reply_ready);
		return BT_GATT_ITER_STOP;
	}
	const uint16_t copied_length = MIN(length, sizeof(reply.bytes) - reply.length);
	memcpy(&reply.bytes[reply.length], data, copied_length);
	reply.length += copied_length;
	return BT_GATT_ITER_CONTINUE;
}

static void read_attribute(uint16_t handle)
{
	reply = (struct reply){ 0 };
	read_params = (struct bt_gatt_read_params){ .func = on_read, .handle_count = 1, .single.handle = handle };
	if (handle == 0 || bt_gatt_read(station, &read_params) != 0) {
		fail("send a read");
	}
	wait_for(&reply_ready, "get a read response");
}

static void on_written(struct bt_conn *conn, uint8_t error, struct bt_gatt_write_params *params)
{
	ARG_UNUSED(conn);
	ARG_UNUSED(params);
	reply.error = error;
	k_sem_give(&reply_ready);
}

static void write_attribute(uint16_t handle, const uint8_t *bytes, uint16_t length)
{
	reply = (struct reply){ 0 };
	write_params = (struct bt_gatt_write_params){ .func = on_written, .handle = handle, .data = bytes, .length = length };
	if (handle == 0 || bt_gatt_write(station, &write_params) != 0) {
		fail("send a write");
	}
	wait_for(&reply_ready, "get a write response");
}

static void on_subscribed(struct bt_conn *conn, uint8_t error, struct bt_gatt_subscribe_params *params)
{
	ARG_UNUSED(conn);
	ARG_UNUSED(params);
	reply.error = error;
	k_sem_give(&reply_ready);
}

static void subscribe(struct bt_gatt_subscribe_params *subscription)
{
	reply = (struct reply){ 0 };
	subscription->subscribe = on_subscribed;
	if (subscription->ccc_handle == 0 || bt_gatt_subscribe(station, subscription) != 0) {
		fail("send a subscription");
	}
	wait_for(&reply_ready, "get a subscription response");
}

static bool is_reply(const uint8_t *expected, int length)
{
	return reply.error == 0 && reply.length == length && memcmp(reply.bytes, expected, reply.length) == 0;
}

static void check_standard_values(void)
{
	uint8_t expected[MAX_VALUE_BYTES];

	read_attribute(find_value_handle(STATION_PRESSURE_TREND_UUID, 0));
	expect(is_reply(expected, station_pressure_trend_encode(expected, STATION_PRESSURE_TREND_STEADY)), "the pressure trend reads steady");

	read_attribute(find_value_handle(STATION_FIRMWARE_REVISION_UUID, 0));
	expect(is_reply(expected, station_firmware_revision_encode(expected, "1.0.0")), "the firmware revision reads 1.0.0");

	read_attribute(find_value_handle(STATION_TX_POWER_UUID, 0));
	expect(is_reply(expected, station_tx_power_encode(expected, 0)), "the Tx Power Level reads 0 dB");
}

static void check_repeated_temperature(void)
{
	const uint8_t outdoor_measurement[] = { 0x00, 0x00, INSTANTANEOUS, 0, 0, 0, 0, 0, 0, OUTDOOR, NO_UNCERTAINTY };
	const uint8_t indoor_measurement[] = { 0x00, 0x00, ARITHMETIC_MEAN, INDOOR_PERIOD_SECONDS, 0, 0, 0, 0, 0, INDOOR, NO_UNCERTAINTY };
	const uint8_t trigger_setting[] = { VALUE_CHANGED };
	uint8_t expected[MAX_VALUE_BYTES];

	read_attribute(find_value_handle(STATION_INDOOR_TEMPERATURE_UUID, 1));
	expect(is_reply(expected, station_indoor_temperature_encode(expected, INDOOR_CENTI_CELSIUS)), "the second Temperature reads the indoor value");

	read_attribute(find_descriptor_handle(STATION_TEMPERATURE_UUID, 0, ES_MEASUREMENT_UUID));
	expect(is_reply(outdoor_measurement, sizeof outdoor_measurement), "the first Temperature's ES Measurement says outdoor, instantaneous");

	read_attribute(find_descriptor_handle(STATION_INDOOR_TEMPERATURE_UUID, 1, ES_MEASUREMENT_UUID));
	expect(is_reply(indoor_measurement, sizeof indoor_measurement), "the second Temperature's ES Measurement says indoor, mean over 60 s");

	read_attribute(find_descriptor_handle(STATION_TEMPERATURE_UUID, 0, ES_TRIGGER_SETTING_UUID));
	expect(is_reply(trigger_setting, sizeof trigger_setting), "the notified Temperature has an ES Trigger Setting of value changed");

	expect(find_descriptor_handle(STATION_INDOOR_TEMPERATURE_UUID, 1, ES_TRIGGER_SETTING_UUID) == 0, "the read-only Temperature has no ES Trigger Setting");
}

static void check_writes(void)
{
	const uint16_t mode_handle = find_value_handle(STATION_MODE_UUID, 0);
	const uint16_t interval_handle = find_value_handle(STATION_INTERVAL_UUID, 0);
	const uint8_t refused_interval[] = { REFUSED_INTERVAL_MS, 0 };
	uint8_t expected[MAX_VALUE_BYTES];
	uint8_t written[MAX_VALUE_BYTES];

	read_attribute(mode_handle);
	expect(is_reply(expected, station_mode_encode(expected, STATION_MODE_ECO)), "the mode reads eco");

	const int mode_length = station_mode_encode(written, STATION_MODE_BOOST);
	write_attribute(mode_handle, written, mode_length);
	expect(reply.error == 0, "the station takes mode boost");

	read_attribute(mode_handle);
	expect(is_reply(written, mode_length), "the mode reads boost back");

	write_attribute(interval_handle, refused_interval, sizeof refused_interval);
	expect(reply.error == BT_ATT_ERR_VALUE_NOT_ALLOWED, "an interval below its min is refused with Value Not Allowed");

	write_attribute(interval_handle, refused_interval, 1);
	expect(reply.error == BT_ATT_ERR_INVALID_ATTRIBUTE_LEN, "a 1-byte interval is refused with Invalid Attribute Value Length");

	const int interval_length = station_interval_encode(written, ACCEPTED_INTERVAL_MS);
	write_attribute(interval_handle, written, interval_length);
	read_attribute(interval_handle);
	expect(is_reply(written, interval_length), "the interval reads back 500 ms");
}

static void check_descriptors(void)
{
	const char mode_description[] = "Power mode";
	const uint8_t interval_presentation[] = { 0x06, 0xfd, 0x03, 0x27, 0x01, 0x00, 0x00 };

	read_attribute(find_descriptor_handle(STATION_MODE_UUID, 0, USER_DESCRIPTION_UUID));
	expect(is_reply((const uint8_t *)mode_description, strlen(mode_description)), "the mode's User Description reads Power mode");

	read_attribute(find_descriptor_handle(STATION_INTERVAL_UUID, 0, PRESENTATION_FORMAT_UUID));
	expect(is_reply(interval_presentation, sizeof interval_presentation), "the interval's Presentation Format says u16 in ms");
}

static uint8_t on_status_notified(struct bt_conn *conn, struct bt_gatt_subscribe_params *params, const void *data, uint16_t length)
{
	ARG_UNUSED(conn);
	ARG_UNUSED(params);
	const uint8_t *status = data;
	if (status != NULL && length > 0 && (status[0] & STATION_STATUS_ALERTING) != 0) {
		k_sem_give(&alert_notified);
	}
	return BT_GATT_ITER_CONTINUE;
}

static uint8_t ignore_notification(struct bt_conn *conn, struct bt_gatt_subscribe_params *params, const void *data, uint16_t length)
{
	ARG_UNUSED(conn);
	ARG_UNUSED(params);
	ARG_UNUSED(data);
	ARG_UNUSED(length);
	return BT_GATT_ITER_CONTINUE;
}

static void check_notification(void)
{
	const uint8_t high_alert[] = { STATION_FIND_ME_HIGH_ALERT };

	status_subscription.notify = on_status_notified;
	status_subscription.value = BT_GATT_CCC_NOTIFY;
	status_subscription.value_handle = find_value_handle(STATION_STATUS_UUID, 0);
	status_subscription.ccc_handle = find_descriptor_handle(STATION_STATUS_UUID, 0, CCC_UUID);
	subscribe(&status_subscription);
	expect(reply.error == 0, "subscribe to the status");

	const int write_error = bt_gatt_write_without_response(station, find_value_handle(STATION_FIND_ME_UUID, 0), high_alert, sizeof high_alert, false);
	expect(write_error == 0, "write high alert to Alert Level without response");

	wait_for(&alert_notified, "the station notifies alerting in its status");
	printk("ok: the station notifies alerting in its status\n");
}

static void read_challenge(uint16_t handle, uint8_t challenge[STATION_CHALLENGE_BYTES])
{
	read_attribute(handle);
	expect(reply.error == 0 && reply.length == STATION_CHALLENGE_BYTES, "a read of the confirmed command gives a challenge");
	memcpy(challenge, reply.bytes, STATION_CHALLENGE_BYTES);
}

static void check_security(void)
{
	const uint16_t factory_reset_handle = find_value_handle(STATION_FACTORY_RESET_UUID, 0);
	uint8_t challenge[STATION_CHALLENGE_BYTES] = { 0 };
	uint8_t wrong_challenge[STATION_CHALLENGE_BYTES];
	uint8_t expected[MAX_VALUE_BYTES];

	read_attribute(factory_reset_handle);
	expect(reply.error == BT_ATT_ERR_AUTHENTICATION, "an encrypted command gives no challenge before pairing");

	write_attribute(factory_reset_handle, challenge, sizeof challenge);
	expect(reply.error == BT_ATT_ERR_AUTHENTICATION, "an encrypted command is refused before pairing");

	if (bt_conn_set_security(station, BT_SECURITY_L2) != 0) {
		fail("pair with Just Works");
	}
	wait_for(&secured, "pair with Just Works");

	write_attribute(factory_reset_handle, challenge, sizeof challenge);
	expect(reply.error == BT_ATT_ERR_VALUE_NOT_ALLOWED, "a confirmed command is refused before any challenge");

	read_challenge(factory_reset_handle, challenge);
	memcpy(wrong_challenge, challenge, sizeof challenge);
	wrong_challenge[0] ^= 0xff;
	write_attribute(factory_reset_handle, wrong_challenge, sizeof wrong_challenge);
	expect(reply.error == BT_ATT_ERR_VALUE_NOT_ALLOWED, "a wrong challenge is refused");

	write_attribute(factory_reset_handle, challenge, sizeof challenge);
	expect(reply.error == BT_ATT_ERR_VALUE_NOT_ALLOWED, "a challenge used by a wrong guess is refused");

	read_challenge(factory_reset_handle, challenge);
	write_attribute(factory_reset_handle, challenge, 1);
	expect(reply.error == BT_ATT_ERR_INVALID_ATTRIBUTE_LEN, "a challenge of the wrong length is refused");

	read_challenge(factory_reset_handle, challenge);
	write_attribute(factory_reset_handle, challenge, sizeof challenge);
	expect(reply.error == 0, "the confirmed command runs on its challenge after pairing");

	write_attribute(factory_reset_handle, challenge, sizeof challenge);
	expect(reply.error == BT_ATT_ERR_VALUE_NOT_ALLOWED, "a challenge runs the command only once");

	read_attribute(find_value_handle(STATION_MODE_UUID, 0));
	expect(is_reply(expected, station_mode_encode(expected, STATION_MODE_ECO)), "the factory reset put the mode back to eco");

	alarm_subscription.notify = ignore_notification;
	alarm_subscription.value = BT_GATT_CCC_INDICATE;
	alarm_subscription.value_handle = find_value_handle(STATION_ALARM_UUID, 0);
	alarm_subscription.ccc_handle = find_descriptor_handle(STATION_ALARM_UUID, 0, CCC_UUID);
	subscribe(&alarm_subscription);
	expect(reply.error == BT_ATT_ERR_AUTHENTICATION, "an authenticated subscription is refused over Just Works");
}

int main(void)
{
	if (bt_enable(NULL) != 0 || bt_le_scan_start(BT_LE_SCAN_PASSIVE, on_device_found) != 0) {
		fail("start scanning");
	}
	wait_for(&connected, "connect to the station");
	discover_attributes();
	check_standard_values();
	check_repeated_temperature();
	check_writes();
	check_descriptors();
	check_notification();
	check_security();
	printk("PASS\n");
	posix_exit(0);
	return 0;
}
