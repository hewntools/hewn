// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets (ABI 2.3; a widget the tool draws itself, ABI 2.8) and Home: running a widget, the gallery, and the
// owner's layout. The templates, a layout's filling and their checks are ../widgets.ts.
import { type Agent, requireOwner, requireScope } from "../auth.ts";
import { PlatformError } from "../errors.ts";
import { abiAtLeast, actsInOwnersName, compileSchema, opKey, refreshMs, schemaErrors, WIDGET_SIZES, type WidgetManifest, type WidgetSize, widgetOf } from "../manifest.ts";
import { text } from "../files.ts";
import { localOf } from "../local.ts";
import type { Files } from "../ports.ts";
import { type OwnWidgetOutput, ownViews, parseLayout, viewErrors, viewFor, type WidgetOutput } from "../widgets.ts";
import { randomToken, sha256 } from "../sha256.ts";
import type { BuildView } from "./builds.ts";
import type { ChangesView } from "./changes.ts";
import { Domain } from "./context.ts";
import type { Registry } from "../registry.ts";

/**
 * A version's layout files as read (`parseLayout`), kept with the version's files: they never change, and they go when
 * Hewn lets the version's files go. By layout file and offered sizes, which is all the reading depends on.
 */
const layoutsRead = new WeakMap<Files, Map<string, ReturnType<typeof parseLayout>>>();
/** What has been read of a version's layouts so far, to look at and not to change (a test's way to see it is read once). */
export const layoutsReadOf = (files: Files): ReadonlyMap<string, ReturnType<typeof parseLayout>> | undefined => layoutsRead.get(files);

/** The biggest of the sizes a widget offers: where one placed at a size it no longer offers goes. */
const biggest = (sizes: readonly string[]) => [...WIDGET_SIZES].reverse().find((s) => sizes.includes(s))!;

export class Widgets extends Domain {
  /**
   * Per placed widget's cached view: the change it shows everything up to (platform/changes.ts), since Hewn started.
   * Written with the cache by any run of a placed widget's key (an agent's, a preview with the same input), so the two
   * never disagree; a Home refresh adds the key, and saving Home's layout drops the keys it no longer places.
   */
  private seen = new Map<string, number>();
  /** The owner's time zone and language each cached view was drawn in: a view drawn in others is stale (Settings changed). */
  private drawnIn = new Map<string, string>();
  private localKey = () => { const l = localOf({ timeZone: this.platform.timezone(), locale: this.platform.locale() }); return `${l.timeZone} ${l.locale}`; };

  /**
   * Run a widget: its read operation, read-only, without a model, and its output checked against
   * the template it names. A widget the tool draws itself (`layout`) returns data, and Hewn fills its
   * layout file with it for each size it offers. The owner's widgets (Home) run as the widget's own identity
   * (`widget:<capability>/<name>`, that one operation only); an agent's run under its own grants.
   * The view is cached per widget and input, so Home can draw the last one at once.
   */
  async widget(agent: Agent, capabilityId: string, name: string, input: Record<string, unknown> = {}): Promise<WidgetResult> {
    requireScope(agent, "invoke");
    this.visibleActive(agent, capabilityId);
    const manifest = this.activeManifest(capabilityId);
    const w = widgetOf(manifest, name);
    if (!w || !abiAtLeast(manifest, "2.3")) throw new PlatformError("not_found", `${capabilityId} has no widget ${name}`);
    const [op, v] = w.operation.split("@");
    const principal: Agent = agent.kind === "user" ? { id: `widget:${capabilityId}/${name}`, kind: "widget", scopes: new Set(["invoke"]), capabilities: new Set([capabilityId]) } : agent;
    const key = widgetKey(capabilityId, name, input);
    const seen = this.platform.changes.now();
    // Taken before the run, as the operation and the drawing read them: Settings changed during it leave the view stale.
    const drawnIn = this.localKey();
    try {
      const r = await this.platform.invoke(principal, { capabilityId, operation: op, operationVersion: Number(v), input }, [principal.id], Date.now() + WIDGET_DEADLINE_MS, { readOnly: true });
      const view = w.layout ? await this.drawn(capabilityId, w, r.result) : (r.result as WidgetOutput);
      const problems = w.layout ? [] : viewErrors(view);
      if (problems.length) throw new PlatformError("invalid_output", `widget ${name} returned something no template can draw`, problems);
      this.registry.putWidgetView(key, capabilityId, view);
      this.drawnIn.set(key, drawnIn);
      if (this.seen.has(key)) this.seen.set(key, seen);
      return { capabilityId, widget: name, title: w.title, view, at: new Date().toISOString() };
    } catch (e) {
      this.registry.putWidgetError(key, capabilityId, (e as Error).message);
      throw e;
    }
  }

  /**
   * A widget the tool draws itself: its layout file (the live version's) filled with what its operation returned.
   * The file is read once for a version (`layoutsRead`): every redraw and every widgets_show comes through here.
   */
  private async drawn(capabilityId: string, w: WidgetManifest, data: unknown): Promise<OwnWidgetOutput> {
    const { files } = await this.loadVersion(capabilityId, this.registry.getCapability(capabilityId)!.activeVersion!);
    const file = files[w.layout!];
    if (!file) throw new PlatformError("invalid_output", `widget ${w.name}: the tool has no ${w.layout}`);
    let read = layoutsRead.get(files);
    if (!read) layoutsRead.set(files, (read = new Map()));
    const key = `${w.layout}\n${w.sizes.join(",")}`;
    if (!read.has(key)) read.set(key, parseLayout(text(file), w.sizes, w.layout));
    const { layout, errors } = read.get(key)!;
    if (!layout) throw new PlatformError("invalid_output", `widget ${w.name}: its layout can't be used`, errors);
    try {
      // Its <time>s in the owner's language and zone, as the operation's own words are (ctx.locale, ctx.timeZone).
      return ownViews(layout, data, w.sizes, localOf({ timeZone: this.platform.timezone(), locale: this.platform.locale() }), abiAtLeast(this.activeManifest(capabilityId), "2.9"));
    } catch (e) {
      throw new PlatformError("invalid_output", `widget ${w.name}: ${(e as Error).message}`);
    }
  }

  /** The widget's last view for this input (and the last refresh's error, if it failed). */
  cachedWidget(owner: Agent, capabilityId: string, name: string, input: Record<string, unknown> = {}) {
    requireOwner(owner);
    return this.registry.widgetCache(widgetKey(capabilityId, name, input));
  }

  /** Every visible capability's widgets, for the "Add widget" gallery and agents' discovery. */
  widgetGallery(agent: Agent): { capabilityId: string; name: string; widgets: (WidgetManifest & { inputSchema: Record<string, unknown> })[] }[] {
    return this.platform.list(agent)
      .map((c) => {
        const m = this.activeManifest(c.id);
        if (!abiAtLeast(m, "2.3")) return { capabilityId: c.id, name: c.name, widgets: [] };
        return { capabilityId: c.id, name: c.name, widgets: (m.widgets ?? []).map((w) => ({ ...w, inputSchema: m.operations.find((o) => opKey(o.name, o.version) === w.operation)?.inputSchema ?? {} })) };
      })
      .filter((c) => c.widgets.length);
  }

  /**
   * Home's folders alone, as homeLayout gives them: what search needs to find a tool by its folder's name, without
   * the widgets' views and the gallery that GET /home carries.
   */
  homeFolders(owner: Agent): HomeFolder[] {
    requireOwner(owner);
    const visible = new Set(this.platform.list(owner).filter((c) => c.kind !== "connection").map((c) => c.id));
    return (this.registry.getKv<HomeEntry[]>(HOME_LAYOUT) ?? []).flatMap((e) => (e.type === "folder" ? folderShown(e, visible) : []));
  }

  /**
   * Home: an ordered layout of capability icons, placed widgets and folders of tools. Icons the layout doesn't name
   * (new capabilities, or no layout yet) are left for the client to append; widgets whose
   * capability is gone are dropped, and those whose widget is gone are kept as `missing`. A folder
   * keeps the tools still there, and is dropped once it has none.
   */
  homeLayout(owner: Agent): HomeEntryView[] {
    requireOwner(owner);
    const visible = new Set(this.platform.list(owner).filter((c) => c.kind !== "connection").map((c) => c.id));
    const out: HomeEntryView[] = [];
    for (const e of this.registry.getKv<HomeEntry[]>(HOME_LAYOUT) ?? []) {
      if (e.type === "folder") {
        out.push(...folderShown(e, visible));
        continue;
      }
      if (!visible.has(e.id)) continue;
      if (e.type === "icon") {
        out.push(e);
        continue;
      }
      const m = this.activeManifest(e.id);
      const w = abiAtLeast(m, "2.3") ? widgetOf(m, e.widget) : undefined;
      const key = widgetKey(e.id, e.widget, e.input ?? {});
      const cached = this.registry.widgetCache(key);
      // Its tool's data changed after the cached view was drawn (or since Hewn started, for one drawn before): Home
      // redraws it at once, whenever it was drawn. So does it when the owner's time zone or Dates changed since.
      const stale = !!cached?.view && (this.platform.changes.dataAt(e.id) > (this.seen.get(key) ?? 0) || (this.drawnIn.has(key) && this.drawnIn.get(key) !== this.localKey()));
      out.push({
        ...e,
        ...(w ? { title: w.title, sizes: w.sizes, refreshMs: refreshMs(w), ...(w.open ? { open: w.open } : {}), ...(w.layout ? { own: true as const } : {}) } : { missing: true }),
        // A widget that no longer offers the placed size (a change made it large-only) shows at its biggest.
        ...(w && !w.sizes.includes(e.size) ? { size: biggest(w.sizes) } : {}),
        view: cached?.view ?? null,
        at: cached?.at ?? null,
        error: cached?.error ?? null,
        ...(stale ? { stale: true as const } : {}),
      });
    }
    return out;
  }

  /**
   * The tools Edit Home's × took off Home, by id: what search marks and a tool's menu away from Home switches, without
   * the widgets' views and the gallery that GET /home carries.
   */
  homeHidden(owner: Agent): string[] {
    requireOwner(owner);
    const visible = new Set(this.platform.list(owner).filter((c) => c.kind !== "connection").map((c) => c.id));
    return (this.registry.getKv<HomeEntry[]>(HOME_LAYOUT) ?? []).flatMap((e) => (e.type === "icon" && e.hidden && visible.has(e.id) ? [e.id] : []));
  }

  /**
   * How Home orders its tools: "az" (alphabetical, around the widgets, which keep their places), or null for the
   * owner's own order, which is also what a Hewn that never chose has (every layout stored before 0.4.17).
   */
  homeSort(owner: Agent): HomeSort | null {
    requireOwner(owner);
    return this.registry.getKv<string>(HOME_SORT) === "az" ? "az" : null;
  }

  /**
   * How far apart Home's tiles stand: "spacious", "between" or "compact". A Hewn that never chose has "between", the
   * default since 0.4.17, roomier than the spacing every Home had before ("compact" keeps that one).
   */
  homeDensity(owner: Agent): HomeDensity {
    requireOwner(owner);
    const d = this.registry.getKv<string>(HOME_DENSITY);
    return d === "spacious" || d === "compact" ? d : "between";
  }

  /**
   * `sort`: "az" or null (the owner's own order); `density`: "spacious", "between" or "compact". Each is left as it is
   * when not given. Nothing is saved when any of them is wrong.
   */
  setHomeLayout(owner: Agent, entries: unknown, sort?: unknown, density?: unknown): HomeEntryView[] {
    requireOwner(owner);
    if (!Array.isArray(entries) || entries.length > 200) throw new PlatformError("invalid_request", "send { entries: [...] } (at most 200)");
    if (sort !== undefined && sort !== null && sort !== "az") throw new PlatformError("invalid_request", 'sort is "az" or null');
    if (density !== undefined && !(HOME_DENSITIES as readonly unknown[]).includes(density)) throw new PlatformError("invalid_request", `density is ${HOME_DENSITIES.map((d) => `"${d}"`).join(", ")}`);
    const listed = this.platform.list(owner);
    const visible = new Set(listed.map((c) => c.id));
    // What a folder may hold: tools, never a connection.
    const tools = new Set(listed.filter((c) => c.kind !== "connection").map((c) => c.id));
    const keys = new Set<string>();
    // The tools that have their place (an icon, or in a folder): each is in one place, the first that names it.
    const inPlace = new Set<string>();
    const clean: HomeEntry[] = [];
    // Widgets already placed, by key: one whose options a later version no longer takes still saves
    // (it shows its error until the owner sets new options), so it can't block moving everything else.
    const placed = new Map((this.registry.getKv<HomeEntry[]>(HOME_LAYOUT) ?? []).flatMap((e) => (e.type === "widget" ? [[e.key, e] as const] : [])));
    for (const raw of entries as Record<string, unknown>[]) {
      if (raw?.type === "folder") {
        const key = String(raw.key ?? "");
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(key) || keys.has(key)) throw new PlatformError("invalid_request", "each folder needs its own key");
        keys.add(key);
        const name = typeof raw.name === "string" ? raw.name.trim() : "";
        if (!name || name.length > 60) throw new PlatformError("invalid_request", "a folder's name is 1 to 60 characters");
        if (!Array.isArray(raw.ids) || !raw.ids.every((x) => typeof x === "string")) throw new PlatformError("invalid_request", 'a folder is { type: "folder", key, name, ids: [...] }');
        // Gone since the page loaded, a connection, or already in its place: left out. A folder left with no tool isn't kept.
        const ids = [...new Set(raw.ids as string[])].filter((id) => tools.has(id) && !inPlace.has(id));
        for (const id of ids) inPlace.add(id);
        if (ids.length) clean.push({ type: "folder", key, name, ids });
        continue;
      }
      const id = String(raw?.id ?? "");
      if (!visible.has(id)) continue; // gone since the page loaded
      if (raw.type === "icon") {
        // hidden: off Home (Edit Home's ×); it still shows in search, and keeps its place.
        if (!inPlace.has(id)) clean.push({ type: "icon", id, ...(raw.hidden === true ? { hidden: true as const } : {}) });
        inPlace.add(id);
        continue;
      }
      if (raw.type !== "widget") throw new PlatformError("invalid_request", 'each entry is { type: "icon", id, hidden? }, { type: "folder", key, name, ids } or { type: "widget", key, id, widget, size, input? }');
      const key = String(raw.key ?? "");
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(key) || keys.has(key)) throw new PlatformError("invalid_request", "each placed widget needs its own key");
      keys.add(key);
      const widget = String(raw.widget ?? "");
      const m = this.activeManifest(id);
      const w = widgetOf(m, widget);
      const size = String(raw.size ?? "");
      const input = raw.input === undefined ? undefined : raw.input;
      if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) throw new PlatformError("invalid_request", `widget ${id}/${widget}: input must be an object`);
      if (w) {
        if (!(w.sizes as string[]).includes(size)) throw new PlatformError("invalid_request", `widget ${id}/${widget} comes in ${w.sizes.join(", ")}, not ${size}`);
        const op = m.operations.find((o) => opKey(o.name, o.version) === w.operation)!;
        const check = compileSchema(op.inputSchema);
        const prev = placed.get(key);
        // Compared as JSON: what the client sends back is what it was given, in the same key order.
        const unchanged = prev?.id === id && prev.widget === widget && JSON.stringify(prev.input ?? {}) === JSON.stringify(input ?? {});
        if (!unchanged && !check(input ?? {})) throw new PlatformError("invalid_request", `widget ${id}/${widget}: input doesn't match ${w.operation}`, schemaErrors(check));
      } else if (!(WIDGET_SIZES as readonly string[]).includes(size)) throw new PlatformError("invalid_request", `unknown size ${size}`);
      // A widget that no longer exists may stay where it is (shown as missing) but can't be placed anew.
      else if (!this.homeLayout(owner).some((e) => e.type === "widget" && e.key === key)) throw new PlatformError("not_found", `${id} has no widget ${widget}`);
      clean.push({ type: "widget", key, id, widget, size: size as WidgetSize, ...(input ? { input: input as Record<string, unknown> } : {}) });
    }
    // Stored in the owner's own order, with A–Z on too: Home shows it in A–Z, and My order brings it back.
    this.registry.setKv(HOME_LAYOUT, clean);
    if (sort === "az") this.registry.setKv(HOME_SORT, "az");
    else if (sort === null) this.registry.deleteKv(HOME_SORT);
    if (density === "between") this.registry.deleteKv(HOME_DENSITY);
    else if (density !== undefined) this.registry.setKv(HOME_DENSITY, density);
    const placedKeys = new Set(clean.flatMap((e) => (e.type === "widget" ? [widgetKey(e.id, e.widget, e.input ?? {})] : [])));
    for (const key of this.seen.keys()) if (!placedKeys.has(key)) this.seen.delete(key);
    for (const key of this.drawnIn.keys()) if (!placedKeys.has(key)) this.drawnIn.delete(key);
    // Icons keep their place in the capability order too (search, agents' lists); a folder's tools where the folder is.
    // With A–Z on, the order Home shows: the tools and folders shown by name, then those hidden from Home.
    const names = new Map(listed.map((c) => [c.id, c.name]));
    const nameOf = (e: HomeEntry) => (e.type === "folder" ? e.name : e.type === "icon" ? (names.get(e.id) ?? "") : "");
    const tiles = clean.filter((e) => e.type !== "widget");
    const order = this.homeSort(owner) !== "az" ? tiles : [...tiles.filter((e) => !(e.type === "icon" && e.hidden)).sort((x, y) => nameOf(x).localeCompare(nameOf(y), undefined, { sensitivity: "base", numeric: true })), ...tiles.filter((e) => e.type === "icon" && e.hidden)];
    this.registry.setHomeOrder(order.flatMap((e) => (e.type === "icon" ? [e.id] : e.type === "folder" ? e.ids : [])));
    return this.homeLayout(owner);
  }

  /**
   * The stored layout, to save again with one change (`showOnHome`, `placeWidget`): a placed widget whose tool no longer
   * offers its size takes its biggest, the size Home shows it at (`homeLayout`). Saved as stored, setHomeLayout would
   * refuse the size, and every such change with it.
   */
  private storedToSave(owner: Agent): HomeEntry[] | null {
    const stored = this.registry.getKv<HomeEntry[]>(HOME_LAYOUT);
    if (!stored) return null;
    const visible = new Set(this.platform.list(owner).map((c) => c.id));
    return stored.map((e) => {
      if (e.type !== "widget" || !visible.has(e.id)) return e;
      const m = this.activeManifest(e.id);
      const w = abiAtLeast(m, "2.3") ? widgetOf(m, e.widget) : undefined;
      return w && !w.sizes.includes(e.size) ? { ...e, size: biggest(w.sizes) } : e;
    });
  }

  /** Every tool's icon in Home's current order (the capability order, then oldest first), as Home draws them unnamed. */
  private iconsInOrder(owner: Agent): { type: "icon"; id: string }[] {
    const order = (id: string) => this.registry.getCapability(id)?.homeOrder ?? Number.MAX_SAFE_INTEGER;
    const created = (id: string) => this.registry.getCapability(id)?.createdAt ?? "";
    return this.platform.list(owner)
      .filter((c) => c.kind !== "connection")
      .sort((a, b) => order(a.id) - order(b.id) || created(a.id).localeCompare(created(b.id)))
      .map((c) => ({ type: "icon" as const, id: c.id }));
  }

  /**
   * A tool's icon shown on Home or hidden from it (Show on Home in its menu), everything else where it is. The tools
   * the stored layout doesn't name yet (all of them, before Home first saves one) are named in Home's current order,
   * after the stored entries, where Home draws them: the tool and the others keep their places, and so does the
   * capability order the save sets from the layout. A tool in a folder can't be hidden (Edit Home has no × for it).
   */
  showOnHome(owner: Agent, id: string, shown: boolean): void {
    requireOwner(owner);
    const icons = this.iconsInOrder(owner);
    if (!icons.some((i) => i.id === id)) throw new PlatformError("not_found", `no app ${id} on Home`);
    const stored = this.storedToSave(owner) ?? [];
    const named = new Set(stored.flatMap((e) => (e.type === "icon" ? [e.id] : e.type === "folder" ? e.ids : [])));
    if (stored.some((e) => e.type === "folder" && e.ids.includes(id))) throw new PlatformError("invalid_request", "an app in a folder stays on Home");
    const entries = [...stored, ...icons.filter((i) => !named.has(i.id))].map((e) => {
      if (e.type !== "icon" || e.id !== id) return e;
      const { hidden: _, ...icon } = e as HomeEntry & { type: "icon"; hidden?: boolean };
      return shown ? icon : { ...icon, hidden: true };
    });
    this.setHomeLayout(owner, entries);
  }

  /**
   * Put one widget on Home, at the end. Without a stored layout yet, the icons are placed first in
   * Home's current order, so the widget lands after them (next to "New").
   */
  placeWidget(owner: Agent, entry: { id: string; widget: string; size: string; input?: Record<string, unknown> }): HomeEntryView[] {
    requireOwner(owner);
    const stored = this.storedToSave(owner);
    const icons = this.iconsInOrder(owner);
    const base: HomeEntry[] = stored ?? icons;
    // Icons the layout doesn't name yet keep their place before the new widget.
    const missing = icons.filter((i) => !base.some((e) => e.type === "icon" && e.id === i.id));
    return this.setHomeLayout(owner, [...base, ...missing, { type: "widget", key: randomToken(6), ...entry }]);
  }

  /**
   * Delete a widget: a new version without it (manifest only, no builder; its operation stays, an
   * ordinary read). It leaves Home as that version goes live (`dropFromHome`, in the promotion's transaction): a
   * deletion that fails or is stopped leaves Home as it was.
   */
  async removeWidget(owner: Agent, capabilityId: string, name: string): Promise<BuildView> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    this.d.builds.noChangeOnItsWay(capabilityId, "delete the widget");
    const w = widgetOf(this.activeManifest(capabilityId), name);
    if (!w) throw new PlatformError("not_found", `${capabilityId} has no widget ${name}`);
    return this.d.builds.manifestOnlyModify(owner, capabilityId, (m) => { const rest = (m.widgets ?? []).filter((x) => x.name !== name); if (rest.length) m.widgets = rest; else delete m.widgets; }, `delete the "${w.title}" widget`, { widget: name });
  }

  /**
   * Run a placed widget (Home's refresh). Failures come back as values: Home keeps the last view. `seen`: the change
   * it shows everything up to (platform/changes.ts), so Home doesn't run it again for a change it already shows.
   */
  async refreshHomeWidget(owner: Agent, key: string): Promise<HomeRefresh> {
    const entry = this.homeLayout(owner).find((e) => e.type === "widget" && e.key === key) as Extract<HomeEntryView, { type: "widget" }> | undefined;
    if (!entry) throw new PlatformError("not_found", "no such widget on Home");
    const seen = this.platform.changes.now();
    // Placed: its runs keep what its view shows (widget()). Until one has, nothing of its tool's changes is shown.
    const cacheKey = widgetKey(entry.id, entry.widget, entry.input ?? {});
    if (!this.seen.has(cacheKey)) this.seen.set(cacheKey, 0);
    try {
      const r = await this.widget(owner, entry.id, entry.widget, entry.input ?? {});
      return { view: r.view, at: r.at, error: null, seen };
    } catch (e) {
      const c = this.registry.widgetCache(widgetKey(entry.id, entry.widget, entry.input ?? {}));
      return { view: c?.view ?? null, at: c?.at ?? null, error: (e as Error).message, seen };
    }
  }

  /** A tool's cached views are gone (start over, sample data, a purge): so is what they showed. */
  forget(capabilityId: string) {
    for (const key of this.seen.keys()) if (key.startsWith(`${capabilityId}/`)) this.seen.delete(key);
    for (const key of this.drawnIn.keys()) if (key.startsWith(`${capabilityId}/`)) this.drawnIn.delete(key);
  }

  /**
   * A tool deleted for good leaves Home: its icon, its widgets and its place in a folder go from the stored layout
   * (a deleted tool keeps them, for a restore). A tool installed again under its id then starts with nothing on Home.
   */
  dropFromHome(capabilityId: string) {
    const stored = this.registry.getKv<HomeEntry[]>(HOME_LAYOUT);
    if (!stored) return;
    const kept = stored.flatMap((e): HomeEntry[] => (e.type === "folder" ? [{ ...e, ids: e.ids.filter((id) => id !== capabilityId) }] : e.id === capabilityId ? [] : [e]));
    this.registry.setKv(HOME_LAYOUT, kept);
  }

  /**
   * A press on a placed widget's button (Home), in one step: Hewn runs it only if the widget's current view (its last
   * one, at its size) declares that button with that input, as the owner, then runs the widget again and gives back
   * its redrawn view. A destructive one runs only once the owner said yes (`confirmed`): without it, the answer is
   * `confirm` and nothing ran. On a widget its tool draws, a press is a tap by its id (`tap`): the view's own table
   * says what it runs and with what input, so the page that shows the widget chooses neither.
   */
  async pressHomeWidget(owner: Agent, key: string, press: { operation?: string; input?: unknown; tap?: string }, confirmed = false): Promise<HomeRefresh | { confirm: true }> {
    const entry = this.homeLayout(owner).find((e) => e.type === "widget" && e.key === key) as Extract<HomeEntryView, { type: "widget" }> | undefined;
    if (!entry || entry.missing) throw new PlatformError("not_found", "no such widget on Home");
    const view = entry.view ? viewFor(entry.view as WidgetOutput | OwnWidgetOutput, entry.size) : undefined;
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
    if (!view) throw new PlatformError("conflict", `${entry.title ?? entry.widget} hasn't drawn a view yet, so it has no buttons to press`);
    // A card has buttons; a widget the tool draws has taps, of which only one that runs an operation comes here
    // (Home opens the tool or shows a hidden part itself).
    const tap = view.template === "own" ? view.taps?.find((t) => t.id === press.tap) : undefined;
    const button = view.template === "own" ? (tap && "run" in tap ? { operation: tap.run, input: tap.input } : undefined) : view.buttons?.find((b) => b.operation === press.operation && same(b.input, press.input));
    if (!button) throw new PlatformError("conflict", `${entry.title ?? entry.widget} doesn't show that button now: its view has changed since`);
    const [name, v] = button.operation.split("@");
    const op = this.activeManifest(entry.id).operations.find((o) => o.name === name && o.version === Number(v));
    if (!op) throw new PlatformError("not_found", `${entry.id} has no ${button.operation}`);
    // A hitl operation runs at once only when the owner starts it (Run, the CLI, the page of the tool): never from a widget.
    if (actsInOwnersName(this.activeManifest(entry.id), op)) throw new PlatformError("forbidden", `${button.operation} acts in the owner's name (HITL): open ${entry.title ?? entry.widget} to run it`);
    if (op.sideEffect === "destructive" && !confirmed) return { confirm: true };
    await this.platform.invoke(owner, { capabilityId: entry.id, operation: name, operationVersion: Number(v), input: button.input ?? {} });
    return this.refreshHomeWidget(owner, key);
  }

  /** What changed since an open Home last asked: the tool list, and which tools' data. It reads no rows and starts no isolate. */
  homeChanges(owner: Agent, since: string | null): ChangesView {
    requireOwner(owner);
    return this.platform.changes.since(since);
  }
}

/** How long a widget's operation may take (Home draws the cached view meanwhile). */
export const WIDGET_DEADLINE_MS = 15_000;

/** Home's stored layout (platform_kv). */
const HOME_LAYOUT = "home:layout";
/** Home's order when it isn't the owner's own (platform_kv): "az". Absent: the owner's own order. */
const HOME_SORT = "home:sort";
export type HomeSort = "az";
/** How far apart Home's tiles stand (platform_kv). Absent: "between", the default. */
const HOME_DENSITY = "home:density";
export const HOME_DENSITIES = ["spacious", "between", "compact"] as const;
export type HomeDensity = (typeof HOME_DENSITIES)[number];

/** A deleted widget's places on Home go, as the version without it goes live (validation's promotion). */
export function dropFromHome(registry: Registry, capabilityId: string, widget: string): void {
  const layout = registry.getKv<HomeEntry[]>(HOME_LAYOUT);
  if (layout) registry.setKv(HOME_LAYOUT, layout.filter((e) => !(e.type === "widget" && e.id === capabilityId && e.widget === widget)));
}

/** A stored folder as Home shows it: the tools it still has; when its last one is gone, so is the folder. */
const folderShown = (e: HomeFolder, visible: Set<string>): HomeFolder[] => {
  const ids = e.ids.filter((id) => visible.has(id));
  return ids.length ? [{ type: "folder", key: e.key, name: e.name, ids }] : [];
};
export type HomeEntry = HomeFolder | { type: "icon"; id: string; hidden?: true } | { type: "widget"; key: string; id: string; widget: string; size: WidgetSize; input?: Record<string, unknown> };
/** A folder on Home (0.4.17): a name and the tools in it, in order. It holds tools only, never a widget or a folder, and each tool is in one place. */
export type HomeFolder = { type: "folder"; key: string; name: string; ids: string[] };
/** A layout entry as Home draws it: placed widgets carry their title, sizes and last view. */
export type HomeEntryView =
  | HomeFolder
  | { type: "icon"; id: string; hidden?: true }
  | (Extract<HomeEntry, { type: "widget" }> & {
      title?: string;
      sizes?: WidgetSize[];
      refreshMs?: number;
      open?: string;
      /** A widget its tool draws itself (it has a layout): Home shows it in a frame of its own. */
      own?: true;
      missing?: true;
      view: unknown;
      at: string | null;
      error: string | null;
      stale?: true;
    });

/** A placed widget after a refresh: its view (the last one if this run failed), when it was drawn, and the change it shows everything up to. */
export interface HomeRefresh {
  view: unknown;
  at: string | null;
  error: string | null;
  seen: number;
}

export interface WidgetResult {
  capabilityId: string;
  widget: string;
  title: string;
  /** A card's view model, or (a widget the tool draws itself) its filled layout for each size it offers. */
  view: WidgetOutput | OwnWidgetOutput;
  at: string;
}

const widgetKey = (capabilityId: string, name: string, input: Record<string, unknown>) => `${capabilityId}/${name}/${sha256(JSON.stringify(input)).slice(0, 16)}`;
