import { LOCALES, STYLES } from "@mdbase-writer/core/styles";
import { fetchPreviewAsset } from "../async.js";

// Styles and locales are fetched, not bundled: only the worker needs most of them.
const cslUrls = import.meta.glob("../../../../packages/core/assets/csl/*.{csl,xml}", { query: "?url", import: "default", eager: true }) as Record<string, string>;
const cslUrl = (file: string) => cslUrls[`../../../../packages/core/assets/csl/${file}`] ?? "";
let stylesPromise: Promise<{ styles: Map<string, string>; locales: Map<string, string> }> | undefined;
export function loadStyles() {
  stylesPromise ??= (async () => {
    const text = (url: string) => fetchPreviewAsset(url).then((r) => r.text());
    const [styles, locales] = await Promise.all([
      Promise.all(STYLES.map((s) => text(cslUrl(`${s.id}.csl`)))),
      Promise.all(LOCALES.map((l) => text(cslUrl(`locales-${l}.xml`)))),
    ]);
    return {
      styles: new Map(STYLES.map((s, i) => [s.id, styles[i] ?? ""])),
      locales: new Map(LOCALES.map((l, i) => [l, locales[i] ?? ""])),
    };
  })().catch((error: unknown) => { stylesPromise = undefined; throw error; });
  return stylesPromise;
}
