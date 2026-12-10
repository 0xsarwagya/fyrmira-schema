cmake_minimum_required(VERSION 3.20.0)
find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(station)

set(GENERATED_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../generated)
set(FIRMWARE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../firmware)

target_include_directories(app PRIVATE ${GENERATED_DIR} ${FIRMWARE_DIR})
target_sources(app PRIVATE src/main.c ${FIRMWARE_DIR}/station_app.c ${GENERATED_DIR}/station_zephyr.c)
