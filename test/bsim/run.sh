#!/usr/bin/env bash
# Runs the station and the tester on BabbleSim's simulated radio; fails unless the tester passes
set -euo pipefail

station_executable=$1
tester_executable=$2
simulation_id=fyrmira_station
simulated_microseconds=60e6
tester_log=$(mktemp)

cd "$BSIM_OUT_PATH/bin"
./bs_2G4_phy_v1 -s="$simulation_id" -D=2 -sim_length="$simulated_microseconds" &
# Real AES-CCM: the nRF54L15 model's stand-in cipher drops the last 4 bytes of each encrypted packet
"$station_executable" -s="$simulation_id" -d=0 -RealEncryption=1 &
"$tester_executable" -s="$simulation_id" -d=1 -RealEncryption=1 | tee "$tester_log"
wait
grep -q 'PASS$' "$tester_log"
