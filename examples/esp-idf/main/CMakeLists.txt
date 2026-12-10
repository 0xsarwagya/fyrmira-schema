idf_component_register(
    SRCS "main.c" "../../firmware/station_app.c" "../../generated/station_nimble.c"
    INCLUDE_DIRS "../../firmware" "../../generated"
    REQUIRES bt nvs_flash
)
