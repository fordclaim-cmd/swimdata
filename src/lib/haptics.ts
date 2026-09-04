import { isNative } from "@/lib/native";

// Cached so two haptics fired in the same tick (e.g. a light tick right
// before a medium one) share a single dynamic import of the plugin rather
// than racing two concurrent `import()` calls for the same specifier.
let haptics: Promise<typeof import("@capacitor/haptics")> | undefined;

async function impact(style: "Light" | "Medium") {
  if (!isNative()) return;
  try {
    haptics ??= import("@capacitor/haptics");
    const { Haptics, ImpactStyle } = await haptics;
    await Haptics.impact({ style: ImpactStyle[style] });
  } catch {
    // Simulator and some devices have no haptic engine. Never surface this.
  }
}

/** Small tick: pull-to-refresh crossed the threshold, a photo landed. */
export function hapticLight(): void { void impact("Light"); }

/** Firmer tap: a visit was completed. */
export function hapticMedium(): void { void impact("Medium"); }
