# The nRF5340 runs its Bluetooth controller on the network core, as Zephyr's hci_ipc sample
if(SB_CONFIG_NET_CORE_IMAGE_HCI_IPC)
  ExternalZephyrProject_Add(
    APPLICATION hci_ipc
    SOURCE_DIR ${ZEPHYR_BASE}/samples/bluetooth/hci_ipc
    BOARD ${SB_CONFIG_NET_CORE_BOARD}
  )
  native_simulator_set_child_images(${DEFAULT_IMAGE} hci_ipc)
endif()

native_simulator_set_final_executable(${DEFAULT_IMAGE})
