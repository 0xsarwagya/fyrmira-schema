/* The weather station's own logic, shared by the Zephyr and ESP-IDF examples: it only calls station.h */
#include "station_app.h"

#include <string.h>

#include "station.h"

#define DEFAULT_INTERVAL_MS 1000
#define INDOOR_CENTI_CELSIUS 2210
#define TX_POWER_DB 0
#define LOW_THRESHOLD_CENTI_CELSIUS -1000
#define HIGH_THRESHOLD_CENTI_CELSIUS 3500

static enum station_mode power_mode = STATION_MODE_ECO;
static uint16_t interval_ms = DEFAULT_INTERVAL_MS;
static int16_t thresholds[STATION_THRESHOLDS_LENGTH] = { LOW_THRESHOLD_CENTI_CELSIUS, HIGH_THRESHOLD_CENTI_CELSIUS };
static uint8_t fan_duty[STATION_SCHEDULE_MAX_LENGTH];
static size_t fan_duty_hours;
static struct station_calibration calibration = { .offset = 0, .gain = 1.0f };
static char wifi_ssid[STATION_WIFI_SSID_MAX_LENGTH + 1];
static char wifi_key[STATION_WIFI_KEY_MAX_LENGTH + 1];
static bool is_led_on;
static enum station_find_me alert_level = STATION_FIND_ME_NO_ALERT;
static uint32_t samples_sent;

void station_on_mode_write(enum station_mode mode)
{
	power_mode = mode;
}

void station_on_led_write(bool on)
{
	is_led_on = on;
}

void station_on_find_me_write(enum station_find_me level)
{
	alert_level = level;
}

void station_on_interval_write(uint16_t ms)
{
	interval_ms = ms;
}

void station_on_thresholds_write(const int16_t centi_celsius[STATION_THRESHOLDS_LENGTH])
{
	memcpy(thresholds, centi_celsius, sizeof thresholds);
}

void station_on_schedule_write(const uint8_t *percent, size_t count)
{
	memcpy(fan_duty, percent, count);
	fan_duty_hours = count;
}

void station_on_calibration_write(const struct station_calibration *written_calibration)
{
	calibration = *written_calibration;
}

void station_on_wifi_ssid_write(const char *ssid)
{
	memcpy(wifi_ssid, ssid, strlen(ssid) + 1);
}

void station_on_wifi_key_write(const char *key)
{
	memcpy(wifi_key, key, strlen(key) + 1);
}

void station_on_factory_reset(void)
{
	power_mode = STATION_MODE_ECO;
	interval_ms = DEFAULT_INTERVAL_MS;
	fan_duty_hours = 0;
	wifi_ssid[0] = '\0';
	wifi_key[0] = '\0';
	station_mode_set(power_mode);
	station_interval_set(interval_ms);
	station_wifi_ssid_set(wifi_ssid);
}

void station_app_start(void)
{
	station_firmware_revision_set("1.0.0");
	station_tx_power_set(TX_POWER_DB);
	station_indoor_temperature_set(INDOOR_CENTI_CELSIUS);
	station_pressure_trend_set(STATION_PRESSURE_TREND_STEADY);
	station_mode_set(power_mode);
	station_interval_set(interval_ms);
	station_thresholds_set(thresholds);
	station_calibration_set(&calibration);
	station_wifi_ssid_set(wifi_ssid);
}

void station_app_publish(void)
{
	const int16_t samples[] = { 2150, 2151, 2149 };
	const struct station_tilt tilt = { .x = 12, .y = -8, .z = 1000, .moving = false };
	const int16_t temperature = samples[2];
	station_battery_notify(87);
	station_temperature_notify(temperature);
	station_humidity_notify(4520);
	station_wind_speed_notify(340);
	station_status_notify((is_led_on ? STATION_STATUS_CHARGING : 0) | (alert_level != STATION_FIND_ME_NO_ALERT ? STATION_STATUS_ALERTING : 0));
	station_samples_notify(samples_sent, samples, sizeof samples / sizeof samples[0]);
	samples_sent += sizeof samples / sizeof samples[0];
	station_tilt_notify(&tilt);
	station_alarm_indicate(temperature < thresholds[0] || temperature > thresholds[1]);
}

uint16_t station_app_interval_ms(void)
{
	return interval_ms;
}
