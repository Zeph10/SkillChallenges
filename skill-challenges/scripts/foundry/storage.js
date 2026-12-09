/**
 * GM-only persistence. Each run and the template library live in their own JournalEntry (no player ownership),
 * inside one folder. The payload is sealed with AES-GCM (see core/crypto.js) because Foundry sends world documents
 * to every client; only GMs hold the key, in their user-scoped setting.
 */
import { MODULE_ID, FLAG, Q, docClass } from "./constants.js";
import { generateKey, seal, open, plain, fingerprint } from "../core/crypto.js";
import { migrateRun } from "../core/persistence.js";
import { migrateTemplate } from "../core/schema.js";

const FOLDER_NAME = "Skill Challenges (GM data)";
const NONE = () => CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE;

export class Store {
  key = null;

  get encrypt() {
    return game.settings.get(MODULE_ID, "encryptStorage");
  }

  /** Make sure this GM has the key. Ask another online GM first; create one only for a brand-new world. */
  async ensureKey() {
    if (!game.user.isGM) return false;
    let key = game.settings.get(MODULE_ID, "gmKey");
    const fp = game.settings.get(MODULE_ID, "keyFingerprint");
    if (key && (!fp || (await fingerprint(key)) === fp)) { this.key = key; if (!fp) await game.settings.set(MODULE_ID, "keyFingerprint", await fingerprint(key)); return true; }
    for (const u of game.users.filter(u => u.isGM && u.active && u.id !== game.user.id)) {
      try {
        const got = await u.query(Q.key, {}, { timeout: 8000 });
        if (got?.key && (!fp || (await fingerprint(got.key)) === fp)) {
          await game.settings.set(MODULE_ID, "gmKey", got.key);
          this.key = got.key;
          return true;
        }
      } catch (e) { console.warn(`${MODULE_ID} | key request failed`, e); }
    }
    if (!fp && !this.hasSealedData()) {
      key = await generateKey();
      await game.settings.set(MODULE_ID, "gmKey", key);
      await game.settings.set(MODULE_ID, "keyFingerprint", await fingerprint(key));
      this.key = key;
      return true;
    }
    this.key = null;
    return false;
  }

  hasSealedData() {
    return game.journal.some(j => j.getFlag(FLAG, "envelope")?.alg === "AES-GCM");
  }

  async importKey(text) {
    const key = String(text).trim();
    const fp = game.settings.get(MODULE_ID, "keyFingerprint");
    if (fp && (await fingerprint(key)) !== fp) throw new Error("That key does not match this world's data.");
    await game.settings.set(MODULE_ID, "gmKey", key);
    this.key = key;
  }

  async folder() {
    let f = game.folders.find(x => x.type === "JournalEntry" && x.getFlag(FLAG, "kind") === "data");
    if (!f) f = await docClass("Folder").create({ name: FOLDER_NAME, type: "JournalEntry", flags: { [FLAG]: { kind: "data" } } });
    return f;
  }

  async pack(value) {
    if (!this.encrypt) return plain(value);
    if (!this.key) throw new Error("The Skill Challenges GM key is missing on this client.");
    return seal(this.key, value);
  }

  async unpack(env) {
    if (!env) return null;
    if (env.alg === "none") return env.data;
    if (!this.key) throw new Error("The Skill Challenges GM key is missing on this client.");
    return open(this.key, env);
  }

  async doc(kind, id = null, name = "") {
    const existing = game.journal.find(j => j.getFlag(FLAG, "kind") === kind && (id === null || j.getFlag(FLAG, "id") === id));
    if (existing) return existing;
    const folder = await this.folder();
    return docClass("JournalEntry").create({
      name, folder: folder.id,
      ownership: { default: NONE() },
      flags: { [FLAG]: { kind, id } }
    });
  }

  async loadLibrary() {
    const j = game.journal.find(x => x.getFlag(FLAG, "kind") === "library");
    const data = j ? await this.unpack(j.getFlag(FLAG, "envelope")) : null;
    const templates = (data?.templates ?? []).map(t => migrateTemplate(t).template);
    return { templates };
  }

  async saveLibrary(lib) {
    const j = await this.doc("library", null, "Skill Challenges: library");
    await j.update({ [`flags.${FLAG}.envelope`]: await this.pack({ templates: lib.templates }) }, { diff: false });
  }

  runDocs() {
    return game.journal.filter(j => j.getFlag(FLAG, "kind") === "run");
  }

  async loadRun(runId) {
    const j = this.runDocs().find(x => x.getFlag(FLAG, "id") === runId);
    if (!j) return null;
    const raw = await this.unpack(j.getFlag(FLAG, "envelope"));
    return raw ? migrateRun(raw).run : null;
  }

  async loadAllRuns() {
    const out = [];
    for (const j of this.runDocs()) {
      try {
        const raw = await this.unpack(j.getFlag(FLAG, "envelope"));
        if (raw) out.push(migrateRun(raw).run);
      } catch (e) {
        console.error(`${MODULE_ID} | could not open run ${j.name}`, e);
      }
    }
    return out;
  }

  async saveRun(run) {
    const j = await this.doc("run", run.id, `Skill challenge run: ${run.name}`);
    // the undo stack is session-local; history is in the log
    const stored = { ...run, undo: run.undo.slice(-10) };
    await j.update({ [`flags.${FLAG}.envelope`]: await this.pack(stored), [`flags.${FLAG}.status`]: run.status }, { diff: false });
  }

  async deleteRun(runId) {
    const j = this.runDocs().find(x => x.getFlag(FLAG, "id") === runId);
    if (j) await j.delete();
  }

  /** Re-seal everything (after turning encryption on or off). */
  async reseal() {
    const lib = await this.loadLibrary();
    const runs = await this.loadAllRuns();
    await this.saveLibrary(lib);
    for (const r of runs) await this.saveRun(r);
  }
}

export const store = new Store();
