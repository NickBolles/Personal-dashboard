// Mock Home Assistant REST API.
import { json, readBody, bearerOk, notFound, isoDate, addDays } from "./util.mjs";

export function createHomeAssistant({ token }) {
  const state = { entities: new Map(), todos: new Map(), calls: [] };

  function set(entity_id, s, attributes = {}, agoMin = 5) {
    const t = new Date(Date.now() - agoMin * 60000).toISOString();
    state.entities.set(entity_id, {
      entity_id,
      state: s,
      attributes: { friendly_name: attributes.friendly_name ?? entity_id, ...attributes },
      last_changed: t,
      last_updated: t,
      context: { id: "01J9", parent_id: null, user_id: null },
    });
  }

  function seed() {
    state.entities.clear();
    state.todos.clear();
    state.calls = [];
    state.createdEvents = [];
    set("alarm_control_panel.wausau_alarm", "disarmed", { friendly_name: "House alarm" });
    set("lock.front_door_lock", "locked", { friendly_name: "Front door lock" });
    set("cover.garage_door", "open", { friendly_name: "Garage door", device_class: "garage" }, 42);
    set("cover.garage_door_2", "closed", { friendly_name: "Garage door 2", device_class: "garage" });
    set("binary_sensor.front_door_sensor", "off", { friendly_name: "Front door", device_class: "door" });
    set("binary_sensor.back_door", "off", { friendly_name: "Back door", device_class: "door" });
    set("todo.shopping_list", "2", { friendly_name: "Shopping List", supported_features: 127 });
    set("calendar.family_calendar", "off", { friendly_name: "Family" });
    set("update.home_assistant_core_update", "on", {
      friendly_name: "Home Assistant Core Update",
      installed_version: "2026.10.0",
      latest_version: "2026.10.1",
    });
    set("update.zwave_js_ui_update", "off", { friendly_name: "Z-Wave JS UI Update" });
    set("sensor.porch_temperature", "unavailable", { friendly_name: "Porch temperature", device_class: "temperature" });
    set("light.kitchen", "on", { friendly_name: "Kitchen lights", brightness: 204 });
    set("light.porch", "off", { friendly_name: "Porch light" });
    set("light.living_room", "off", { friendly_name: "Living room lamp" });
    set("camera.front_door", "idle", { friendly_name: "Front door camera" });
    set("camera.driveway", "recording", { friendly_name: "Driveway camera" });
    // Devices Atlas can control since the 2026-11-07 policy (switches, fans, climate, media, scenes…).
    set("switch.coffee_maker", "off", { friendly_name: "Coffee maker" });
    set("fan.bedroom_fan", "on", { friendly_name: "Bedroom fan", percentage: 50 });
    set("climate.thermostat", "heat", {
      friendly_name: "Thermostat",
      temperature: 68,
      current_temperature: 67,
      hvac_modes: ["off", "heat", "cool", "auto"],
      min_temp: 50,
      max_temp: 90,
    });
    set("media_player.living_room_speaker", "paused", { friendly_name: "Living room speaker", volume_level: 0.3 });
    set("scene.movie_night", "scening", { friendly_name: "Movie night" });
    set("script.goodnight", "off", { friendly_name: "Goodnight" });
    set("input_boolean.guest_mode", "off", { friendly_name: "Guest mode" });
    // Home's sky reads the weather from here (and sunset from the location in /api/config).
    set("weather.forecast_home", "sunny", { friendly_name: "Forecast Home", temperature: 48.2, temperature_unit: "°F" });
    set("vacuum.roomba", "docked", { friendly_name: "Roomba" });
    state.todos.set("todo.shopping_list", [
      { uid: "ha-1", summary: "Milk", status: "needs_action" },
      { uid: "ha-2", summary: "Pay water bill", status: "needs_action", due: isoDate(new Date()), description: "Autopay failed" },
    ]);
  }
  seed();

  // H1: HA area registry as template rendering sees it (area_name). Unlisted entities have no area.
  const AREAS = {
    "light.kitchen": "Kitchen",
    "light.living_room": "Living room",
    "light.porch": "Front porch",
    "lock.front_door_lock": "Front porch",
    "binary_sensor.front_door_sensor": "Front porch",
    "camera.front_door": "Front porch",
    "cover.garage_door": "Garage",
    "cover.garage_door_2": "Garage",
    "switch.coffee_maker": "Kitchen",
    "fan.bedroom_fan": "Bedroom",
    "climate.thermostat": "Living room",
    "media_player.living_room_speaker": "Living room",
    "vacuum.roomba": "Living room",
  };

  const serviceEffects = {
    "lock.lock": "locked",
    "lock.unlock": "unlocked",
    "cover.close_cover": "closed",
    "cover.open_cover": "open",
    "alarm_control_panel.alarm_arm_away": "armed_away",
    "alarm_control_panel.alarm_disarm": "disarmed",
    "light.turn_on": "on",
    "light.turn_off": "off",
    "lock.open": "open",
    "cover.stop_cover": "stopped",
    "alarm_control_panel.alarm_arm_home": "armed_home",
    "alarm_control_panel.alarm_arm_night": "armed_night",
    "switch.turn_on": "on",
    "switch.turn_off": "off",
    "input_boolean.turn_on": "on",
    "input_boolean.turn_off": "off",
    "fan.turn_on": "on",
    "fan.turn_off": "off",
    "media_player.media_play": "playing",
    "media_player.media_pause": "paused",
    "media_player.media_stop": "idle",
    "media_player.turn_on": "on",
    "media_player.turn_off": "off",
    "vacuum.start": "cleaning",
    "vacuum.return_to_base": "returning",
  };
  // Services that change attributes (brightness, temperature, mode, speed, volume).
  const attributeEffects = {
    "light.turn_on": (e, b) => ({
      state: "on",
      attributes: { ...e.attributes, ...(b.brightness_pct !== undefined ? { brightness: Math.round((b.brightness_pct / 100) * 255) } : {}) },
    }),
    "climate.set_temperature": (e, b) => ({ state: e.state, attributes: { ...e.attributes, temperature: b.temperature } }),
    "climate.set_hvac_mode": (e, b) => ({ state: b.hvac_mode, attributes: e.attributes }),
    "fan.set_percentage": (e, b) => ({ state: b.percentage > 0 ? "on" : "off", attributes: { ...e.attributes, percentage: b.percentage } }),
    "media_player.volume_set": (e, b) => ({ state: e.state, attributes: { ...e.attributes, volume_level: b.volume_level } }),
  };
  // A 1x1 PNG stands in for a camera still.
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

  async function handle(req, res, path, url, control) {
    if (control.fail.has("home_assistant")) return json(res, 503, { message: "unavailable" });
    if (!bearerOk(req, token)) return json(res, 401, { message: "Invalid access token or password" });
    const m = req.method;
    let match;
    if (path === "/api/" || path === "/api") return json(res, 200, { message: "API running." });
    if (path === "/api/config/config_entries/entry") {
      return json(res, 200, [
        { entry_id: "e1", domain: "zwave_js", title: "Z-Wave JS", state: "loaded", disabled_by: null },
        { entry_id: "e2", domain: "met", title: "Home", state: "loaded", disabled_by: null },
        { entry_id: "e3", domain: "ring", title: "Ring", state: "setup_retry", disabled_by: null },
        { entry_id: "e4", domain: "hue", title: "Hue", state: "not_loaded", disabled_by: "user" },
      ]);
    }
    if (path === "/api/config")
      return json(res, 200, { location_name: "Home", time_zone: "America/Chicago", version: "2026.10.0", latitude: 44.96, longitude: -89.63 });
    if (path === "/api/states") return json(res, 200, [...state.entities.values()]);
    if ((match = path.match(/^\/api\/states\/(.+)$/))) {
      const e = state.entities.get(decodeURIComponent(match[1]));
      return e ? json(res, 200, e) : json(res, 404, { message: "Entity not found." });
    }
    if ((match = path.match(/^\/api\/camera_proxy\/(.+)$/))) {
      const e = state.entities.get(decodeURIComponent(match[1]));
      if (!e || !e.entity_id.startsWith("camera.")) return json(res, 404, { message: "Entity not found." });
      state.calls.push({ domain: "camera", service: "snapshot", body: { entity_id: e.entity_id }, at: new Date().toISOString() });
      res.writeHead(200, { "content-type": "image/png", "content-length": PNG.length });
      return res.end(PNG);
    }
    if (path === "/api/calendars") return json(res, 200, [{ entity_id: "calendar.family_calendar", name: "Family" }]);
    if ((match = path.match(/^\/api\/calendars\/(.+)$/))) {
      if (!url.searchParams.get("start") || !url.searchParams.get("end")) return json(res, 400, { message: "missing start/end" });
      const today = new Date();
      const at = (h, d = 0) => {
        const x = addDays(today, d);
        x.setHours(h, 0, 0, 0);
        return x.toISOString();
      };
      return json(res, 200, [
        {
          start: { dateTime: at(18) },
          end: { dateTime: at(19) },
          summary: "Soccer practice",
          description: "Bring water",
          location: "Field 3",
          uid: "evt-77",
          recurrence_id: null,
          rrule: null,
        },
        {
          start: { date: isoDate(addDays(today, 2)) },
          end: { date: isoDate(addDays(today, 3)) },
          summary: "School holiday",
          description: null,
          location: null,
          uid: "hol-1",
          recurrence_id: null,
          rrule: null,
        },
        // Events created through calendar.create_event (smart week plan), inside the requested window.
        ...(state.createdEvents ?? []).filter(
          (e) =>
            e.entity_id === decodeURIComponent(match[1]) && e.start.dateTime < url.searchParams.get("end") && e.end.dateTime > url.searchParams.get("start"),
        ),
      ]);
    }
    if (path === "/api/template" && m === "POST") {
      // Only the Atlas area template is understood: `{% for e in [ids] %}{{ e }}\t{{ area_name(e) … }}`.
      const body = await readBody(req);
      const ids =
        String(body.template ?? "")
          .match(/"([a-z_]+\.[a-z0-9_]+)"/g)
          ?.map((x) => x.slice(1, -1)) ?? [];
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(ids.map((id) => `${id}\t${AREAS[id] ?? ""}\n`).join(""));
    }
    if ((match = path.match(/^\/api\/services\/([^/]+)\/([^/]+)$/)) && m === "POST") {
      const [, domain, service] = match;
      const body = await readBody(req);
      const wantsResponse = url.searchParams.has("return_response");
      state.calls.push({ domain, service, body, at: new Date().toISOString() });
      if (domain === "calendar" && service === "create_event") {
        const iso = (v) => new Date(v).toISOString();
        (state.createdEvents ??= []).push({
          entity_id: body.entity_id,
          start: { dateTime: iso(body.start_date_time) },
          end: { dateTime: iso(body.end_date_time) },
          summary: body.summary,
          description: body.description ?? null,
          uid: `created-${state.createdEvents.length + 1}`,
          recurrence_id: null,
          rrule: null,
        });
        return json(res, 200, []);
      }
      if (domain === "todo" && service === "get_items") {
        if (!wantsResponse) return json(res, 400, { message: "Service call requires responses but caller did not ask for responses" });
        const ids = [].concat(body.entity_id);
        const statuses = body.status ? [].concat(body.status) : null;
        const service_response = Object.fromEntries(
          ids.map((id) => [id, { items: (state.todos.get(id) ?? []).filter((i) => !statuses || statuses.includes(i.status)) }]),
        );
        return json(res, 200, { changed_states: [], service_response });
      }
      if (domain === "todo" && service === "update_item") {
        const list = state.todos.get(body.entity_id) ?? [];
        const item = list.find((i) => i.uid === body.item) ?? list.find((i) => i.summary === body.item);
        if (!item) return json(res, 400, { message: "Unable to find to-do list item" });
        if (body.status) item.status = body.status;
        if (body.due_date) item.due = body.due_date;
        if (body.due_datetime) item.due = body.due_datetime;
        if ("due_date" in body && body.due_date === null) delete item.due;
        if (typeof body.rename === "string") item.summary = body.rename;
        if (typeof body.description === "string") {
          if (body.description) item.description = body.description;
          else delete item.description;
        }
        if (body.status === "completed") item.completed = new Date().toISOString();
        if (body.status === "needs_action") delete item.completed;
        return json(res, 200, [state.entities.get(body.entity_id)]);
      }
      if (domain === "todo" && service === "add_item") {
        const list = state.todos.get(body.entity_id) ?? [];
        state.nextTodo = (state.nextTodo ?? 0) + 1;
        list.push({
          uid: `ha-new-${Date.now()}-${state.nextTodo}`,
          summary: body.item,
          status: "needs_action",
          ...(body.due_date ? { due: body.due_date } : {}),
          ...(body.due_datetime ? { due: body.due_datetime } : {}),
          ...(body.description ? { description: body.description } : {}),
        });
        state.todos.set(body.entity_id, list);
        return json(res, 200, []);
      }
      if (domain === "todo" && service === "remove_item") {
        const list = state.todos.get(body.entity_id) ?? [];
        const items = [].concat(body.item);
        const next = list.filter((i) => !items.includes(i.uid) && !items.includes(i.summary));
        if (next.length === list.length) return json(res, 400, { message: "Unable to find to-do list item" });
        state.todos.set(body.entity_id, next);
        return json(res, 200, []);
      }
      const effect = serviceEffects[`${domain}.${service}`];
      const e0 = state.entities.get(body.entity_id);
      const attrEffect = attributeEffects[`${domain}.${service}`];
      if (attrEffect || service === "toggle") {
        if (!e0) return json(res, 400, { message: "Entity not found" });
        const next = service === "toggle" ? { state: e0.state === "on" ? "off" : "on", attributes: e0.attributes } : attrEffect(e0, body);
        setTimeout(() => set(body.entity_id, next.state, next.attributes, 0), control.physicalDelayMs);
        return json(res, 200, []);
      }
      if (domain === "scene" || domain === "script") return json(res, 200, []);
      if (effect) {
        const e = state.entities.get(body.entity_id);
        if (!e) return json(res, 400, { message: "Entity not found" });
        // Physical devices take a moment to report the new state.
        setTimeout(() => set(body.entity_id, effect, e.attributes, 0), control.physicalDelayMs);
        return json(res, 200, []);
      }
      if (domain === "persistent_notification") return json(res, 200, []);
      return json(res, 400, { message: `Service ${domain}.${service} not found` });
    }
    if (path === "/__mock/ha/set" && m === "POST") {
      const body = await readBody(req);
      const prev = state.entities.get(body.entity_id);
      set(body.entity_id, body.state, { ...(prev?.attributes ?? {}), ...(body.attributes ?? {}) }, body.agoMin ?? 0);
      return json(res, 200, state.entities.get(body.entity_id));
    }
    return notFound(res);
  }
  /** Test control: one more event on a calendar entity ({entity_id, summary, start, end, uid}). Cleared by reset. */
  function addCalendarEvent(e) {
    if (!e || typeof e.start !== "string" || typeof e.end !== "string") return false;
    (state.createdEvents ??= []).push({
      entity_id: e.entity_id ?? "calendar.family_calendar",
      start: { dateTime: new Date(e.start).toISOString() },
      end: { dateTime: new Date(e.end).toISOString() },
      summary: e.summary ?? null,
      description: null,
      location: null,
      uid: e.uid ?? null,
      recurrence_id: e.recurrence_id ?? null,
      rrule: null,
    });
    return true;
  }
  return { handle, reset: seed, state, addCalendarEvent };
}
