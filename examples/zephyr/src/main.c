#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/kernel.h>

#include "station_app.h"

static const struct bt_data advertising_data[] = {
	BT_DATA_BYTES(BT_DATA_FLAGS, (BT_LE_AD_GENERAL | BT_LE_AD_NO_BREDR)),
	BT_DATA(BT_DATA_NAME_COMPLETE, CONFIG_BT_DEVICE_NAME, sizeof(CONFIG_BT_DEVICE_NAME) - 1),
};

int main(void)
{
	const int enable_error = bt_enable(NULL);
	if (enable_error != 0) {
		return enable_error;
	}
	station_app_start();
	const int advertising_error = bt_le_adv_start(BT_LE_ADV_CONN_FAST_1, advertising_data, ARRAY_SIZE(advertising_data), NULL, 0);
	if (advertising_error != 0) {
		return advertising_error;
	}
	for (;;) {
		k_msleep(station_app_interval_ms());
		station_app_publish();
	}
}
