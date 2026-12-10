# ESC identity

Ordinary reads and Save never allocate IDs. Send default config writes and verifies the selected ESC settings first, then creates a random 64-bit ID if the reserved page has no valid ID. A valid existing ID is returned unchanged. As explicitly requested, invalid contents (including damaged GD records) are replaced: this page belongs exclusively to identity. A failed or incomplete read still blocks writing. IDs are not saved in browser storage. Each ESC is handled sequentially on its selected 4-way target; direct UART uses the same format. Settings and ID are separate verified writes, not one atomic transaction.

The linker reserves FC00..FFFF (1024 bytes), separate from settings F000 and calibration F800. CH32V203 actually erases only FC00..FCFF (256 bytes), so only that page is read before assignment. Its wire address FC00 maps to physical 0800FC00 in the bootloader. VK035 erases and reads FC00..FFFF (1024 bytes). Writing at FC00 erases the respective page before programming. The linker reservation is NOLOAD; firmware binaries are not changed.

Direct UART reads validate and remove the bootloader CRC16 and ACK before combining chunks. Four-way reads reject replies with incorrect payload lengths. ID errors include the MCU, physical address, operation and the failed readback offset. Hardware behaviour must still be verified on a real ESC; a passing simulated transport test does not establish that the user's particular failure has been resolved.

## CH32 address and command audit

Verified against the local esc-firmware, esc-bootloader and dependencies sources:

| Data | Wire/linker offset | CH32 physical address |
| --- | --- | --- |
| Board descriptor, `.device_type` | EFE0 | 0800EFE0 |
| Settings, `.eeprom` | F000 | 0800F000 |
| Bootloader version byte | F002 | 0800F002 |
| Firmware major/minor bytes | F003/F004 | 0800F003/0800F004 |
| Oscillator calibration reservation | F800 | 0800F800 |
| Identity record | FC00 | 0800FC00 |

`dependencies/common/esc/esc_sectors.ld` defines the descriptor as EEPROM minus 32 and `_flash_rw_offset = 0x08000000`. `esc-bootloader/firmware/main.c` handles SET_ADDRESS (FF) as `FLASH_START + (rxBuffer[2] << 8 | rxBuffer[3])`; PROG_FLASH (01) calls `save_flash_nolib` with that physical address and the SET_BUFFER (FE) payload. The same function writes settings and identity. WCH `save_flash_nolib` erases on a 256-byte boundary and calls `FLASH_ProgramPage_Fast` on the containing page. Thus a 24-byte write at FC00 erases FC00..FCFF, not the settings page F000..F0FF.

Through an FC, `writeSettings` selects an ESC with DeviceInitFlash (37), then sends DeviceWrite (3B) at F000. ID assignment uses the same DeviceWrite at FC00, followed by DeviceRead (3A) for verification. Plain UART uses SET_ADDRESS, SET_BUFFER, payload and PROG_FLASH directly. `esc-firmware/firmware/src/main.c::saveEEpromSettings` also uses `save_flash_nolib`, with `_eeprom_start_addr + _flash_rw_offset`; its EEPROM union in `firmware/inc/eeprom.h` is 192 bytes (the configurator handles 184 setting bytes).

The bundled WCH HEX releases 2.0.0 through 2.4.0 contain no records at FC00..FFFF. This proves those images do not populate the ID reservation, but does not prove what a particular production programmer left there. A nonempty-page error occurs before DeviceWrite, so it is not evidence that the bootloader refused FC00.

Format 2 is 24 bytes (three VK035 8-byte program units):
- 0..3: 47 44 49 02 header/version.
- 4..11: uint64 ID, big endian: ASCII GD plus six random bytes (48-bit suffix).
- 12..15: CRC32/ISO-HDLC over bytes 0..11, stored little endian.
- 16..19: A5 5A C3 3C completion marker.
- 20..23: erased padding FF.

Example: raw uint64 0x4744123456789ABC, display GD123456789ABC. Do not convert through JavaScript Number: use bytes or BigInt to retain all 64 bits. Format 1 remains readable without rewrite.

A random 48-bit suffix has a small collision probability; strict fleet-wide uniqueness requires a shared allocator. New IDs use six cryptographically random bytes from Web Crypto. No central registry is used.

Tests: node --experimental-strip-types --test src/esc-identity.test.mjs. Physical FC/ESC validation has not been performed.
