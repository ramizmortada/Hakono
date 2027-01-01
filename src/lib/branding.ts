declare const __APP_NAME__: string | undefined;

/** Display name of the application, injected from `src-tauri/tauri.conf.json` (`productName`). */
export const APP_NAME =
  typeof __APP_NAME__ === "string" && __APP_NAME__.trim().length > 0
    ? __APP_NAME__
    : "Hakono";

/** Lowercase URL/filename-safe slug derived from `APP_NAME`. */
export const APP_NAME_SLUG =
  APP_NAME.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "app";
