# ESC identity

Read-only release: reads existing IDs, never creates IDs, writes flash or saves IDs in browser storage.

CH32V203 and VK035 share the reserved FC00..FFFF page (1024 bytes), separate from settings F000 and calibration F800. The linker reservation is NOLOAD; firmware binaries are not changed.

Format 2 is 24 bytes (three VK035 8-byte program units):
- 0..3: 47 44 49 02 header/version.
- 4..11: uint64 ID, big endian: ASCII GD plus six random bytes (48-bit suffix).
- 12..15: CRC32/ISO-HDLC over bytes 0..11, stored little endian.
- 16..19: A5 5A C3 3C completion marker.
- 20..23: erased padding FF.

Example: raw uint64 0x4744123456789ABC, display GD123456789ABC. Do not convert through JavaScript Number: use bytes or BigInt to retain all 64 bits. Format 1 remains readable without rewrite.

A random 48-bit suffix has a small collision probability; strict fleet-wide uniqueness requires a shared allocator. No automatic allocator is enabled in this release.

Tests: node --experimental-strip-types --test src/esc-identity.test.mjs. Physical FC/ESC validation has not been performed.
