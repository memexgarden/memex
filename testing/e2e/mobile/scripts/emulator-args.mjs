/**
 * `shared`: several emulators can run the same AVD if all of them are
 * read-only. Each one then discards its changes when it stops.
 *
 * Arguments for a headless test emulator. Two cores keep one emulator from
 * taking half of the Mac. The scenarios use no camera and no sound.
 */
export function emulatorArgs({ avd, port, shared = false }) {
  return [
    "-avd",
    avd,
    "-port",
    String(port),
    "-cores",
    "2",
    "-no-window",
    "-no-audio",
    "-no-boot-anim",
    "-no-metrics",
    "-camera-back",
    "none",
    "-camera-front",
    "none",
    "-no-snapshot-save",
    // Without a window the emulator draws on the processor, with many threads
    // that `-cores` does not limit. Every Mac has a graphics chip.
    ...(process.platform === "darwin" ? ["-gpu", "host"] : []),
    ...(shared ? ["-read-only"] : []),
  ];
}
