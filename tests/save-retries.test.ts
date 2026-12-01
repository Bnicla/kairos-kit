import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LocalStore } from "@/store/local-fs";
import { createApplication, loadIndex, readMeta, updateMeta, upsertIndexEntry, withApplicationLock } from "@kairos/engine/applications";
import { STORE_IDENTITY, storeIdentity, type Store } from "@kairos/engine/store/types";
import { hasUnderSection, insertUnderSection } from "@kairos/engine/kb/experience";

/**
 * A save that is called a second time (its answer was lost on the way back, or
 * the call was repeated) must not write its content twice. Invented names.
 */
describe("a save called again does not write twice", () => {
  const home = mkdtempSync(join(tmpdir(), "kairos-save-retries-"));
  const store = new LocalStore(home);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it("a confirmed fact that a section already holds, word for word, is known to be there", () => {
    const fact = "- Ran the pilot in 3 sites.";
    const body = insertUnderSection("## Deeper detail\n- Old fact. [R]\n\n## Stories\n- A story. [C]\n", "Deeper detail", fact);
    expect(hasUnderSection(body, "Deeper detail", fact)).toBe(true);
    // With its tag written out, and in a block of two lines.
    expect(hasUnderSection(body, "deeper detail", "- Ran the pilot in 3 sites. [C]")).toBe(true);
    expect(hasUnderSection(body, "Deeper detail", "- Ran the pilot in 3 sites.\n- Old fact. [R]")).toBe(true);
    // Not there: another fact, the same fact under another section, a section that does not exist, a block with one new line.
    expect(hasUnderSection(body, "Deeper detail", "- Ran the pilot in 4 sites.")).toBe(false);
    expect(hasUnderSection(body, "Stories", fact)).toBe(false);
    expect(hasUnderSection(body, "Skills note", fact)).toBe(false);
    expect(hasUnderSection(body, "Deeper detail", "- Ran the pilot in 3 sites.\n- Signed 20 partners.")).toBe(false);
    expect(hasUnderSection(body, "Deeper detail", "  ")).toBe(false);
  });

  it("the same note on the same status as the last event is not written a second time; another note is", async () => {
    const app = await createApplication(store, { company: "Brightwater Systems", role: "Analyst", snapshotMarkdown: "# A posting\nAn invented posting.", source_url_unavailable: true } as never);
    const notes = async () => ((await readMeta(store, app.id))!.status_history ?? []).map((e) => `${e.status}:${e.note ?? ""}`);
    await updateMeta(store, app.id, { status: "interviewing" }, { statusNote: "Recruiter call booked" });
    await updateMeta(store, app.id, { status: "interviewing" }, { statusNote: "Recruiter call booked" });
    expect((await notes()).filter((n) => n === "interviewing:Recruiter call booked")).toHaveLength(1);
    await updateMeta(store, app.id, { status: "interviewing" }, { statusNote: "Second call booked" });
    await updateMeta(store, app.id, { status: "interviewing" }, { statusNote: "Recruiter call booked" });
    // The same note after another event is an event of its own.
    expect(await notes()).toEqual(expect.arrayContaining(["interviewing:Second call booked"]));
    expect((await notes()).filter((n) => n === "interviewing:Recruiter call booked")).toHaveLength(2);
  });

  it("two saves of one application run one after the other, and saves of two applications do not wait for each other", async () => {
    const order: string[] = [];
    const step = (name: string, ms: number) => async () => {
      order.push(`${name} starts`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name} ends`);
      return name;
    };
    const results = await Promise.all([withApplicationLock(store, "one", step("first", 30)), withApplicationLock(store, "one", step("second", 1)), withApplicationLock(store, "other", step("apart", 1))]);
    expect(results).toEqual(["first", "second", "apart"]);
    expect(order.indexOf("first ends")).toBeLessThan(order.indexOf("second starts"));
    expect(order.indexOf("apart ends")).toBeLessThan(order.indexOf("first ends"));
    // A save that fails does not hold the next one.
    await expect(withApplicationLock(store, "one", async () => Promise.reject(new Error("stopped")))).rejects.toThrow("stopped");
    expect(await withApplicationLock(store, "one", async () => "after")).toBe("after");
  });
});

/**
 * The tool server hands the engine one stand-in for whichever store the call in progress uses. The queues
 * that keep two writers of one folder apart must be per store, or every user of a process that serves
 * several waits behind the one whose storage is slow.
 */
describe("two stores behind one stand-in are two stores", () => {
  /** A store in memory whose writes can be held. */
  function memoryStore() {
    const files = new Map<string, string>();
    let hold: Promise<void> | null = null;
    const store = {
      listFiles: async () => [],
      listFolders: async () => [],
      readFile: async (p: string[]) => files.get(p.join("/")) ?? null,
      readBinary: async () => null,
      writeFile: async (p: string[], c: string) => {
        if (hold) await hold;
        files.set(p.join("/"), c);
        return p.join("/");
      },
      writeBinary: async (p: string[]) => p.join("/"),
      readJson: async (p: string[]) => JSON.parse(files.get(p.join("/")) ?? "null"),
      writeJson: async (p: string[], d: unknown) => store.writeFile(p, JSON.stringify(d)),
    } as unknown as Store;
    return { store, files, holdWrites: (until: Promise<void>) => (hold = until) };
  }

  it("a write of one user's list of applications that does not end does not hold another user's", async () => {
    const slow = memoryStore();
    const quick = memoryStore();
    // As in the tool server: the store in use is the one of the call in progress.
    const inUse = new AsyncLocalStorage<Store>();
    const standIn = new Proxy({} as Store, {
      get: (_t, prop) => {
        const current = inUse.getStore()!;
        if (prop === STORE_IDENTITY) return current;
        const value = (current as unknown as Record<PropertyKey, unknown>)[prop];
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(current) : value;
      },
    });
    expect(inUse.run(slow.store, () => storeIdentity(standIn))).toBe(slow.store);
    expect(storeIdentity(quick.store)).toBe(quick.store);
    const entry = (company: string) => ({ id: `2026-11-10_${company.toLowerCase()}_analyst`, company, role: "Analyst", status: "captured", captured_at: "2026-11-10T10:00:00.000Z" }) as never;
    let release!: () => void;
    slow.holdWrites(new Promise<void>((r) => (release = r)));
    const held = inUse.run(slow.store, () => upsertIndexEntry(standIn, entry("Brightwater")));
    // The second user's call, through the same stand-in.
    const done = await Promise.race([inUse.run(quick.store, () => upsertIndexEntry(standIn, entry("Quillmere"))).then(() => "written"), new Promise((r) => setTimeout(() => r("waiting"), 300))]);
    expect(done).toBe("written");
    expect((await loadIndex(quick.store)).applications.map((a) => a.company)).toEqual(["Quillmere"]);
    expect((await loadIndex(slow.store)).applications).toEqual([]);
    release();
    await held;
    expect((await loadIndex(slow.store)).applications.map((a) => a.company)).toEqual(["Brightwater"]);
    expect((await loadIndex(quick.store)).applications.map((a) => a.company)).toEqual(["Quillmere"]);
  });
});
