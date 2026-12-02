import { settings } from "@devvit/web/server";

import { SETTINGS_DEFAULTS, SETTINGS_RANGES } from "../constants";

export type SettingName = keyof typeof SETTINGS_RANGES;

export interface AppSettings {
  crosspostCount: number;
  crosspostKeep: number;
  postsPerSubreddit: number;
  retentionLimit: number;
}

/** Integer within the range, or the default when the value is missing or not a finite number. */
export function clampSetting(name: SettingName, value: unknown): number {
  const { min, max } = SETTINGS_RANGES[name];
  if (typeof value !== "number" || !Number.isFinite(value)) return SETTINGS_DEFAULTS[name];
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Validation for the settings endpoints: a whole number inside the range. */
export function validateSetting(
  name: SettingName,
  value: unknown,
): { success: true } | { success: false; error: string } {
  const { min, max } = SETTINGS_RANGES[name];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    return { success: false, error: `Enter a whole number from ${min} to ${max}.` };
  }
  return { success: true };
}

export type SettingsReader = (name: SettingName) => Promise<unknown>;

const devvitReader: SettingsReader = (name) => settings.get<number>(name);

/** Reads the Settings at call time so changes apply on the next run (Requirement 7.8). */
export async function readSettings(read: SettingsReader = devvitReader): Promise<AppSettings> {
  const [crosspostCount, crosspostKeep, postsPerSubreddit, retentionLimit] = await Promise.all([
    read("crosspostCount"),
    read("crosspostKeep"),
    read("postsPerSubreddit"),
    read("retentionLimit"),
  ]);
  const count = clampSetting("crosspostCount", crosspostCount);
  const keep = clampSetting("crosspostKeep", crosspostKeep);
  return {
    crosspostCount: count,
    crosspostKeep: keep === 0 ? 0 : Math.max(count, keep),
    postsPerSubreddit: clampSetting("postsPerSubreddit", postsPerSubreddit),
    retentionLimit: clampSetting("retentionLimit", retentionLimit),
  };
}
