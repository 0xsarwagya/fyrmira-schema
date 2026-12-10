#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "host/ble_hs.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "nvs_flash.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

#include "station.h"
#include "station_app.h"

#define DEVICE_NAME "Station"
#define PUBLISH_TASK_STACK_BYTES 4096
#define PUBLISH_TASK_PRIORITY 5

static uint8_t own_address_type;

static void start_advertising(void);

static int handle_gap_event(struct ble_gap_event *event, void *arg)
{
	(void)arg;
	const bool has_stopped_advertising = event->type == BLE_GAP_EVENT_DISCONNECT ||
		event->type == BLE_GAP_EVENT_ADV_COMPLETE ||
		(event->type == BLE_GAP_EVENT_CONNECT && event->connect.status != 0);
	if (has_stopped_advertising) {
		start_advertising();
	}
	return 0;
}

static void start_advertising(void)
{
	const char *name = ble_svc_gap_device_name();
	struct ble_hs_adv_fields fields = {
		.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP,
		.name = (const uint8_t *)name,
		.name_len = (uint8_t)strlen(name),
		.name_is_complete = 1,
	};
	if (ble_gap_adv_set_fields(&fields) != 0) {
		return;
	}
	const struct ble_gap_adv_params parameters = {
		.conn_mode = BLE_GAP_CONN_MODE_UND,
		.disc_mode = BLE_GAP_DISC_MODE_GEN,
	};
	ble_gap_adv_start(own_address_type, NULL, BLE_HS_FOREVER, &parameters, handle_gap_event, NULL);
}

static void handle_host_sync(void)
{
	if (ble_hs_id_infer_auto(0, &own_address_type) == 0) {
		start_advertising();
	}
}

static void run_host(void *parameter)
{
	(void)parameter;
	nimble_port_run();
	nimble_port_freertos_deinit();
}

static void publish_readings(void *parameter)
{
	(void)parameter;
	for (;;) {
		vTaskDelay(pdMS_TO_TICKS(station_app_interval_ms()));
		station_app_publish();
	}
}

void app_main(void)
{
	ESP_ERROR_CHECK(nvs_flash_init());
	ESP_ERROR_CHECK(nimble_port_init());
	ble_svc_gap_init();
	ble_svc_gatt_init();
	if (station_nimble_register() != 0) {
		return;
	}
	ble_svc_gap_device_name_set(DEVICE_NAME);
	ble_hs_cfg.sync_cb = handle_host_sync;
	station_app_start();
	nimble_port_freertos_init(run_host);
	xTaskCreate(publish_readings, "publish", PUBLISH_TASK_STACK_BYTES, NULL, PUBLISH_TASK_PRIORITY, NULL);
}
