# ESC identity

Ordinary reads and Save never allocate IDs. Send default config writes and verifies the selected ESC settings first, then creates a random 64-bit ID only if the entire reserved page is erased. A valid existing ID is returned unchanged. IDs are not saved in browser storage. Each ESC is handled sequentially on its selected 4-way target; direct UART uses the same format. Settings and ID are separate verified writes, not one atomic transaction.

CH32V203 and VK035 share the reserved FC00..FFFF page (1024 bytes), separate from settings F000 and calibration F800. The linker reservation is NOLOAD; firmware binaries are not changed.

Format 2 is 24 bytes (three VK035 8-byte program units):
- 0..3: 47 44 49 02 header/version.
- 4..11: uint64 ID, big endian: ASCII GD plus six random bytes (48-bit suffix).
- 12..15: CRC32/ISO-HDLC over bytes 0..11, stored little endian.
- 16..19: A5 5A C3 3C completion marker.
- 20..23: erased padding FF.

Example: raw uint64 0x4744123456789ABC, display GD123456789ABC. Do not convert through JavaScript Number: use bytes or BigInt to retain all 64 bits. Format 1 remains readable without rewrite.

A random 48-bit suffix has a small collision probability; strict fleet-wide uniqueness requires a shared allocator. New IDs use six cryptographically random bytes from Web Crypto. No central registry is used.

Tests: node --experimental-strip-types --test src/esc-identity.test.mjs. Physical FC/ESC validation has not been performed.
