import { open } from "node:fs/promises";
import { join } from "node:path";

// Local, reviewed evidence only. No credentials, account identifiers or uploads.
export async function readResetObservations(path = join(process.env.LOCALAPPDATA || "", "CodexModelPicker/reset-timing-observations.json")) {
  let handle;
  try {
    handle = await open(path, "r");
    if ((await handle.stat()).size > 128 * 1024) throw new Error("Observation file too large");
    const data = JSON.parse(await handle.readFile("utf8"));
    if (data.version !== 1 || !Array.isArray(data.observations)) throw new Error("Invalid observation schema");
    return { observations: data.observations.slice(0, 100), ok: true };
  } catch (error) {
    return { observations: [], ok: false, detail: error.code === "ENOENT" ? "尚无本地观测" : "本地观测不可读" };
  } finally { await handle?.close(); }
}
