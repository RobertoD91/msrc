# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

MSRC (Multi Sensor for RC) is a telemetry system for RC models running on the **RP2040** microcontroller (FreeRTOS + Pico SDK). Firmware reads sensors (ESC, GPS, barometer, analog, fuel) and transmits telemetry to an RC receiver over one of ~19 protocols. It is configured by three clients that all share the same binary `config_t` struct and USB protocol:

- `msrc_gui/` — Qt desktop app (MSRC Link), qmake project, builds with Qt 5 or 6 (CI uses 6.8) + QtSerialPort
- `msrc_gui_web/` — web configurator (vanilla JS, Web Serial/WebUSB, PWA; no build step)
- `lua/MSRC.lua` — OpenTX/EdgeTX script for wireless config via SmartPort maintenance frames

A detailed companion document lives at `.github/copilot-instructions.md` (GPIO pinout table, USB command table, Smart ESC internals, per-file GUI notes). Keep both documents updated together.

## Build Commands

```sh
# Firmware (requires Pico SDK + ARM GCC toolchain; submodule needed: git submodule update --init)
cd board && mkdir -p build && cd build
cmake .. && make -j$(nproc)
# Output: build/project/MSRC-RP2040.uf2  (flash via BOOTSEL drag-and-drop or picotool)

# Desktop GUI
cd msrc_gui && qmake && make

# Web GUI — static files only, serve and open in Chrome/Edge
cd msrc_gui_web && python3 -m http.server 8080
```

Version strings come from `git describe --tags`, injected as the `PROJECT_VERSION` define in both firmware and GUI — build from a clone with tags fetched.

## Testing

There is no firmware test suite. Options:

- **Struct layout test** (the only automated test): `cd msrc_gui_web && node test/verify_layout.js` — verifies the JS `config_t` serialization matches the C struct offsets (224 bytes, checks 29 offsets + full encode/decode roundtrip). Run it whenever `config_t` changes.
- **Simulation defines**: compile firmware with `SIM_SENSORS` / `SIM_RX` to inject fake sensor/receiver data without hardware.
- **Runtime debug**: `debug(...)` macro output streams over USB when enabled (runtime flag via USB command `0x30 0x33`, not compile-time).

Formatting: clang-format, Google style, 4-space indent, 120-column limit (`.clang-format`).

## Architecture

```
main.c  →  protocol task (priority 3-4)  →  set_config()  →  sensor tasks (priority 2)
  ├── usb_task (priority 1)     GUI ↔ board binary protocol
  ├── led_task (priority 1)     WS2812 on GPIO 16
  └── dbg_task (priority 1)     Ring-buffer debug output
```

- **Data flow**: sensor tasks write to `malloc`'d shared `float *` pointers; protocol tasks read them, format per-protocol, and transmit. **No mutexes** — relies on aligned 32-bit atomic writes on Cortex-M0+.
- **Startup**: `main.c` reads `config_t` from flash and creates one protocol task (switch on `config->rx_protocol`). The protocol's `set_config()` then allocates the float pointers and spawns sensor tasks based on enabled sensors, waiting for each with `ulTaskNotifyTake(pdTRUE, portMAX_DELAY)`.
- **UART notification model**: ISRs push bytes into FreeRTOS queues; after a packet-gap timeout they call `vTaskNotifyGiveIndexedFromISR(..., 1, ...)`. Tasks block on `ulTaskNotifyTakeIndexed(1, ...)` (notification index 1 = UART data).
- **Protocol models**: request/response (SmartPort, IBUS, XBUS, SBUS, SRXL, Hitec, Multiplex, JetiEx, Sanwa, HOTT, JR DMSS — block until the receiver polls) vs. periodic push (CRSF, GHST, FBUS, FPort — `vTaskDelay()` loop). SmartPort additionally implements a maintenance mode (frame commands `0x30`/`0x31`/`0x32`) that lets the Lua script get/set individual config fields by `data_id`.
- **FreeRTOS specifics**: time slicing is disabled — equal-priority tasks never round-robin; each must yield. Tick = 2ms. Priorities: 4 = latency-sensitive (SmartPort, FPort, FBUS, Smart ESC), 3 = other protocols, 2 = sensors, 1 = USB/LED/debug.
- **PIO** (`board/project/pio/`): soft UART RX/TX (GPS), Castle Link, edge capture (PWM sensors), I2C slave (XBUS), WS2812. `.pio` files compile to headers via `pico_generate_pio_header()`.

### Key directories

| Path | Purpose |
|------|---------|
| `board/project/protocol/` | Receiver protocol implementations |
| `board/project/sensor/` | Sensor drivers (ESC variants, GPS, baro, analog, fuel, GPIO, Smart ESC) |
| `board/project/pio/` | PIO programs (.pio + C wrappers) |
| `board/project/` | Core: main.c, config, uart, usb, led, common utilities, constants.h |
| `include/shared.h` | **Shared between firmware, GUI, and web app** — all enums and `config_t` |
| `case/` | 3D-printable case files (not code) |

## The Config System — Most Important Cross-Cutting Concern

`config_t` (defined in `include/shared.h`) is serialized raw — as struct bytes — over USB, in `.cfg` files, and into RP2040 flash (offset 768KB). Four codebases depend on its exact byte layout. When changing it:

1. Append new fields **in place of `spare` fields** (consume a spare) to preserve layout; mind alignment.
2. Bump `CONFIG_VERSION` in `board/project/config.h` and update defaults in `config.c` (`config_forze_write()`).
3. Update the desktop GUI: `setUiFromConfig()` **and** `getConfigFromUi()` in `msrc_gui/mainwindow.cpp` (the bidirectional config↔UI mapping), plus widgets in `mainwindow.ui`.
4. Update the web GUI: field list in `msrc_gui_web/js/config_struct.js` (offsets are computed from declaration order + natural alignment), mapping in `js/ui.js`, and run `node test/verify_layout.js`.
5. For Lua-configurable fields: assign a SmartPort `data_id` (0x5101–0x5152, noted as comments in `shared.h`), handle it in `smartport.c` maintenance mode, add an entry in `lua/MSRC.lua`.
6. `shared.h` has parallel `#ifdef __cplusplus` and C enum blocks — **update both in sync**.

USB protocol (115200/8N1 CDC, header byte `0x30`): `0x30`=write config, `0x31`=request config, `0x32`=config response, `0x33`/`0x34`=debug on/off, `0x35`=force default config. Implemented in `board/project/usb.c`, `msrc_gui/mainwindow.cpp`, and `msrc_gui_web/js/serial.js`.

## Adding a New Sensor (pattern: `board/project/sensor/esc_hw3.c`)

1. Define a parameter struct in the header: config fields + `float *` output pointers (allocated by the protocol layer).
2. Task function: copy the parameter struct locally, signal readiness with `xTaskNotifyGive(context.receiver_task_handle)`, init outputs to 0, then loop reading hardware, applying `get_average()`, writing to `*parameter.value`.
3. Wire into each protocol's `set_config()`: `malloc(sizeof(float))` per output, `xTaskCreate(...)`, then `ulTaskNotifyTake(pdTRUE, portMAX_DELAY)`.
4. Add the `.c` file to `board/project/sensor/CMakeLists.txt`.
5. Define `STACK_MY_SENSOR` in `constants.h`.

## Adding a New Protocol (pattern: `board/project/protocol/ibus.c`)

1. `set_config()` creates sensor tasks per enabled config; main task inits UART (`uart0_begin()`), then loops (request/response or periodic push).
2. Register in `main.c` switch; add to `rx_protocol_t` in `shared.h` (both enum blocks).
3. Add to the GUI receiver combo (`msrc_gui/mainwindow.cpp`) and its visibility logic in `on_cbReceiver_currentTextChanged()`; mirror in the web GUI (`index.html` option + `js/ui.js` `updateVisibility()`).

## Conventions and Gotchas

- **C99 firmware** (no C++); Qt/C++ only in `msrc_gui/`.
- The single global `context_t context` in `main.c` holds all task/queue handles — don't add new globals for IPC.
- Averaging: exponential moving average `get_average(alpha, prev, new)`; UI exposes "elements n", stored as `alpha = 2/(n+1)`.
- Wire-format structs are `__attribute__((packed))`; use `swap_16()`/`swap_32()` from `common.h` for byte order.
- Sensor timeout: `add_alarm_in_ms()` callbacks zero values on data loss.
- GPIO assignments live in `board/project/constants.h` — check the pinout table in `.github/copilot-instructions.md` before reusing any pin.
- Debug over SWD probe: remap stdio uart in `constants.h` and toggle `pico_enable_stdio_usb`/`pico_enable_stdio_uart` in `board/project/CMakeLists.txt`.
