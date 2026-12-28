/** Muse's production stages in boot-step order, each drawn as a ds-bot [shape, ink]. */
export declare const BOOT_CAST_STAGES: readonly (readonly [string, string])[]

/** @returns Source text of renderer/boot-cast.js: ink pairs (light, dark), stage drawings, and the rigged Muse spider. */
export declare function renderBootCast(): string
