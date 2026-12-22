"use strict";

(() => {
  const data = window.ECLIPSE_PLANNER_DATA;
  const derived = window.ECLIPSE_DERIVED || null;
  const placesData = window.ECLIPSE_PLACES || null;
  const world = window.ECLIPSE_WORLD_MAP;
  const byId = (id) => document.getElementById(id);
  const familySelect = byId("family-selector");
  const eventSelect = byId("event-selector");
  const countrySelect = byId("country-selector");
  const sortSelect = byId("sort-selector");
  const locationContainer = byId("locations");
  const pager = byId("locations-pager");
  const pagePrev = byId("page-prev");
  const pageNext = byId("page-next");
  const pageRange = byId("page-range");
  const pageCountLabel = byId("page-count");
  const phaseSelect = byId("phase-selector");
  const durationSelect = byId("duration-selector");
  const durationField = byId("duration-field");
  const climateOnly = byId("climate-only");
  const filtersClear = byId("filters-clear");
  const filtersOpen = byId("filters-open");
  const filtersClose = byId("filters-close");
  const filtersSidebar = byId("filters-sidebar");
  const filtersBackdrop = byId("filters-backdrop");
  const searchInput = byId("location-search-input");
  const searchClear = byId("location-search-clear");
  const number = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
  const collator = new Intl.Collator("es", { sensitivity: "base" });
  const dateFormatter = new Intl.DateTimeFormat("es-ES", {
    day: "2-digit", month: "long", year: "numeric", timeZone: "UTC"
  });
  const dateTimeFormatter = new Intl.DateTimeFormat("es-ES", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC"
  });
  const phaseNames = {
    total: "Total", annular: "Anular", partial: "Parcial", hybrid: "Híbrido",
    penumbral: "Penumbral", none: "No visible"
  };
  const unknownCountry = "__unknown__";
  // El umbral se exporta con los datos para que interfaz y documentación coincidan.
  const minSolarObscuration = data && typeof data.solar_obscuration_threshold_pct === "number" && Number.isFinite(data.solar_obscuration_threshold_pct) ? data.solar_obscuration_threshold_pct : 70;
  const mapWidth = 960;
  const mapHeight = 480;
  let events = [];
  let selectedEvent = null;
  let locations = [];
  let countries = [];
  // Eclipse solar sin ninguna zona que llegue al umbral: se muestran igualmente las zonas con algo
  // de ocultación, avisando de ello. Guarda la ocultación máxima y dónde se alcanza.
  let belowThreshold = null;
  // Tarjetas por página: 12 llena la rejilla sin dejar huecos (4 filas de 3 en
  // escritorio, 6 de 2 en tableta) y acota el desplazamiento en móvil.
  const pageSize = 12;
  let locationsPage = 0;
  let locationQuery = "";
  // Tarjetas con los detalles desplegados; se conserva al reordenar, filtrar o comparar.
  const expandedCards = new Set();
  let selectedLocation = null;
  let destinationKey = null; // zona cuyo panel de destino está abierto
  let compareKeys = []; // zonas del eclipse elegido en la comparación lado a lado
  const maxCompare = 3;
  const defaultTitle = document.title;
  // Zoom con rueda en el mapa de zonas: solo tras pulsar dentro del mapa o con Ctrl/Cmd;
  // sin eso la rueda desplaza la página, como en el resto de la web.
  let mapWheelArmed = false;
  // Registro compartido de zonas de captura de la rueda (este mapa y el de alojamientos,
  // en live.js): cada mapa anota su zona —el mapa y sus controles asociados— y decide
  // con la misma regla: un pointerdown dentro de su zona lo captura; dentro de la zona
  // del otro mapa no cambia su estado; fuera de todas las zonas, lo libera.
  const wheelZones = window.__mapWheelZones || (window.__mapWheelZones = []);
  let mapSvg = null;
  let mapZoom = 1;
  let mapCenter = [mapWidth / 2, mapHeight / 2];
  const mapMarkers = new Map();
  let bandLayer = null;
  // Zoom máximo y nivel a partir del cual se rotulan los puntos. A ×64 dos zonas a 15 km
  // (Tarifa y Algeciras) quedan a más de un centímetro en pantalla.
  const maxMapZoom = 64;
  const labelZoom = 10;
  // Mapa con teselas (Leaflet). Si Leaflet no carga, por ejemplo sin conexión, se dibuja el SVG local.
  let leafletMap = null;
  let tileGroup = null;
  let countryLayer = null;
  let markerLayer = null;
  const worldBounds = [[-56, -168], [74, 180]];
  const leafletMaxZoom = 16;
  const leafletLabelZoom = 6;
  // A partir de este nivel las fronteras de Natural Earth (1:110m) ya no coinciden con las
  // del mapa base, así que el sombreado de países se atenúa y manda el mapa de teselas.
  const leafletNearZoom = 5;
  const esriTiles = "https://server.arcgisonline.com/ArcGIS/rest/services";

  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function svgNode(tag, attributes = {}) {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, String(value)));
    return element;
  }

  function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function formatted(value, suffix = "") {
    return finite(value) ? `${number.format(value)}${suffix}` : "No disponible";
  }

  function dateValue(value) {
    if (typeof value !== "string" || !value) return null;
    const date = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function readableDate(value) {
    const date = dateValue(value);
    return date ? dateFormatter.format(date) : "Fecha no disponible";
  }

  // ---------- Cuenta atrás del evento ----------

  // Mismo horizonte que el pronóstico en directo de live.js (Open-Meteo, 16 días).
  const forecastHorizonDays = 16;
  const dayMs = 86400000;

  // Primer máximo local del evento entre sus zonas; sin horas, el inicio del día en UTC.
  function eventReference(event) {
    const peaks = (Array.isArray(event.locations) ? event.locations : [])
      .map((location) => dateValue(location.peak_time_utc))
      .filter(Boolean)
      .map((date) => date.getTime());
    if (peaks.length) return new Date(Math.min(...peaks));
    return dateValue(event.event_date);
  }

  function countdownText(event, now = new Date()) {
    const reference = eventReference(event);
    if (!reference) return "";
    const days = (reference.getTime() - now.getTime()) / dayMs;
    if (days < -0.5) return "Este eclipse ya ha pasado.";
    if (days <= 0) return "El eclipse es hoy. Elige un destino para consultar el pronóstico real.";
    if (days < 1) return "Falta menos de 1 día. Elige un destino para consultar el pronóstico real.";
    const left = Math.ceil(days);
    const countdown = left === 1 ? "Falta 1 día" : `Faltan ${number.format(left)} días`;
    if (days <= forecastHorizonDays - 1) return `${countdown}. Ya hay pronóstico real: elige un destino para consultarlo.`;
    const from = new Date(reference.getTime() - (forecastHorizonDays - 1) * dayMs);
    return `${countdown}. Pronóstico real a partir del ${dateFormatter.format(from)}; hasta entonces, climatología histórica.`;
  }

  // ---------- Añadir al calendario (.ics) ----------

  // Texto de iCalendar (RFC 5545): se escapan barra, punto y coma, coma y saltos de línea.
  function icsText(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }

  function icsDate(date) {
    return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  }

  // Las líneas no pueden pasar de 75 octetos; las de continuación empiezan con un espacio.
  function icsFold(line) {
    const encoder = new TextEncoder();
    const parts = [];
    let current = "";
    let size = 0;
    for (const char of line) {
      const bytes = encoder.encode(char).length;
      if (size + bytes > (parts.length ? 74 : 75)) {
        parts.push(current);
        current = "";
        size = 0;
      }
      current += char;
      size += bytes;
    }
    parts.push(current);
    return parts.join("\r\n ");
  }

  function slug(value) {
    return String(value || "zona").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "zona";
  }

  // Evento de calendario centrado en el máximo del lugar. Dura la fase calculada (mínimo
  // 30 minutos) y avisa un día antes; las horas van en UTC y el calendario las pasa a la local.
  function calendarFile(location, event) {
    const peak = dateValue(location.peak_time_utc);
    if (!peak) return null;
    const lasting = finite(location.phase_duration_s) ? Math.max(location.phase_duration_s * 1000, 30 * 60000) : 60 * 60000;
    const start = new Date(peak.getTime() - lasting / 2);
    const end = new Date(peak.getTime() + lasting / 2);
    const lunar = event.event_family === "lunar";
    const country = locationCountry(location);
    const name = location.name || "";
    // Algunos nombres de NASA ya incluyen el país («Ndjamena, CHAD»).
    const place = country && !name.toLocaleLowerCase("es").includes(country.toLocaleLowerCase("es")) ? [name, country].filter(Boolean).join(", ") : name || country;
    const formatter = typeof location.timezone === "string" && location.timezone ? localFormatter(location.timezone) : null;
    const peakLine = formatter
      ? `${lunar ? "Máximo global" : "Máximo local"}: ${formatter.time.format(peak)} (${formatter.day.format(peak)}), ${utcTimeFormatter.format(peak)} UTC.`
      : `${lunar ? "Máximo global" : "Máximo local"}: ${peakTime(location.peak_time_utc)}.`;
    const phase = phaseNames[location.local_phase] || location.local_phase;
    const description = [
      peakLine,
      phase ? `Fase visible: ${phase}.` : "",
      event.event_family === "solar" && finite(location.obscuration_pct) ? `Disco solar oculto: ${formatted(location.obscuration_pct, " %")}.` : "",
      finite(location.clear_probability_pct) ? `Cielo despejado en el ${formatted(location.clear_probability_pct, " %")} de los años a esa hora (lo habitual, no un pronóstico).` : "",
      "El inicio y el fin del evento son aproximados; la referencia es el máximo.",
      lunar ? "" : "Nunca mires al Sol sin gafas de eclipse homologadas (ISO 12312-2).",
      "Planificador de eclipses · datos NASA GSFC y Open-Meteo."
    ].filter(Boolean).join("\n");
    const lines = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Planificador de eclipses//ES", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      `UID:${slug(event.event_id)}-${slug(location.name)}-${icsDate(peak)}@planificador-eclipses`,
      `DTSTAMP:${icsDate(new Date())}`,
      `DTSTART:${icsDate(start)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${icsText(`${eventTitle(event)} · ${location.name || "zona"}`)}`,
      `LOCATION:${icsText(place)}`,
      finite(location.latitude) && finite(location.longitude) ? `GEO:${location.latitude.toFixed(5)};${location.longitude.toFixed(5)}` : "",
      `DESCRIPTION:${icsText(description)}`,
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(`Mañana: ${eventTitle(event).toLocaleLowerCase("es")} en ${location.name || "tu destino"}`)}`, "TRIGGER:-P1D", "END:VALARM",
      "END:VEVENT", "END:VCALENDAR"
    ].filter(Boolean);
    return {
      name: `eclipse-${event.event_date || icsDate(peak).slice(0, 8)}-${slug(location.name)}.ics`,
      content: lines.map(icsFold).join("\r\n") + "\r\n"
    };
  }

  function calendarButton(location, event) {
    const button = node("button", "secondary-button calendar-button", "Añadir al calendario");
    button.type = "button";
    const file = calendarFile(location, event);
    button.disabled = !file;
    button.title = "Descarga un archivo .ics para Google Calendar, Outlook o Apple Calendar";
    button.addEventListener("click", () => {
      const current = calendarFile(location, event);
      if (!current) return;
      const url = URL.createObjectURL(new Blob([current.content], { type: "text/calendar;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = current.name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    return button;
  }

  // Ventana [hoy, hoy + años) en UTC, igual que planning_window en Python (29/02 pasa a 28/02).
  function currentWindow(years) {
    const today = new Date().toISOString().slice(0, 10);
    const [year, month, day] = today.split("-");
    const endDay = month === "02" && day === "29" ? "28" : day;
    return [today, `${Number(year) + years}-${month}-${endDay}`];
  }

  function peakTime(value) {
    const date = dateValue(value);
    return date ? `${dateTimeFormatter.format(date)} UTC` : "No disponible";
  }

  const utcTimeFormatter = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  const localFormatters = new Map();

  function localFormatter(timeZone) {
    if (!localFormatters.has(timeZone)) {
      try {
        localFormatters.set(timeZone, {
          time: new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", timeZone, timeZoneName: "short" }),
          day: new Intl.DateTimeFormat("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", timeZone })
        });
      } catch (error) {
        localFormatters.set(timeZone, null);
      }
    }
    return localFormatters.get(timeZone);
  }

  // Hora local del lugar (zona IANA exportada; el navegador aplica el horario de verano) y UTC.
  function peakStat(location, event) {
    const lunar = event.event_family === "lunar";
    const label = lunar ? "Máximo global" : "Máximo local";
    const fallbackNote = lunar ? "Hora del máximo global lunar" : "Hora aproximada";
    const date = dateValue(location.peak_time_utc);
    const formatter = date && typeof location.timezone === "string" && location.timezone ? localFormatter(location.timezone) : null;
    if (!formatter) return stat(label, peakTime(location.peak_time_utc), fallbackNote);
    // La fecha local puede no coincidir con la del eclipse en UTC, así que se indica siempre.
    return stat(label, formatter.time.format(date), `${formatter.day.format(date)} · ${utcTimeFormatter.format(date)} UTC · hora local${lunar ? " del máximo global" : " aproximada"}`);
  }

  // Versión breve del máximo para el resumen de la tarjeta: la hora local y el día;
  // la nota completa con la UTC queda en los detalles (peakStat).
  function peakSummaryStat(location, event) {
    const lunar = event.event_family === "lunar";
    const label = lunar ? "Máximo global" : "Máximo local";
    const date = dateValue(location.peak_time_utc);
    const formatter = date && typeof location.timezone === "string" && location.timezone ? localFormatter(location.timezone) : null;
    if (!formatter) return stat(label, peakTime(location.peak_time_utc), "En UTC");
    return stat(label, formatter.time.format(date), `${formatter.day.format(date)} · hora local`);
  }

  // Cielo despejado del resumen: la cifra y su categoría, sin la barra de rango
  // (el intervalo completo va en los detalles, con probabilityStat).
  function clearSummaryStat(location) {
    const item = stat("Cielo despejado", formatted(location.clear_probability_pct, " %"), "Lo habitual a esa hora");
    if (finite(location.clear_probability_pct) && bandLabels[location.clear_band]) {
      const chip = node("span", `band band-clear-${location.clear_band}`, bandLabels[location.clear_band]);
      chip.title = "Categoría de cielo despejado: baja < 25 %, media 25-50 %, alta ≥ 50 %";
      item.querySelector("dd").append(chip);
    }
    return item;
  }

  const bandLabels = { baja: "Baja", media: "Media", alta: "Alta" };

  // Categoría de cielo despejado de la zona (la misma de la tarjeta), para colorear su punto en el mapa.
  function clearBand(location) {
    return hasClimate(location) && bandLabels[location.clear_band] ? location.clear_band : null;
  }

  function markerClass(base, location) {
    const band = clearBand(location);
    return `${base}${!hasClimate(location) ? " pending" : band ? ` clear-${band}` : ""}`;
  }

  // Texto del punto para lectores de pantalla y para el título: el color nunca va solo.
  function markerLabel(location) {
    const metric = selectedEvent.event_family === "solar" ? `: ${formatted(location.obscuration_pct, " %")} de disco solar oculto` : `: Luna a ${formatted(location.body_altitude_deg, "°")}`;
    const band = clearBand(location);
    const climate = !hasClimate(location) ? ". Climatología pendiente" : band ? `. Cielo despejado habitual: ${bandLabels[band].toLowerCase()}` : "";
    return `${location.name || "Zona"}, ${locationCountry(location)}${metric}${climate}`;
  }

  // Probabilidad con su categoría (experimento de ML) y su rango al 95 % (punto = valor, tramo = intervalo).
  function probabilityStat(label, value, range, band, years, kind, className = "") {
    const item = stat(label, formatted(value, " %"), sampleLabel(years), className);
    const content = item.querySelector("dd");
    const note = content.querySelector("small");
    if (finite(value) && bandLabels[band]) {
      const chip = node("span", `band band-${kind}-${band}`, bandLabels[band]);
      chip.title = kind === "clear" ? "Categoría de cielo despejado: baja < 25 %, media 25-50 %, alta ≥ 50 %" : "Categoría de lluvia: baja < 25 %, media 25-50 %, alta ≥ 50 %";
      content.insertBefore(chip, note);
    }
    if (finite(value) && Array.isArray(range) && range.length === 2 && range.every(finite) && note) {
      note.textContent = `Rango 95 %: ${number.format(range[0])}-${number.format(range[1])} % · ${sampleLabel(years)}`;
      const bar = node("span", `range-bar range-${kind}`);
      bar.setAttribute("aria-hidden", "true");
      const span = node("span", "range-span");
      span.style.left = `${Math.max(0, Math.min(100, range[0]))}%`;
      span.style.width = `${Math.max(0, Math.min(100, range[1]) - Math.max(0, range[0]))}%`;
      const dot = node("span", "range-dot");
      dot.style.left = `${Math.max(0, Math.min(100, value))}%`;
      bar.append(span, dot);
      content.insertBefore(bar, note);
    }
    return item;
  }

  // Los porcentajes son climatología: se dice junto a la cifra para que no se lean como pronóstico.
  function climateMeaning(location) {
    const years = finite(location.valid_cloud_years) && location.valid_cloud_years > 0 ? `los últimos ${number.format(location.valid_cloud_years)} años` : "los años disponibles";
    return node("p", "climate-meaning", `Lo habitual en este lugar y época: en cuántos de ${years} estuvo despejado o llovió a esa hora. No es el pronóstico del día del eclipse.`);
  }

  function duration(value) {
    if (!finite(value) || value < 0) return "No disponible";
    const seconds = Math.round(value);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    return [hours ? `${hours} h` : "", minutes ? `${minutes} min` : "", rest || (!hours && !minutes) ? `${rest} s` : ""].filter(Boolean).join(" ");
  }

  function stat(label, value, note, className = "") {
    const item = node("div", `stat ${className}`.trim());
    item.append(node("dt", "", label));
    const content = node("dd", value === "No disponible" ? "unavailable" : "", value);
    if (note) content.append(node("small", "", note));
    item.append(content);
    return item;
  }

  function eventTitle(event) {
    const family = event.event_family === "lunar" ? "lunar" : "solar";
    const phase = phaseNames[event.eclipse_type] || event.eclipse_type || "";
    return `Eclipse ${family} ${phase.toLocaleLowerCase("es")}`.trim();
  }

  // Enlace a la explicación del tipo de eclipse en la guía (eclipses.html).
  const guideAnchors = {
    solar: { total: "solar-total", annular: "solar-anular", hybrid: "solar-hibrido", partial: "solar-parcial" },
    lunar: { total: "lunar-total", partial: "lunar-parcial", penumbral: "lunar-penumbral" }
  };

  function updateGuideLink(event) {
    const link = byId("event-guide");
    const family = event.event_family === "lunar" ? "lunar" : "solar";
    const anchor = guideAnchors[family][event.eclipse_type];
    link.href = anchor ? `eclipses.html#${anchor}` : "eclipses.html";
    link.textContent = anchor ? `¿Qué es un ${eventTitle(event).toLocaleLowerCase("es")}?` : "Tipos de eclipse";
  }

  function eventLabel(event) {
    if (typeof event.label === "string" && event.label.trim()) return event.label;
    const date = dateValue(event.event_date);
    const short = date ? new Intl.DateTimeFormat("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(date).replaceAll("/", "-") : "Sin fecha";
    return `${short} · ${eventTitle(event)}`;
  }

  function sampleLabel(value) {
    return finite(value) && value > 0 ? `${number.format(value)} años válidos` : "Muestra no disponible";
  }

  function countryCode(value) {
    return typeof value === "string" && value.trim() ? value.trim().toUpperCase() : unknownCountry;
  }

  function locationCountry(location) {
    return typeof location.country_name === "string" && location.country_name.trim() ? location.country_name : "País sin identificar";
  }

  // Ocultación mínima de esta vista: el umbral general o, si ninguna zona lo alcanza, cualquiera visible.
  function solarThreshold() {
    return belowThreshold ? Number.MIN_VALUE : minSolarObscuration;
  }

  function eligibleLocation(location) {
    if (selectedEvent.event_family === "solar") return finite(location.obscuration_pct) && location.obscuration_pct >= solarThreshold();
    return location.local_phase !== "none" && (!finite(location.body_altitude_deg) || location.body_altitude_deg > 0);
  }

  function locationSort(a, b) {
    const metric = selectedEvent.event_family === "solar" ? "obscuration_pct" : "body_altitude_deg";
    const delta = (finite(b[metric]) ? b[metric] : -Infinity) - (finite(a[metric]) ? a[metric] : -Infinity);
    return (Number.isNaN(delta) ? 0 : delta) || (finite(a.rank) ? a.rank : Infinity) - (finite(b.rank) ? b.rank : Infinity) || (finite(b.phase_duration_s) ? b.phase_duration_s : 0) - (finite(a.phase_duration_s) ? a.phase_duration_s : 0) || collator.compare(a.name || "", b.name || "");
  }

  // Orden de las tarjetas. «Recomendado» es el ranking del Gold (validado en el experimento de ML):
  // fase, cobertura climática suficiente y puntuación; las zonas sin climatología van al final de su fase.
  const metric = (value) => finite(value) ? value : -Infinity;
  const sorters = {
    recommended: (a, b) => metric(b.phase_priority) - metric(a.phase_priority)
      || Number(finite(b.recommendation_score)) - Number(finite(a.recommendation_score))
      || Number(!b.ranking_provisional) - Number(!a.ranking_provisional)
      || metric(b.recommendation_score) - metric(a.recommendation_score),
    // A igual cielo despejado, primero la que menos llueve.
    clear: (a, b) => metric(b.clear_probability_pct) - metric(a.clear_probability_pct)
      || metric(finite(b.rain_probability_pct) ? -b.rain_probability_pct : null) - metric(finite(a.rain_probability_pct) ? -a.rain_probability_pct : null),
    astronomy: () => 0,
    duration: (a, b) => metric(b.phase_priority) - metric(a.phase_priority) || metric(b.phase_duration_s) - metric(a.phase_duration_s)
  };
  const sortNotes = {
    recommended: "Orden recomendado: primero totalidad o anularidad; dentro de cada fase, cielo despejado habitual, lluvia, ocultación, duración y altura del Sol.",
    clear: "Ordenadas por cielo despejado habitual.",
    duration: "Ordenadas por fase y, dentro de cada fase, por duración."
  };

  function sortMode() {
    return sorters[sortSelect.value] ? sortSelect.value : "recommended";
  }

  function sortLocations() {
    const sorter = sorters[sortMode()];
    locations.sort((a, b) => sorter(a, b) || locationSort(a, b)); // NaN (ambos sin dato) cuenta como empate
  }

  function updateSortOptions() {
    const option = sortSelect.querySelector('option[value="astronomy"]');
    option.textContent = selectedEvent && selectedEvent.event_family === "lunar" ? "Altura de la Luna" : "Disco solar oculto";
  }

  // Mayor ocultación solar entre las zonas guardadas de un eclipse y dónde se alcanza.
  function bestObscuration(event) {
    const best = (Array.isArray(event.locations) ? event.locations : [])
      .filter((location) => finite(location.obscuration_pct) && location.obscuration_pct > 0)
      .sort((a, b) => b.obscuration_pct - a.obscuration_pct)[0];
    return best ? { pct: best.obscuration_pct, place: best.name || "", country: locationCountry(best) } : null;
  }

  // Eclipse que entró en la ventana de planificación después de exportar los datos.
  function outsideExport(event) {
    return typeof data.planning_end_exclusive === "string" && event.event_date >= data.planning_end_exclusive
      && !(Array.isArray(event.locations) && event.locations.length);
  }

  function updateThresholdNotice() {
    const notice = byId("threshold-notice");
    if (!notice) return;
    notice.replaceChildren();
    notice.hidden = true;
    if (belowThreshold) {
      notice.hidden = false;
      notice.append(node("strong", "", `Ninguna zona alcanza el ${formatted(minSolarObscuration, " %")} de disco solar oculto`),
        node("p", "", `En este eclipse la Luna solo tapa una parte pequeña del Sol desde tierra firme: la mayor ocultación entre las zonas analizadas es del ${formatted(belowThreshold.pct, " %")} (${belowThreshold.place}). Se muestran igualmente como referencia, pero el cielo no llega a oscurecerse y el eclipse solo se aprecia con gafas homologadas. No suele compensar un viaje para verlo.`));
    } else if (selectedEvent.event_family === "solar" && !bestObscuration(selectedEvent) && Array.isArray(selectedEvent.locations) && selectedEvent.locations.length) {
      notice.hidden = false;
      notice.append(node("strong", "", "No se ve desde las zonas analizadas"),
        node("p", "", "La sombra de la Luna no alcanza ninguna de las ubicaciones con datos: el eclipse solo es visible en zonas sin población o en el océano."));
    } else if (outsideExport(selectedEvent)) {
      notice.hidden = false;
      notice.append(node("strong", "", "Eclipse todavía sin datos"),
        node("p", "", `Ha entrado en la ventana de planificación de tres años después de la última preparación de datos, que cubre los eclipses hasta el ${readableDate(data.planning_end_exclusive)} (excluido). Sus zonas y su climatología aparecerán en la próxima actualización.`));
    }
  }

  function prepareCountries() {
    belowThreshold = null;
    if (selectedEvent.event_family === "solar") {
      const best = bestObscuration(selectedEvent);
      if (best && best.pct < minSolarObscuration) belowThreshold = best;
    }
    updateThresholdNotice();
    locations = (Array.isArray(selectedEvent.locations) ? selectedEvent.locations : []).map((location, index) => ({
      ...location, _key: `${selectedEvent.event_id}-${index}`, _country: countryCode(location.country_code)
    })).filter(eligibleLocation);
    updateSortOptions();
    sortLocations();
    const grouped = new Map();
    (Array.isArray(selectedEvent.countries) ? selectedEvent.countries : []).forEach((country) => {
      const code = countryCode(country.country_code);
      grouped.set(code, { ...country, country_code: code, country_name: locationCountry(country) });
    });
    locations.forEach((location) => {
      if (!grouped.has(location._country)) grouped.set(location._country, {
        country_code: location._country, country_name: locationCountry(location), max_obscuration_pct: null, max_body_altitude_deg: null
      });
      const country = grouped.get(location._country);
      if (finite(location.obscuration_pct)) country.max_obscuration_pct = Math.max(finite(country.max_obscuration_pct) ? country.max_obscuration_pct : -Infinity, location.obscuration_pct);
      if (finite(location.body_altitude_deg)) country.max_body_altitude_deg = Math.max(finite(country.max_body_altitude_deg) ? country.max_body_altitude_deg : -Infinity, location.body_altitude_deg);
    });
    countries = [...grouped.values()].filter((country) => selectedEvent.event_family === "lunar" || (finite(country.max_obscuration_pct) && country.max_obscuration_pct >= solarThreshold()));
    const metric = selectedEvent.event_family === "solar" ? "max_obscuration_pct" : "max_body_altitude_deg";
    countries.sort((a, b) => (finite(b[metric]) ? b[metric] : -Infinity) - (finite(a[metric]) ? a[metric] : -Infinity) || collator.compare(a.country_name, b.country_name));
    countrySelect.replaceChildren();
    const all = node("option", "", "Todos los países disponibles");
    all.value = "all";
    countrySelect.append(all);
    countries.forEach((country) => {
      const detail = selectedEvent.event_family === "solar" ? ` · ${formatted(country.max_obscuration_pct, " %")}` : finite(country.max_body_altitude_deg) ? ` · Luna a ${formatted(country.max_body_altitude_deg, "°")}` : "";
      const option = node("option", "", `${country.country_name}${detail}`);
      option.value = country.country_code;
      countrySelect.append(option);
    });
    countrySelect.disabled = countries.length === 0;
    countrySelect.value = "all";
    byId("country-note").textContent = belowThreshold
      ? `Países ordenados por la mayor ocultación solar entre sus zonas analizadas. Ninguna llega al ${formatted(minSolarObscuration, " %")}, así que se muestran todas las que ven algo del eclipse.`
      : selectedEvent.event_family === "solar"
      ? `Países ordenados por la mayor ocultación solar entre sus zonas analizadas. Se muestran países y zonas con al menos un ${formatted(minSolarObscuration, " %")} de disco solar oculto; el porcentaje varía dentro de cada país.`
      : "Países y zonas ordenados por la altura de la Luna en el máximo global. En los eclipses lunares no se utiliza un porcentaje de ocultación solar.";
  }

  function hasClimate(location) {
    if (location.climate_status === "not_prepared") return false;
    return [location.clear_probability_pct, location.rain_probability_pct, location.mean_cloud_cover_pct, location.mean_temperature_c, location.mean_wind_speed_kmh].some(finite);
  }

  function dailyDetails(location) {
    const days = Array.isArray(location.climate_by_day) ? location.climate_by_day.slice().sort((a, b) => a.day_offset - b.day_offset) : [];
    if (!days.length) return null;
    const details = node("details");
    details.append(node("summary", "", "Clima en los días cercanos"));
    const wrapper = node("div", "table-wrap");
    const table = node("table", "climate-table");
    const caption = node("caption", "", "Climatología en la hora de referencia del eclipse");
    caption.style.textAlign = "left";
    caption.style.marginBottom = "5px";
    const head = node("thead");
    const headerRow = node("tr");
    ["Día", "Temp.", "Nubes", "Despejado", "Lluvia"].forEach((label) => {
      const cell = node("th", "", label);
      cell.scope = "col";
      headerRow.append(cell);
    });
    head.append(headerRow);
    const body = node("tbody");
    days.forEach((day) => {
      const row = node("tr", day.day_offset === 0 ? "eclipse-day" : "");
      const offset = day.day_offset;
      const label = offset === 0 ? "Eclipse" : finite(offset) ? `${offset > 0 ? "+" : ""}${offset} ${Math.abs(offset) === 1 ? "día" : "días"}` : "Sin referencia";
      const heading = node("th", "", label);
      heading.scope = "row";
      row.append(heading);
      [formatted(day.mean_temperature_c, " °C"), formatted(day.mean_cloud_cover_pct, " %"), formatted(day.clear_probability_pct, " %"), formatted(day.rain_probability_pct, " %")].forEach((value) => row.append(node("td", "", value === "No disponible" ? "—" : value)));
      row.title = `Cielo: ${sampleLabel(day.valid_cloud_years)}; lluvia: ${sampleLabel(day.valid_rain_years)}.`;
      body.append(row);
    });
    table.append(caption, head, body);
    wrapper.append(table);
    details.append(wrapper, node("p", "table-note", "Despejado y lluvia: frecuencias históricas. Nubes: porcentaje medio de cielo cubierto. —: dato no disponible."));
    return details;
  }

  // Motivo de recomendación de la tarjeta: la métrica en la que esta zona es la mejor
  // del eclipse, con las mismas cifras que ya muestran sus estadísticas. Solo se afirma
  // si ninguna otra zona la iguala o supera en esa métrica.
  function recommendReason(location, event) {
    const others = locations.filter((item) => item !== location);
    const isTop = (value, field) => finite(value) && others.every((item) => !finite(item[field]) || item[field] < value);
    if (location.duration_scope === "local_central" && location.phase_duration_s > 0) {
      // La duración solo se compara con otras fases centrales: fuera de ellas mide el
      // eclipse parcial completo y no es comparable.
      const peers = others.filter((item) => item.duration_scope === "local_central");
      if (peers.every((item) => !finite(item.phase_duration_s) || item.phase_duration_s < location.phase_duration_s)) {
        const phase = location.local_phase === "annular" ? "anularidad" : "totalidad";
        return `La ${phase} más larga de este eclipse: ${duration(location.phase_duration_s)}.`;
      }
    }
    if (isTop(location.clear_probability_pct, "clear_probability_pct")) {
      return `La mayor frecuencia de cielo despejado de este eclipse: ${formatted(location.clear_probability_pct, " %")}.`;
    }
    if (event.event_family === "solar" && isTop(location.obscuration_pct, "obscuration_pct")) {
      return `El disco solar más oculto de este eclipse: ${formatted(location.obscuration_pct, " %")}.`;
    }
    if (isTop(location.body_altitude_deg, "body_altitude_deg")) {
      return `${event.event_family === "lunar" ? "La Luna" : "El Sol"} más alto sobre el horizonte en el máximo: ${formatted(location.body_altitude_deg, "°")}.`;
    }
    return null;
  }

  // Franja central del evento (trayectoria publicada por la NASA), si el derivado la trae.
  function eventBand() {
    if (!derived || !selectedEvent || !derived.bands) return null;
    return derived.bands[selectedEvent.event_id] || null;
  }

  // Contactos C1-C4 de la zona: el derivado los indexa por la posición de la zona
  // dentro de su evento, la misma que forma la segunda parte de ``_key``.
  function zoneContacts(location) {
    if (!derived || !selectedEvent || selectedEvent.event_family !== "solar" || !derived.contacts) return null;
    const byEvent = derived.contacts[selectedEvent.event_id];
    if (!byEvent) return null;
    return byEvent[location._key.slice(location._key.lastIndexOf("-") + 1)] || null;
  }

  const contactRows = [
    ["c1", "C1 · Empieza el parcial"],
    ["c2", "C2 · Empieza la fase central"],
    ["maximum", "Máximo"],
    ["c3", "C3 · Termina la fase central"],
    ["c4", "C4 · Termina el parcial"]
  ];

  // Hora con segundos para los contactos (los formateadores de la página dan HH:MM).
  const secondFormatters = new Map();
  function timeWithSeconds(date, timeZone) {
    if (!secondFormatters.has(timeZone)) {
      try {
        secondFormatters.set(timeZone, new Intl.DateTimeFormat("es-ES", {
          hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone
        }));
      } catch (error) {
        secondFormatters.set(timeZone, null);
      }
    }
    const formatter = secondFormatters.get(timeZone);
    return formatter ? formatter.format(date) : peakTime(date.toISOString());
  }

  function contactsBlock(location, event) {
    const contacts = zoneContacts(location);
    if (!contacts) return null;
    const wrap = node("div", "contacts-block");
    wrap.append(node("h5", "climate-heading", "Contactos del eclipse"));
    const table = node("table", "contacts-table");
    const head = node("tr");
    ["Contacto", "Hora local", "UTC", "Sol"].forEach((label, index) => {
      const cell = node("th", "", label);
      if (!index) cell.setAttribute("scope", "col");
      head.append(cell);
    });
    table.append(head);
    const hasZone = typeof location.timezone === "string" && location.timezone;
    contactRows.forEach(([key, label]) => {
      const entry = contacts[key];
      if (!Array.isArray(entry)) return;
      const date = dateValue(entry[0]);
      if (!date) return;
      const row = node("tr");
      const title = node("th", "", label);
      title.setAttribute("scope", "row");
      const local = hasZone ? timeWithSeconds(date, location.timezone) : "—";
      const utc = timeWithSeconds(date, "UTC");
      const sun = finite(entry[1]) && finite(entry[2]) ? `${formatted(entry[1], "°")} · acimut ${formatted(entry[2], "°")}` : "—";
      row.append(title, node("td", "", local), node("td", "", utc), node("td", "", sun));
      if (entry[3]) {
        const note = node("td", "contact-horizon", "Con el Sol bajo el horizonte: se ve desde la salida del Sol.");
        note.colSpan = 4;
        const noteRow = node("tr");
        noteRow.append(note);
        table.append(row, noteRow);
        return;
      }
      table.append(row);
    });
    wrap.append(table);
    wrap.append(node("p", "contacts-note", "Contactos calculados con los elementos besselianos de la NASA, los mismos del resto de datos astronómicos. La altura y el acimut son del Sol en cada contacto."));
    return wrap;
  }

  function locationCard(location, index, event) {
    const card = node("article", `location-card${selectedLocation === location._key ? " selected" : ""}`);
    card.id = `location-${location._key}`;
    card.dataset.locationKey = location._key;
    card.tabIndex = -1;
    const heading = node("div", "card-heading");
    heading.append(node("span", "rank", String(index + 1)));
    const title = node("div");
    const name = node("h4", "", location.name || "Ubicación sin nombre");
    name.id = `${card.id}-title`;
    card.setAttribute("aria-labelledby", name.id);
    title.append(name, node("span", "location-country", locationCountry(location)));
    heading.append(title);
    card.append(heading);
    const localPhase = phaseNames[location.local_phase] || location.local_phase;
    if (localPhase) card.append(node("span", "phase-label", `Fase visible: ${localPhase}`));
    const durationLabel = location.duration_scope === "global_lunar_phase" ? "Duración de fase global" : location.duration_scope === "local_central" ? "Duración de fase central" : "Duración visible local";
    const durationNote = location.duration_scope === "global_lunar_phase" ? "No garantiza que toda la fase sea visible desde aquí." : location.duration_scope === "local_central" ? "Totalidad o fase anular local" : "Intervalo visible del eclipse";
    const durationOutside = !finite(location.phase_duration_s) && location.duration_complete === false;
    // Nivel resumen: lo que decide. Fase, duración, máximo local y cielo despejado;
    // el resto (coordenadas, UTC, intervalos, tabla diaria) vive en los detalles.
    const summary = node("dl", "card-summary");
    if (event.event_family === "solar") summary.append(stat("Disco solar oculto", formatted(location.obscuration_pct, " %"), "En el máximo local"));
    else {
      const visibility = !finite(location.body_altitude_deg) ? "No disponible" : location.body_altitude_deg > 0 ? "Sobre el horizonte" : location.body_altitude_deg === 0 ? "En el horizonte" : "Bajo el horizonte";
      summary.append(stat("Visibilidad", visibility, "En el máximo global lunar"));
    }
    summary.append(stat(durationLabel, duration(location.phase_duration_s), durationOutside ? "La fase sale del intervalo de cálculo de los elementos NASA" : durationNote));
    summary.append(peakSummaryStat(location, event));
    if (hasClimate(location)) summary.append(clearSummaryStat(location));
    card.append(summary);
    const reason = recommendReason(location, event);
    if (reason) card.append(node("p", "recommend-reason", reason));
    if (!hasClimate(location)) {
      const pending = node("p", "climate-pending");
      pending.append(node("strong", "", "Climatología pendiente"), document.createTextNode("La geometría del eclipse está calculada para esta zona; sus datos meteorológicos aún no están preparados."));
      card.append(pending);
    }
    // Nivel detalles, plegado: su estado se guarda por zona para que reordenar,
    // filtrar o comparar no lo cierre (patrón de divulgación con aria-expanded).
    const detailsRegion = node("div", "card-details");
    detailsRegion.id = `${card.id}-details`;
    const detailsOpen = expandedCards.has(location._key);
    detailsRegion.hidden = !detailsOpen;
    if (finite(location.latitude) && finite(location.longitude)) detailsRegion.append(node("p", "coordinate", `Coordenadas: ${formatted(location.latitude, "°")}, ${formatted(location.longitude, "°")}`));
    const astronomy = node("dl", "astronomy-stats");
    if (event.event_family === "solar") astronomy.append(stat("Disco solar oculto", formatted(location.obscuration_pct, " %"), "En el máximo local"));
    else {
      const visibility = !finite(location.body_altitude_deg) ? "No disponible" : location.body_altitude_deg > 0 ? "Sobre el horizonte" : location.body_altitude_deg === 0 ? "En el horizonte" : "Bajo el horizonte";
      astronomy.append(stat("Visibilidad", visibility, "En el máximo global lunar"));
    }
    astronomy.append(stat(durationLabel, duration(location.phase_duration_s), durationOutside ? "La fase sale del intervalo de cálculo de los elementos NASA" : durationNote));
    astronomy.append(peakStat(location, event));
    astronomy.append(stat("Altura sobre el horizonte", formatted(location.body_altitude_deg, "°"), event.event_family === "lunar" ? "Luna en el máximo global" : "Sol en el máximo local"));
    detailsRegion.append(astronomy);
    const contacts = contactsBlock(location, event);
    if (contacts) detailsRegion.append(contacts);
    const toggleLabel = node("span", "", detailsOpen ? "Ocultar detalles" : "Ver detalles");
    const toggle = node("button", "details-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(detailsOpen));
    toggle.setAttribute("aria-controls", detailsRegion.id);
    const chevron = node("span", "details-chevron", "▾");
    chevron.setAttribute("aria-hidden", "true");
    toggle.append(toggleLabel, chevron);
    toggle.addEventListener("click", () => {
      const nowOpen = !expandedCards.has(location._key);
      if (nowOpen) expandedCards.add(location._key); else expandedCards.delete(location._key);
      detailsRegion.hidden = !nowOpen;
      toggle.setAttribute("aria-expanded", String(nowOpen));
      toggleLabel.textContent = nowOpen ? "Ocultar detalles" : "Ver detalles";
    });
    card.append(toggle, detailsRegion);
    if (!hasClimate(location)) {
      card.append(calendarButton(location, event), compareButton(location));
      return card;
    }
    detailsRegion.append(node("h5", "climate-heading", "Lo habitual a la hora del eclipse"));
    const climate = node("dl", "climate-stats");
    climate.append(probabilityStat("Años con cielo despejado", location.clear_probability_pct, location.clear_range_pct, location.clear_band, location.valid_cloud_years, "clear"));
    climate.append(probabilityStat("Años con lluvia", location.rain_probability_pct, location.rain_range_pct, location.rain_band, location.valid_rain_years, "rain", "rain-stat"));
    detailsRegion.append(climate, climateMeaning(location));
    const secondary = node("div", "weather-secondary");
    [["Nubosidad", location.mean_cloud_cover_pct, " %"], ["Temperatura", location.mean_temperature_c, " °C"], ["Viento", location.mean_wind_speed_kmh, " km/h"]].forEach(([label, value, unit]) => {
      const item = node("span", "", `${label}: `);
      item.append(node("strong", "", formatted(value, unit)));
      secondary.append(item);
    });
    detailsRegion.append(secondary);
    if ([location.valid_cloud_years, location.valid_rain_years].some((value) => finite(value) && value > 0 && value < 15)) detailsRegion.append(node("p", "provisional-note", "Climatología provisional: cobertura histórica limitada."));
    else if (location.climate_status === "partial") detailsRegion.append(node("p", "climate-partial", "Parte de los datos meteorológicos todavía no está disponible."));
    const daily = dailyDetails(location);
    if (daily) detailsRegion.append(daily);
    card.append(destinationButton(location), calendarButton(location, event), compareButton(location));
    return card;
  }

  // Elegir el destino abre el panel con el pronóstico y los alojamientos consultados en directo.
  function destinationButton(location) {
    const chosen = destinationKey === location._key;
    const button = node("button", `destination-button${chosen ? " chosen" : ""}`, chosen ? "Destino elegido · ver panel" : "Elegir como destino");
    button.type = "button";
    button.disabled = !finite(location.latitude) || !finite(location.longitude) || !window.EclipseLive;
    button.addEventListener("click", () => chooseLocation(location, true));
    return button;
  }

  function compareButton(location) {
    const included = compareKeys.includes(location._key);
    const full = !included && compareKeys.length >= maxCompare;
    const button = node("button", `compare-button${included ? " chosen" : ""}`, included ? "Quitar de la comparación" : "Comparar con otras zonas");
    button.type = "button";
    button.setAttribute("aria-pressed", String(included));
    button.disabled = full;
    if (full) button.title = `Ya hay ${maxCompare} zonas en la comparación: quita una para añadir esta.`;
    button.addEventListener("click", () => toggleCompare(location));
    return button;
  }

  function toggleCompare(location) {
    // Las tarjetas se vuelven a dibujar: el foco vuelve al mismo botón para no perder el sitio.
    const fromMap = Boolean(document.activeElement && document.activeElement.closest("#map-detail"));
    compareKeys = compareKeys.includes(location._key)
      ? compareKeys.filter((key) => key !== location._key)
      : [...compareKeys, location._key].slice(0, maxCompare);
    renderLocations();
    if (selectedLocation === location._key) showMapDetail(location);
    const scope = fromMap ? byId("map-detail") : byId(`location-${location._key}`);
    const again = scope && scope.querySelector(".compare-button");
    if (again) again.focus({ preventScroll: true });
  }

  // El botón flotante solo se ve si hay zonas en la comparación y la tabla no está ya en pantalla.
  let compareInView = false;
  function updateCompareFloat() {
    byId("compare-float").hidden = byId("compare-panel").hidden || compareInView;
    // El salto mapa/destinos del móvil se apila encima del botón de comparación.
    document.body.classList.toggle("compare-float-visible", !byId("compare-float").hidden);
  }

  // Contenido de una fila: se reutilizan las mismas piezas de la tarjeta (hora local, rango y categoría).
  function statContent(item) {
    return [...item.querySelector("dd").childNodes];
  }

  function compareRows(event) {
    const solar = event.event_family === "solar";
    const sameScope = (zones) => new Set(zones.map((location) => location.duration_scope)).size === 1;
    return [
      { label: "Fase visible", cell: (location) => [phaseNames[location.local_phase] || location.local_phase || "No disponible"] },
      solar
        ? { label: "Disco solar oculto", value: (location) => location.obscuration_pct, best: "max", cell: (location) => [formatted(location.obscuration_pct, " %")] }
        : { label: "Altura de la Luna", value: (location) => location.body_altitude_deg, best: "max", cell: (location) => [formatted(location.body_altitude_deg, "°")] },
      // Totalidad y duración visible de una parcial no se comparan entre sí: solo se resalta con la misma fase.
      { label: solar ? "Duración" : "Duración de fase global", value: (location) => location.phase_duration_s, best: solar ? "max" : null, comparable: sameScope,
        cell: (location) => [duration(location.phase_duration_s), node("small", "", location.duration_scope === "local_central" ? "Totalidad o fase anular" : location.duration_scope === "global_lunar_phase" ? "Igual en todas las zonas" : "Intervalo visible")] },
      { label: solar ? "Máximo local" : "Máximo global", cell: (location) => statContent(peakStat(location, event)) },
      solar && { label: "Altura del Sol", value: (location) => location.body_altitude_deg, best: "max", cell: (location) => [formatted(location.body_altitude_deg, "°")] },
      { label: "Años con cielo despejado", climate: true, value: (location) => location.clear_probability_pct, best: "max",
        cell: (location) => statContent(probabilityStat("", location.clear_probability_pct, location.clear_range_pct, location.clear_band, location.valid_cloud_years, "clear")) },
      { label: "Años con lluvia", climate: true, value: (location) => location.rain_probability_pct, best: "min",
        cell: (location) => statContent(probabilityStat("", location.rain_probability_pct, location.rain_range_pct, location.rain_band, location.valid_rain_years, "rain")) },
      { label: "Nubosidad media", climate: true, value: (location) => location.mean_cloud_cover_pct, best: "min", cell: (location) => [formatted(location.mean_cloud_cover_pct, " %")] },
      { label: "Temperatura media", climate: true, cell: (location) => [formatted(location.mean_temperature_c, " °C")] }
    ].filter(Boolean);
  }

  // Tabla con una columna por zona. Se resalta el mejor valor de cada fila cuando hay diferencias.
  function renderCompare() {
    const panel = byId("compare-panel");
    const jump = byId("compare-jump");
    const zones = compareKeys.map((key) => locations.find((location) => location._key === key)).filter(Boolean);
    panel.hidden = zones.length === 0;
    jump.hidden = zones.length === 0;
    jump.textContent = `Ver la comparación (${zones.length})`;
    const float = byId("compare-float");
    float.textContent = `Ver comparación (${zones.length}/${maxCompare})`;
    float.setAttribute("aria-label", `Ir a la comparación: ${zones.length} de ${maxCompare} zonas`);
    updateCompareFloat();
    if (!zones.length) return;
    byId("compare-note").textContent = zones.length === 1
      ? "Añade otra zona con «Comparar con otras zonas» en su tarjeta o en la ficha del mapa (hasta 3)."
      : `${zones.length} zonas de este eclipse. Se resalta el mejor valor de cada fila; los porcentajes son lo habitual en cada lugar, no el pronóstico.`;
    const table = node("table", "compare-table");
    table.append(node("caption", "visually-hidden", "Comparación de zonas para observar el eclipse"));
    const headRow = node("tr");
    headRow.append(node("td"));
    zones.forEach((location) => {
      const cell = node("th");
      cell.scope = "col";
      const remove = node("button", "compare-remove", "Quitar");
      remove.type = "button";
      remove.setAttribute("aria-label", `Quitar ${location.name || "zona"} de la comparación`);
      remove.addEventListener("click", () => toggleCompare(location));
      cell.append(node("strong", "", location.name || "Zona sin nombre"), node("span", "location-country", locationCountry(location)), remove);
      headRow.append(cell);
    });
    const head = node("thead");
    head.append(headRow);
    const body = node("tbody");
    compareRows(selectedEvent).forEach((row) => {
      const tr = node("tr");
      const label = node("th", "", row.label);
      label.scope = "row";
      tr.append(label);
      const candidates = zones.filter((location) => !row.climate || hasClimate(location));
      const values = row.best ? candidates.map(row.value).filter(finite) : [];
      const comparable = values.length >= 2 && Math.max(...values) !== Math.min(...values) && (!row.comparable || row.comparable(candidates));
      const target = row.best === "max" ? Math.max(...values) : Math.min(...values);
      zones.forEach((location) => {
        const cell = node("td");
        if (row.climate && !hasClimate(location)) cell.append(node("span", "unavailable", "Climatología pendiente"));
        else cell.append(...row.cell(location));
        if (comparable && row.value(location) === target && (!row.climate || hasClimate(location))) {
          cell.classList.add("best");
          cell.append(node("span", "best-tag", "Mejor"));
        }
        tr.append(cell);
      });
      body.append(tr);
    });
    const actions = node("tr", "compare-actions");
    actions.append(node("td"));
    zones.forEach((location) => {
      const cell = node("td");
      cell.append(destinationButton(location));
      actions.append(cell);
    });
    body.append(actions);
    table.append(head, body);
    byId("compare-table").replaceChildren(table);
  }

  function visibleLocations() {
    return countrySelect.value === "all" ? locations : locations.filter((location) => location._country === countrySelect.value);
  }

  // La búsqueda compara sin mayúsculas ni acentos: «malaga» encuentra «Málaga».
  function normalizeText(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  function matchesQuery(location) {
    return !locationQuery || normalizeText(location.name).includes(normalizeText(locationQuery));
  }

  function clearLocationSearch(refocus = false) {
    locationQuery = "";
    if (searchInput) searchInput.value = "";
    if (searchClear) searchClear.hidden = true;
    locationsPage = 0;
    renderLocations();
    if (refocus && searchInput) searchInput.focus({ preventScroll: true });
  }

  // Filtros de la barra lateral (fase, climatología y duración mínima) aplicados
  // sobre las zonas del país elegido y la búsqueda por nombre. El orden ya viene
  // dado por sortLocations(); aquí solo se descarta lo que no pasa los filtros.
  function filteredLocations() {
    let list = visibleLocations();
    const phase = phaseSelect ? phaseSelect.value : "all";
    if (phase === "central") list = list.filter((location) => ["total", "annular", "hybrid"].includes(location.local_phase));
    else if (phase && phase !== "all") list = list.filter((location) => location.local_phase === phase);
    if (climateOnly && climateOnly.checked) list = list.filter(hasClimate);
    const minDuration = durationSelect ? Number(durationSelect.value) || 0 : 0;
    if (minDuration > 0) list = list.filter((location) => finite(location.phase_duration_s) && location.phase_duration_s >= minDuration);
    if (locationQuery) list = list.filter(matchesQuery);
    return list;
  }

  // Grupos de filtro que difieren de su valor por defecto (país y búsqueda
  // incluidos); gobierna el botón «Limpiar filtros» de la barra y el contador
  // del botón «Filtros» que la abre en pantallas estrechas.
  function activeFilterCount() {
    let count = 0;
    if (countrySelect.value !== "all") count += 1;
    if (locationQuery) count += 1;
    if (phaseSelect && phaseSelect.value && phaseSelect.value !== "all") count += 1;
    if (climateOnly && climateOnly.checked) count += 1;
    if (durationSelect && (Number(durationSelect.value) || 0) > 0) count += 1;
    return count;
  }

  function updateFiltersUi() {
    const count = activeFilterCount();
    if (filtersClear) filtersClear.hidden = count === 0;
    if (filtersOpen) {
      filtersOpen.textContent = count ? `Filtros · ${count}` : "Filtros";
      filtersOpen.setAttribute("aria-label", count ? `Abrir los filtros (${count} activos)` : "Abrir los filtros");
    }
  }

  // Vacía la búsqueda y todos los filtros. El país vuelve a «todos» pasando por
  // chooseCountry, para que el mapa y la URL queden en consonancia.
  function clearAllFilters(refocus = false) {
    locationQuery = "";
    if (searchInput) searchInput.value = "";
    if (searchClear) searchClear.hidden = true;
    if (phaseSelect) phaseSelect.value = "all";
    if (durationSelect) durationSelect.value = "0";
    if (climateOnly) climateOnly.checked = false;
    locationsPage = 0;
    if (countrySelect.value !== "all") chooseCountry("all", false);
    else renderLocations();
    if (refocus && searchInput) searchInput.focus({ preventScroll: true });
  }

  // Las opciones de fase salen de las fases realmente presentes en las zonas del
  // eclipse elegido; en un solar se ofrece además el atajo «Totalidad o
  // anularidad». El filtro de duración solo se muestra en solares: en los
  // lunares la duración guardada es la de la fase global, igual para todas las
  // zonas, y filtrar por ella no discriminaría nada.
  function buildPhaseOptions() {
    if (!phaseSelect || !selectedEvent) return;
    const present = new Set(locations.map((location) => location.local_phase).filter(Boolean));
    const solar = selectedEvent.event_family === "solar";
    const options = [["all", "Todas las fases"]];
    if (solar && ["total", "annular", "hybrid"].some((phase) => present.has(phase))) options.push(["central", "Totalidad o anularidad"]);
    const labels = solar
      ? { total: "Totalidad", annular: "Anularidad", hybrid: "Híbrido", partial: "Parcial" }
      : { total: "Total", partial: "Parcial", penumbral: "Penumbral" };
    Object.keys(labels).forEach((phase) => { if (present.has(phase)) options.push([phase, labels[phase]]); });
    phaseSelect.replaceChildren(...options.map(([value, label]) => {
      const option = node("option", "", label);
      option.value = value;
      return option;
    }));
    phaseSelect.value = "all";
    if (durationField) durationField.hidden = !solar;
  }

  // Paginador bajo la rejilla: rango visible y página actual; las flechas se
  // deshabilitan en los extremos. Con una sola página no se muestra.
  function updatePager(total, pageTotal) {
    if (!pager) return;
    pager.hidden = total <= pageSize;
    if (pager.hidden) return;
    const from = locationsPage * pageSize + 1;
    const to = Math.min(total, from + pageSize - 1);
    pageRange.textContent = `${from}–${to} de ${total}`;
    pageCountLabel.textContent = `Página ${locationsPage + 1} de ${pageTotal}`;
    pagePrev.disabled = locationsPage <= 0;
    pageNext.disabled = locationsPage >= pageTotal - 1;
  }

  // Al pasar de página la vista vuelve al título de la rejilla (no a lo alto de
  // la página), respetando la preferencia de movimiento reducido como el resto
  // de saltos de la interfaz.
  function goToPage(page) {
    const pageTotal = Math.max(1, Math.ceil(filteredLocations().length / pageSize));
    locationsPage = Math.max(0, Math.min(pageTotal - 1, page));
    renderLocations();
    const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    byId("locations-title").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }

  function renderLocations() {
    locationContainer.replaceChildren();
    const countryFiltered = visibleLocations();
    const filtered = filteredLocations();
    const empty = byId("locations-empty");
    empty.hidden = filtered.length > 0;
    const selectedCountry = countries.find((country) => country.country_code === countrySelect.value);
    byId("locations-title").textContent = selectedCountry ? `Zonas de ${selectedCountry.country_name}` : "Ubicaciones para observar";
    if (!filtered.length && countryFiltered.length) {
      // Hay zonas en el ámbito elegido, pero la búsqueda o los filtros las ocultan todas.
      const clear = node("button", "secondary-button", "Limpiar búsqueda y filtros");
      clear.type = "button";
      clear.addEventListener("click", () => clearAllFilters(true));
      empty.replaceChildren(
        node("strong", "", locationQuery ? `Sin coincidencias para «${locationQuery}»` : "Sin coincidencias con estos filtros"),
        node("p", "", locationQuery
          ? `Ninguna ubicación ${selectedCountry ? `de ${selectedCountry.country_name}` : "de este eclipse"} pasa la búsqueda y los filtros actuales. Prueba con menos letras o limpia los filtros.`
          : "Ninguna ubicación pasa los filtros actuales. Afloja la fase, la duración mínima o la climatología, o limpia los filtros para verlas todas."),
        clear
      );
    } else if (!filtered.length) {
      const rawLocations = Array.isArray(selectedEvent.locations) ? selectedEvent.locations : [];
      const thresholdEmpty = selectedEvent.event_family === "solar" && rawLocations.length > 0;
      const outside = outsideExport(selectedEvent);
      empty.replaceChildren(
        node("strong", "", selectedCountry ? "Zonas pendientes de preparar" : thresholdEmpty ? "Sin zonas desde las que se vea" : outside ? "Eclipse todavía sin datos" : "Ubicaciones pendientes de preparar"),
        node("p", "", selectedCountry ? "Este país figura entre los resultados astronómicos, pero sus zonas todavía no están incluidas en esta descarga."
          : thresholdEmpty ? "La sombra de la Luna no alcanza ninguna de las ubicaciones analizadas."
          : outside ? `Los datos preparados cubren los eclipses hasta el ${readableDate(data.planning_end_exclusive)} (excluido). Este se añadirá con sus zonas y su climatología en la próxima actualización.`
          : "El eclipse está en el catálogo. Sus ubicaciones y datos meteorológicos todavía no están disponibles en esta descarga.")
      );
    }
    const pageTotal = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (locationsPage > pageTotal - 1) locationsPage = pageTotal - 1;
    if (locationsPage < 0) locationsPage = 0;
    const shown = filtered.slice(locationsPage * pageSize, (locationsPage + 1) * pageSize);
    // El índice global mantiene la numeración de las tarjetas continua entre páginas.
    shown.forEach((location, index) => locationContainer.append(locationCard(location, locationsPage * pageSize + index, selectedEvent)));
    updatePager(filtered.length, pageTotal);
    const preparedCount = filtered.filter(hasClimate).length;
    const lunar = selectedEvent.event_family === "lunar";
    const order = sortMode() === "astronomy" ? (lunar ? "Ordenadas por altura de la Luna." : "Ordenadas por disco solar oculto.")
      : sortMode() === "recommended" && lunar ? "Orden recomendado: cielo despejado habitual, lluvia y altura de la Luna."
      : sortNotes[sortMode()];
    const cdsCount = filtered.filter((location) => location.climate_source === "copernicus_cds_era5").length;
    const sourceNote = cdsCount ? ` Climatología ERA5; en ${cdsCount} ${cdsCount === 1 ? "zona" : "zonas"} se obtuvo de Copernicus por regiones.` : "";
    // Filtros de la barra distintos del país y de la búsqueda (fase, climatología, duración).
    const sidebarFilters = activeFilterCount() - (countrySelect.value !== "all" ? 1 : 0) - (locationQuery ? 1 : 0);
    byId("locations-note").textContent = locationQuery && sidebarFilters > 0
      ? filtered.length ? `${filtered.length} de ${countryFiltered.length} ubicaciones coinciden con «${locationQuery}» y pasan los filtros.` : "Ninguna ubicación coincide con la búsqueda y los filtros."
      : locationQuery
        ? filtered.length ? `${filtered.length} de ${countryFiltered.length} ubicaciones coinciden con «${locationQuery}».` : "Ninguna ubicación coincide con la búsqueda."
        : sidebarFilters > 0
          ? filtered.length ? `${filtered.length} de ${countryFiltered.length} ubicaciones pasan los filtros · ${preparedCount} con climatología.` : "Ninguna ubicación pasa los filtros actuales."
          : filtered.length ? `${filtered.length} zonas analizadas · ${preparedCount} con climatología. ${order}${sourceNote}` : "Los resultados aparecerán cuando estén preparados.";
    updateFiltersUi();
    renderCompare();
  }

  function project(longitude, latitude) {
    return [(longitude + 180) * mapWidth / 360, (90 - latitude) * mapHeight / 180];
  }

  function geometryPath(geometry) {
    const polygons = geometry && geometry.type === "Polygon" ? [geometry.coordinates] : geometry && geometry.type === "MultiPolygon" ? geometry.coordinates : [];
    return polygons.map((polygon) => polygon.map((ring) => ring.filter((point) => Array.isArray(point) && finite(point[0]) && finite(point[1])).map((point, index) => {
      const [x, y] = project(point[0], point[1]);
      return `${index ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(" ") + " Z").join(" ")).join(" ");
  }

  function activateOnKeyboard(element, action) {
    element.addEventListener("click", action);
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        action();
      }
    });
  }

  function updateMapView() {
    if (leafletMap) {
      const zoom = leafletMap.getZoom();
      const container = byId("map-container");
      container.classList.toggle("show-labels", zoom >= leafletLabelZoom);
      container.classList.toggle("map-near", zoom >= leafletNearZoom);
      byId("map-zoom-in").disabled = zoom >= leafletMap.getMaxZoom();
      byId("map-zoom-out").disabled = zoom <= leafletMap.getMinZoom();
      return;
    }
    if (!mapSvg) return;
    const width = mapWidth / mapZoom;
    const height = mapHeight / mapZoom;
    mapCenter[0] = Math.max(width / 2, Math.min(mapWidth - width / 2, mapCenter[0]));
    mapCenter[1] = Math.max(height / 2, Math.min(mapHeight - height / 2, mapCenter[1]));
    mapSvg.setAttribute("viewBox", `${mapCenter[0] - width / 2} ${mapCenter[1] - height / 2} ${width} ${height}`);
    mapMarkers.forEach((entry) => {
      entry.dot.setAttribute("r", 4.4 / mapZoom);
      entry.hit.setAttribute("r", 9 / mapZoom);
      entry.focus.setAttribute("r", 7.5 / mapZoom);
      const strokeWidth = entry.group.classList.contains("selected") ? 2 : entry.group.classList.contains("pending") ? 1.6 : 1.2;
      entry.dot.setAttribute("stroke-width", strokeWidth / mapZoom);
      entry.focus.setAttribute("stroke-width", 1.7 / mapZoom);
      entry.label.setAttribute("x", 7 / mapZoom);
      entry.label.setAttribute("y", 3.6 / mapZoom);
      entry.label.setAttribute("font-size", 10.5 / mapZoom);
      entry.label.setAttribute("stroke-width", 3 / mapZoom);
    });
    // Con el mapa ampliado se rotulan los puntos para distinguir zonas cercanas.
    mapSvg.classList.toggle("show-labels", mapZoom >= labelZoom);
    byId("map-container").classList.toggle("can-drag", mapZoom > 1);
    byId("map-zoom-in").disabled = mapZoom >= maxMapZoom;
    byId("map-zoom-out").disabled = mapZoom <= 1;
  }

  // Acerca o aleja manteniendo fijo el punto del mapa que está bajo el cursor.
  function zoomMapAt(factor, svgPoint) {
    const next = Math.max(1, Math.min(maxMapZoom, mapZoom * factor));
    if (next === mapZoom) return;
    const anchor = svgPoint || mapCenter;
    mapCenter = [anchor[0] - (anchor[0] - mapCenter[0]) * mapZoom / next, anchor[1] - (anchor[1] - mapCenter[1]) * mapZoom / next];
    mapZoom = next;
    updateMapView();
  }

  function svgPointFromEvent(event) {
    const matrix = mapSvg && mapSvg.getScreenCTM();
    if (!matrix) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return [point.x, point.y];
  }

  function focusCountry(code) {
    if (leafletMap) {
      const points = locations.filter((location) => location._country === code && finite(location.latitude) && finite(location.longitude)).map((location) => [location.latitude, location.longitude]);
      if (!points.length || code === "all") resetLeafletView();
      else leafletMap.fitBounds(points, { padding: [50, 50], maxZoom: 7 });
      return;
    }
    const points = locations.filter((location) => location._country === code && finite(location.latitude) && finite(location.longitude)).map((location) => project(location.longitude, location.latitude));
    if (!points.length || code === "all") {
      mapZoom = 1;
      mapCenter = [mapWidth / 2, mapHeight / 2];
    } else {
      const xs = points.map((point) => point[0]);
      const ys = points.map((point) => point[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      mapCenter = [(minX + maxX) / 2, (minY + maxY) / 2];
      mapZoom = Math.min(6, Math.max(1, Math.min(mapWidth / (maxX - minX + 110), mapHeight / (maxY - minY + 70))));
    }
    updateMapView();
  }

  function updateMapSelection() {
    if (leafletMap) {
      countryLayer.eachLayer((layer) => {
        const element = layer.getElement && layer.getElement();
        if (!element) return;
        const selected = layer.feature.properties._code === countrySelect.value;
        element.classList.toggle("selected", selected);
        if (element.classList.contains("available")) element.setAttribute("aria-pressed", String(selected));
      });
      mapMarkers.forEach(({ marker }, key) => {
        const location = locations.find((item) => item._key === key);
        const visible = countrySelect.value === "all" || location._country === countrySelect.value;
        if (visible && !markerLayer.hasLayer(marker)) markerLayer.addLayer(marker);
        if (!visible && markerLayer.hasLayer(marker)) markerLayer.removeLayer(marker);
        const selected = selectedLocation === key;
        marker.setZIndexOffset(selected ? 1000 : 0);
        const element = marker.getElement();
        if (element) {
          element.classList.toggle("selected", selected);
          element.setAttribute("aria-pressed", String(selected));
        }
      });
    } else if (mapSvg) {
      mapSvg.querySelectorAll(".map-country[data-country]").forEach((path) => {
        const selected = path.dataset.country === countrySelect.value;
        path.classList.toggle("selected", selected);
        if (path.classList.contains("available")) path.setAttribute("aria-pressed", String(selected));
      });
      mapMarkers.forEach(({ group }, key) => {
        const location = locations.find((item) => item._key === key);
        group.hidden = countrySelect.value !== "all" && location._country !== countrySelect.value;
        group.style.display = group.hidden ? "none" : "";
        const selected = selectedLocation === key;
        group.classList.toggle("selected", selected);
        group.setAttribute("aria-pressed", String(selected));
      });
    }
    updateMapView();
    const country = countries.find((item) => item.country_code === countrySelect.value);
    const location = locations.find((item) => item._key === selectedLocation);
    byId("map-selection").textContent = location ? `${location.name} · ${locationCountry(location)}${selectedEvent.event_family === "solar" ? ` · ${formatted(location.obscuration_pct, " %")} de disco solar oculto` : ` · Luna a ${formatted(location.body_altitude_deg, "°")}`}` : country ? `${country.country_name} · ${visibleLocations().length} zonas disponibles` : `${countries.length} países disponibles · ${locations.length} zonas analizadas`;
  }

  function chooseCountry(code, zoom = true) {
    if (![...countrySelect.options].some((option) => option.value === code)) return;
    countrySelect.value = code;
    locationsPage = 0;
    selectedLocation = null;
    destinationKey = null;
    if (window.EclipseLive) window.EclipseLive.hide();
    renderLocations();
    updateMapSelection();
    showMapHint();
    syncUrl();
    if (zoom) focusCountry(code);
  }

  // Selecciona una zona sin mover la página: se resalta en el mapa y en su tarjeta, y sus datos
  // aparecen en la ficha junto al mapa. Solo «Elegir como destino» abre el panel de abajo.
  function chooseLocation(location, openPanel = false, options = null) {
    // El filtro de país solo cambia si ocultaría la zona elegida.
    if (countrySelect.value !== "all" && countrySelect.value !== location._country) countrySelect.value = location._country;
    selectedLocation = location._key;
    if (!openPanel && destinationKey !== location._key) {
      destinationKey = null;
      if (window.EclipseLive) window.EclipseLive.hide();
    }
    if (openPanel) destinationKey = location._key;
    // La tarjeta elegida puede estar en otra página: se trae a la suya para que
    // quede dibujada y resaltada; si los filtros la ocultan, la ficha del mapa
    // sigue mostrando sus datos.
    const index = filteredLocations().findIndex((item) => item._key === selectedLocation);
    if (index >= 0) locationsPage = Math.floor(index / pageSize);
    renderLocations();
    updateMapSelection();
    showMapDetail(location);
    syncUrl();
    if (!openPanel) return;
    renderPlanB(location);
    if (window.EclipseLive && finite(location.latitude) && finite(location.longitude)) window.EclipseLive.show(location, selectedEvent, options || undefined);
    const panel = byId("destination-panel");
    if (panel && !panel.hidden) {
      panel.focus({ preventScroll: true });
      panel.scrollIntoView({ block: "start", behavior: "auto" });
    }
  }

  function scrollToCard(location) {
    const card = byId(`location-${location._key}`);
    if (!card) return;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "center", behavior: "auto" });
  }

  function showMapHint() {
    const detail = byId("map-detail");
    if (!detail) return;
    const box = node("div", "map-detail-hint");
    box.append(node("strong", "", "Elige un punto del mapa"), node("p", "", "Sus datos aparecerán aquí sin salir del mapa. Para acercar, usa Ctrl + rueda del ratón o los botones + y −; al ampliar se muestran los nombres de las zonas."));
    detail.replaceChildren(box);
  }

  function metricText(location) {
    return selectedEvent.event_family === "solar" ? `${formatted(location.obscuration_pct, " %")} oculto` : `Luna a ${formatted(location.body_altitude_deg, "°")}`;
  }

  // Ficha compacta junto al mapa con los datos de la zona seleccionada.
  function showMapDetail(location) {
    const detail = byId("map-detail");
    if (!detail) return;
    const head = node("div", "map-detail-head");
    head.append(node("h4", "", location.name || "Zona sin nombre"), node("span", "location-country", locationCountry(location)));
    const localPhase = phaseNames[location.local_phase] || location.local_phase;
    if (localPhase) head.append(node("span", "phase-label", `Fase visible: ${localPhase}`));
    const astronomy = node("dl", "map-detail-stats");
    if (selectedEvent.event_family === "solar") astronomy.append(stat("Disco solar oculto", formatted(location.obscuration_pct, " %")));
    else astronomy.append(stat("Altura de la Luna", formatted(location.body_altitude_deg, "°")));
    const central = location.duration_scope === "local_central";
    astronomy.append(stat(central ? "Fase central" : location.duration_scope === "global_lunar_phase" ? "Fase global" : "Duración visible", duration(location.phase_duration_s)));
    astronomy.append(peakStat(location, selectedEvent));
    if (selectedEvent.event_family === "solar") astronomy.append(stat("Altura del Sol", formatted(location.body_altitude_deg, "°")));
    detail.replaceChildren(head, astronomy);
    if (hasClimate(location)) {
      const climate = node("dl", "map-detail-stats climate");
      climate.append(probabilityStat("Años despejados", location.clear_probability_pct, location.clear_range_pct, location.clear_band, location.valid_cloud_years, "clear"));
      climate.append(probabilityStat("Años con lluvia", location.rain_probability_pct, location.rain_range_pct, location.rain_band, location.valid_rain_years, "rain", "rain-stat"));
      detail.append(climate, climateMeaning(location));
    } else {
      detail.append(node("p", "climate-pending", "Climatología pendiente para esta zona."));
    }
    const actions = node("div", "map-detail-actions");
    const choose = destinationButton(location);
    const card = node("button", "secondary-button", "Ver tarjeta completa");
    card.type = "button";
    card.addEventListener("click", () => scrollToCard(location));
    actions.append(choose, compareButton(location), calendarButton(location, selectedEvent), card);
    detail.append(actions);
  }

  // Al pulsar un punto se buscan los que se solapan en pantalla. Si hay varios, la ficha los lista
  // y el mapa se acerca a ellos para separarlos.
  function pickFromMap(location) {
    let screen;
    if (leafletMap) {
      // Con una animación de zoom en curso las posiciones en pantalla no son las finales.
      leafletMap.stop();
      // Posición en píxeles del contenedor de Leaflet al zoom actual.
      screen = (item) => {
        const point = leafletMap.latLngToContainerPoint([item.latitude, item.longitude]);
        return [point.x, point.y];
      };
    } else {
      const matrix = mapSvg && mapSvg.getScreenCTM();
      // Píxeles de pantalla por unidad del SVG; ya incluye el zoom del viewBox.
      const pixelsPerUnit = matrix ? Math.hypot(matrix.a, matrix.b) : 1;
      screen = (item) => project(item.longitude, item.latitude).map((value) => value * pixelsPerUnit);
    }
    const isShown = (entry) => leafletMap ? markerLayer.hasLayer(entry.marker) : !entry.group.hidden;
    const [x, y] = screen(location);
    const near = locations.filter((item) => {
      const entry = mapMarkers.get(item._key);
      if (!entry || !isShown(entry) || !finite(item.latitude) || !finite(item.longitude)) return false;
      const [ix, iy] = screen(item);
      return Math.hypot(ix - x, iy - y) < 12;
    });
    if (near.length <= 1) {
      chooseLocation(location);
      return;
    }
    if (leafletMap) {
      const zoom = Math.min(leafletMaxZoom, Math.max(leafletMap.getZoom() + 2, leafletLabelZoom));
      leafletMap.fitBounds(near.map((item) => [item.latitude, item.longitude]), { padding: [70, 70], maxZoom: zoom });
    } else {
      const cx = near.reduce((sum, item) => sum + project(item.longitude, item.latitude)[0], 0) / near.length;
      const cy = near.reduce((sum, item) => sum + project(item.longitude, item.latitude)[1], 0) / near.length;
      zoomMapAt(4, [cx, cy]);
    }
    const detail = byId("map-detail");
    const box = node("div", "map-detail-cluster");
    box.append(node("strong", "", `${near.length} zonas muy próximas`), node("p", "", "El mapa se ha acercado para separarlas. Elige una:"));
    const list = node("ul", "cluster-list");
    // Primero la zona pulsada y después las demás por cercanía.
    near.sort((a, b) => Math.hypot(project(a.longitude, a.latitude)[0] - x, project(a.longitude, a.latitude)[1] - y)
      - Math.hypot(project(b.longitude, b.latitude)[0] - x, project(b.longitude, b.latitude)[1] - y)).forEach((item) => {
      const entry = node("li");
      const button = node("button", "cluster-item");
      button.type = "button";
      button.append(node("strong", "", item.name || "Zona"), node("span", "", `${locationCountry(item)} · ${metricText(item)}${hasClimate(item) && finite(item.clear_probability_pct) ? ` · despejado el ${formatted(item.clear_probability_pct, " %")} de los años` : ""}`));
      button.addEventListener("click", () => chooseLocation(item));
      entry.append(button);
      list.append(entry);
    });
    box.append(list);
    detail.replaceChildren(box);
  }

  // Arrastrar con el botón izquierdo (o el dedo) desplaza el mapa ampliado.
  // Si el puntero se ha movido, se anula el clic siguiente para no seleccionar
  // el país o el punto donde termina el arrastre.
  function enableMapDrag(container) {
    let drag = null;
    let suppressClick = false;
    container.addEventListener("pointerdown", (event) => {
      if (!mapSvg || event.button !== 0 || mapZoom <= 1) return;
      const matrix = mapSvg.getScreenCTM();
      if (!matrix || !matrix.a) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, center: [...mapCenter], scale: 1 / matrix.a, moved: false };
    });
    container.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        container.setPointerCapture(drag.id);
        container.classList.add("dragging");
      }
      event.preventDefault();
      mapCenter = [drag.center[0] - dx * drag.scale, drag.center[1] - dy * drag.scale];
      updateMapView();
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      suppressClick = drag.moved;
      drag = null;
      container.classList.remove("dragging");
    };
    container.addEventListener("pointerup", endDrag);
    container.addEventListener("pointercancel", endDrag);
    container.addEventListener("click", (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.stopPropagation();
      event.preventDefault();
    }, true);
  }

  function darkTheme() {
    const root = document.documentElement;
    return root.dataset.theme === "dark" || (!root.dataset.theme && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  // Teselas de Esri, las mismas que el mapa del destino: no piden clave ni cabecera Referer y
  // funcionan con la página abierta como archivo local. Si ninguna carga, se rellenan los países
  // con el color de tierra para que el mapa siga siendo legible.
  function setWorldTiles() {
    const container = byId("map-container");
    tileGroup.clearLayers();
    let loaded = false;
    const urls = darkTheme()
      ? [`${esriTiles}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${esriTiles}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`]
      : [`${esriTiles}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`];
    urls.forEach((url, position) => {
      const layer = window.L.tileLayer(url, {
        maxZoom: leafletMaxZoom,
        attribution: position ? "" : 'Teselas &copy; <a href="https://www.esri.com/">Esri</a> · Países &copy; <a href="https://www.naturalearthdata.com/">Natural Earth</a>'
      });
      layer.on("tileload", () => { loaded = true; container.classList.remove("tiles-offline"); });
      layer.on("tileerror", () => { if (!loaded) container.classList.add("tiles-offline"); });
      tileGroup.addLayer(layer);
    });
  }

  function resetLeafletView() {
    if (leafletMap) leafletMap.fitBounds(worldBounds, { padding: [4, 4] });
  }

  function ensureLeafletMap(container) {
    if (leafletMap) return leafletMap;
    container.replaceChildren();
    container.classList.add("leaflet-world");
    leafletMap = window.L.map(container, {
      zoomControl: false,
      zoomSnap: 0.25,
      zoomDelta: 1,
      wheelPxPerZoomLevel: 90,
      minZoom: 1,
      maxZoom: leafletMaxZoom,
      maxBounds: [[-85, -200], [85, 200]],
      maxBoundsViscosity: 1,
      worldCopyJump: false
    });
    tileGroup = window.L.layerGroup().addTo(leafletMap);
    setWorldTiles();
    bandLayer = window.L.layerGroup().addTo(leafletMap);
    countryLayer = window.L.layerGroup().addTo(leafletMap);
    markerLayer = window.L.layerGroup().addTo(leafletMap);
    leafletMap.on("zoomend", updateMapView);
    // El mapa sigue el modo día / noche de la página.
    new MutationObserver(setWorldTiles).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    if (window.matchMedia) window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", setWorldTiles);
    // El tamaño del contenedor cambia con el diseño adaptable; Leaflet tiene que saberlo.
    if (window.ResizeObserver) new ResizeObserver(() => leafletMap.invalidateSize()).observe(container);
    return leafletMap;
  }

  // Leaflet no hace enfocables sus polígonos: se añade el acceso por teclado a mano.
  function makeAccessible(element, label, action) {
    if (!element || element.dataset.keyboard) return;
    element.dataset.keyboard = "1";
    element.setAttribute("role", "button");
    element.setAttribute("tabindex", "0");
    element.setAttribute("aria-label", label);
    element.setAttribute("aria-pressed", "false");
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        action();
      }
    });
  }

  function renderLeafletMap(container) {
    const map = ensureLeafletMap(container);
    countryLayer.clearLayers();
    bandLayer.clearLayers();
    const band = eventBand();
    if (band) {
      band.polygons.forEach((ring) => {
        window.L.polygon(ring.map(([lon, lat]) => [lat, lon]), { className: "eclipse-band-path", interactive: false }).addTo(bandLayer);
      });
      band.center.forEach((segment) => {
        window.L.polyline(segment.map(([lon, lat]) => [lat, lon]), { className: "eclipse-centerline-path", interactive: false }).addTo(bandLayer);
      });
    }
    markerLayer.clearLayers();
    mapMarkers.clear();
    world.features.forEach((feature) => {
      if (!feature || !feature.geometry) return;
      const properties = feature.properties || {};
      const code = countryCode(properties.country_code);
      const country = countries.find((item) => item.country_code === code);
      const title = country ? `${country.country_name}${selectedEvent.event_family === "solar" ? `: hasta ${formatted(country.max_obscuration_pct, " %")} de disco solar oculto en las zonas analizadas` : ": zonas visibles en el máximo global lunar"}` : properties.country_name || "Territorio";
      const layer = window.L.geoJSON({ ...feature, properties: { ...properties, _code: code } }, {
        className: `map-country${country ? " available" : ""}`,
        interactive: Boolean(country),
        // Los colores los pone la hoja de estilos según el tema y el zoom.
        style: { weight: 1, fillOpacity: 1 }
      });
      layer.eachLayer((path) => {
        if (!country) return;
        path.bindTooltip(title, { sticky: true, className: "map-tooltip", direction: "top", offset: [0, -6] });
        path.on("click", () => chooseCountry(code));
        path.on("add", () => makeAccessible(path.getElement(), `Seleccionar ${title}`, () => chooseCountry(code)));
        countryLayer.addLayer(path);
      });
      if (!country) layer.eachLayer((path) => countryLayer.addLayer(path));
    });
    locations.forEach((location) => {
      if (!finite(location.latitude) || !finite(location.longitude)) return;
      const label = markerLabel(location);
      const icon = window.L.divIcon({ className: markerClass("map-pin", location), html: "<span></span>", iconSize: [16, 16], iconAnchor: [8, 8] });
      // keyboard: true hace el punto enfocable y Enter equivale a pulsarlo.
      const marker = window.L.marker([location.latitude, location.longitude], { icon, keyboard: true, title: label, riseOnHover: true });
      marker.bindTooltip(location.name || "", { permanent: true, direction: "right", offset: [8, 0], className: "map-pin-label", interactive: false });
      marker.on("click", () => pickFromMap(location));
      marker.on("add", () => {
        const element = marker.getElement();
        if (!element) return;
        element.setAttribute("role", "button");
        element.setAttribute("aria-label", `Ver ${label}`);
      });
      mapMarkers.set(location._key, { marker });
      markerLayer.addLayer(marker);
    });
    ["map-zoom-in", "map-zoom-out", "map-reset"].forEach((id) => { byId(id).disabled = false; });
    resetLeafletView();
    // El contenedor puede haber estado oculto hasta ahora: Leaflet recalcula su tamaño.
    setTimeout(() => { map.invalidateSize(); resetLeafletView(); }, 0);
    updateMapSelection();
    showMapHint();
  }

  function renderMap() {
    const container = byId("map-container");
    const mapAvailableWithTiles = window.L && world && world.type === "FeatureCollection" && Array.isArray(world.features) && world.features.length;
    if (mapAvailableWithTiles) {
      renderLeafletMap(container);
      return;
    }
    container.replaceChildren();
    mapMarkers.clear();
    mapSvg = null;
    mapZoom = 1;
    mapCenter = [mapWidth / 2, mapHeight / 2];
    const mapAvailable = world && world.type === "FeatureCollection" && Array.isArray(world.features) && world.features.length;
    ["map-zoom-in", "map-zoom-out", "map-reset"].forEach((id) => { byId(id).disabled = !mapAvailable; });
    if (!mapAvailable) {
      const fallback = node("div", "map-unavailable");
      fallback.append(node("strong", "", "Mapa local no disponible"), node("p", "", "Puedes explorar los países y las zonas desde el selector y las tarjetas."));
      container.append(fallback);
      updateMapSelection();
      return;
    }
    mapSvg = svgNode("svg", { viewBox: `0 0 ${mapWidth} ${mapHeight}`, class: "world-map", role: "group", "aria-label": "Mapa de países y zonas analizadas para el eclipse seleccionado" });
    const graticule = svgNode("g", { class: "map-graticule", "aria-hidden": "true" });
    for (let longitude = -120; longitude <= 120; longitude += 60) {
      const [x] = project(longitude, 0);
      graticule.append(svgNode("path", { d: `M${x},0 L${x},${mapHeight}` }));
    }
    [-60, -30, 0, 30, 60].forEach((latitude) => {
      const [, y] = project(0, latitude);
      graticule.append(svgNode("path", { d: `M0,${y} L${mapWidth},${y}` }));
    });
    mapSvg.append(graticule);
    const outlines = svgNode("g");
    world.features.forEach((feature) => {
      if (!feature || !feature.geometry) return;
      const properties = feature.properties || {};
      const code = countryCode(properties.country_code);
      const country = countries.find((item) => item.country_code === code);
      const path = svgNode("path", { d: geometryPath(feature.geometry), class: `map-country${country ? " available" : ""}`, "fill-rule": "evenodd" });
      path.dataset.country = code;
      const title = svgNode("title");
      title.textContent = country ? `${country.country_name}${selectedEvent.event_family === "solar" ? `: hasta ${formatted(country.max_obscuration_pct, " %")} de disco solar oculto en las zonas analizadas` : ": zonas visibles en el máximo global lunar"}` : properties.country_name || "Territorio";
      path.append(title);
      if (country) {
        path.setAttribute("role", "button");
        path.setAttribute("tabindex", "0");
        path.setAttribute("aria-label", `Seleccionar ${title.textContent}`);
        path.setAttribute("aria-pressed", "false");
        activateOnKeyboard(path, () => chooseCountry(code));
      }
      outlines.append(path);
    });
    mapSvg.append(outlines);
    const band = eventBand();
    if (band) {
      const bandGroup = svgNode("g", { class: "eclipse-band-group", "aria-hidden": "true" });
      band.polygons.forEach((ring) => {
        bandGroup.append(svgNode("path", { d: geometryPath({ type: "Polygon", coordinates: [ring] }), class: "eclipse-band" }));
      });
      band.center.forEach((segment) => {
        const d = segment.map((point, index) => {
          const [x, y] = project(point[0], point[1]);
          return `${index ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`;
        }).join(" ");
        bandGroup.append(svgNode("path", { d, class: "eclipse-centerline" }));
      });
      mapSvg.append(bandGroup);
    }
    const markers = svgNode("g");
    locations.forEach((location) => {
      if (!finite(location.latitude) || !finite(location.longitude)) return;
      const [x, y] = project(location.longitude, location.latitude);
      const label = markerLabel(location);
      const group = svgNode("g", { class: markerClass("map-marker", location), transform: `translate(${x},${y})`, role: "button", tabindex: "0", "aria-label": `Ver ${label}`, "aria-pressed": "false" });
      group.dataset.locationKey = location._key;
      const title = svgNode("title");
      title.textContent = label;
      const hit = svgNode("circle", { class: "marker-hit", r: 13 });
      const focus = svgNode("circle", { class: "marker-focus", r: 7.5 });
      const dot = svgNode("circle", { class: "marker-dot", r: 4.4 });
      const name = svgNode("text", { class: "marker-label", "aria-hidden": "true" });
      name.textContent = location.name || "";
      group.append(title, hit, focus, dot, name);
      activateOnKeyboard(group, () => pickFromMap(location));
      mapMarkers.set(location._key, { group, hit, focus, dot, label: name });
      markers.append(group);
    });
    mapSvg.append(markers);
    container.append(mapSvg);
    updateMapSelection();
    updateMapView();
    showMapHint();
  }

  // La dirección de la página refleja el plan completo: eclipse (?e=), país (?c=),
  // destino abierto (?z=), orden de las tarjetas (?s=) y fechas de la estancia del
  // destino abierto (?ci= y ?co=, las del panel de alojamientos). El botón de copiar
  // enlace y cualquier enlace pegado abren directamente ese plan; los enlaces
  // antiguos con solo ?e= siguen funcionando igual.
  function syncUrl() {
    try {
      const url = new URL(window.location.href);
      const params = url.searchParams;
      if (selectedEvent) params.set("e", selectedEvent.event_id); else params.delete("e");
      if (selectedEvent && countrySelect.value && countrySelect.value !== "all") params.set("c", countrySelect.value);
      else params.delete("c");
      if (selectedEvent && destinationKey) params.set("z", destinationKey); else params.delete("z");
      if (selectedEvent && sortMode() !== "recommended") params.set("s", sortMode()); else params.delete("s");
      const stay = selectedEvent && destinationKey && window.EclipseLive && window.EclipseLive.getStay ? window.EclipseLive.getStay() : null;
      if (stay && stay.checkin && stay.checkout) { params.set("ci", stay.checkin); params.set("co", stay.checkout); }
      else { params.delete("ci"); params.delete("co"); }
      window.history.replaceState(null, "", url);
    } catch (error) { /* En contextos sin historial editable (p. ej. file://) se sigue sin enlace. */ }
  }

  // Último eclipse consultado en esta sesión, para volver a él al regresar de la guía.
  function sessionEventId() {
    try { return window.sessionStorage.getItem("eclipse-planner-event"); } catch (error) { return null; }
  }

  function renderEvent() {
    selectedEvent = events.find((event) => event.event_id === eventSelect.value);
    byId("event-content").hidden = !selectedEvent;
    if (!selectedEvent) {
      document.title = defaultTitle;
      countrySelect.replaceChildren(node("option", "", "Selecciona un eclipse"));
      countrySelect.disabled = true;
      syncUrl();
      return;
    }
    try { window.sessionStorage.setItem("eclipse-planner-event", selectedEvent.event_id); } catch (error) { /* Sin almacenamiento de sesión se sigue igual. */ }
    locationsPage = 0;
    locationQuery = "";
    if (searchInput) searchInput.value = "";
    if (searchClear) searchClear.hidden = true;
    if (durationSelect) durationSelect.value = "0";
    if (climateOnly) climateOnly.checked = false;
    selectedLocation = null;
    destinationKey = null;
    compareKeys = [];
    if (window.EclipseLive) window.EclipseLive.hide();
    byId("event-date").textContent = readableDate(selectedEvent.event_date);
    byId("event-title").textContent = eventTitle(selectedEvent);
    document.title = `${eventLabel(selectedEvent)} · Planificador de eclipses`;
    byId("event-countdown").textContent = countdownText(selectedEvent);
    updateGuideLink(selectedEvent);
    const status = ["ready", "partial", "pending"].includes(selectedEvent.status) ? selectedEvent.status : "pending";
    const badge = byId("event-status");
    badge.className = `status-badge ${status}`;
    badge.textContent = { ready: "Datos preparados", partial: "Datos parciales", pending: "Pendiente" }[status];
    const notes = [];
    if (selectedEvent.event_family === "lunar") notes.push("La altura de la Luna se calcula en el máximo global. La duración publicada corresponde a la fase lunar global.");
    else notes.push("La ocultación y la duración corresponden a cada ubicación; la fase visible puede variar entre destinos.");
    if (status === "partial") notes.push("Parte de la climatología está pendiente de preparar.");
    if (status === "pending" && !outsideExport(selectedEvent)) notes.push("El evento está incluido en el catálogo, con su preparación pendiente.");
    if (typeof selectedEvent.ranking_basis_warning === "string") notes.push(selectedEvent.ranking_basis_warning);
    byId("event-note").textContent = notes.join(" ");
    const rawForecast = selectedEvent.forecast_status;
    const forecast = typeof rawForecast === "string" ? rawForecast : rawForecast && typeof rawForecast.status === "string" ? rawForecast.status : "unavailable";
    const forecastNote = byId("forecast-note");
    if (["available", "partially_available"].includes(forecast)) forecastNote.textContent = "Hay un pronóstico guardado para parte o toda la ventana de este evento. Los porcentajes mostrados en estas tarjetas son históricos; revisa la fecha de preparación antes de planificar.";
    else if (forecast === "stale") forecastNote.textContent = "El pronóstico guardado ha quedado desactualizado. Las tarjetas muestran la climatología histórica.";
    else forecastNote.textContent = "Para estas fechas las tarjetas usan la climatología histórica. Al elegir un destino, el pronóstico real se consulta en directo cuando falten 16 días o menos para el eclipse.";
    prepareCountries();
    buildPhaseOptions();
    renderLocations();
    renderMap();
    const hasBand = Boolean(eventBand());
    byId("legend-band").hidden = !hasBand;
    byId("band-note").hidden = !hasBand;
    syncUrl();
  }

  function fillEventOptions() {
    const previous = eventSelect.value;
    const filtered = events.filter((event) => familySelect.value === "all" || event.event_family === familySelect.value);
    eventSelect.replaceChildren();
    filtered.forEach((event) => {
      // Se avisa en el propio desplegable de los eclipses que no ofrecerán destinos buenos.
      let suffix = "";
      if (outsideExport(event)) suffix = " · aún sin datos";
      else if (event.event_family === "solar" && Array.isArray(event.locations) && event.locations.length) {
        const best = bestObscuration(event);
        if (!best) suffix = " · no visible en zonas analizadas";
        else if (best.pct < minSolarObscuration) suffix = ` · máx. ${formatted(best.pct, " %")} oculto`;
      }
      const option = node("option", "", `${eventLabel(event)}${suffix}`);
      option.value = event.event_id;
      eventSelect.append(option);
    });
    eventSelect.disabled = filtered.length === 0;
    if (filtered.some((event) => event.event_id === previous)) eventSelect.value = previous;
    if (!filtered.length) eventSelect.append(node("option", "", "No hay eclipses de este tipo en el catálogo"));
    renderEvent();
  }

  // Restaura el resto del plan que trae el enlace (orden, país, destino abierto y
  // fechas de estancia) sobre el eclipse ya renderizado. Lo que no exista o no sea
  // válido se ignora. El panel abierto desde un enlace no consulta los precios solo:
  // restaurar el plan no debe gastar cuota de la API de precios.
  function restorePlan(params) {
    const sort = params.get("s");
    if (sort && sorters[sort] && sort !== sortMode()) {
      sortSelect.value = sort;
      sortLocations();
      locationsPage = 0;
      renderLocations();
    }
    const country = params.get("c");
    if (country && country !== "all") chooseCountry(country, false);
    const key = params.get("z");
    const target = key && locations.find((location) => location._key === key);
    if (target) {
      const ci = params.get("ci");
      const co = params.get("co");
      chooseLocation(target, true, { restored: true, stayDates: ci && co ? { checkin: ci, checkout: co } : null });
    }
    syncUrl();
  }

  // Búsqueda inversa: «¿qué se ve desde tu ciudad?». Las localidades son la unión
  // de las zonas del catálogo y su visibilidad por evento viene calculada con la
  // misma matemática del pipeline (places_data.js); sin ese fichero el panel no sale.
  let reverseMatches = [];
  let reverseActive = -1;

  function reverseCatalogSize() {
    const ids = new Set();
    placesData.places.forEach((place) => Object.keys(place.events || {}).forEach((id) => ids.add(id)));
    return ids.size;
  }

  function findReverseMatches(query) {
    const needle = normalizeText(query).trim();
    if (needle.length < 2) return [];
    const scored = [];
    placesData.places.forEach((place) => {
      const name = normalizeText(place.name);
      const country = normalizeText(place.country_name);
      let score = null;
      if (name.startsWith(needle)) score = 0;
      else if (name.includes(needle)) score = 1;
      else if (country.includes(needle)) score = 2;
      if (score !== null) scored.push({ place, score });
    });
    scored.sort((a, b) => a.score - b.score || collator.compare(a.place.name, b.place.name));
    return scored.slice(0, 8).map((item) => item.place);
  }

  function closeReverseSuggestions() {
    const list = byId("reverse-suggestions");
    list.hidden = true;
    list.replaceChildren();
    reverseMatches = [];
    reverseActive = -1;
    byId("reverse-input").setAttribute("aria-expanded", "false");
    byId("reverse-input").removeAttribute("aria-activedescendant");
  }

  function renderReverseSuggestions() {
    const list = byId("reverse-suggestions");
    list.replaceChildren();
    reverseMatches.forEach((place, index) => {
      const item = node("li", `reverse-suggestion${index === reverseActive ? " active" : ""}`);
      item.id = `reverse-suggestion-${index}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(index === reverseActive));
      item.append(node("span", "reverse-suggestion-name", place.name || ""),
        node("span", "reverse-suggestion-country", place.country_name || ""));
      item.addEventListener("click", () => selectReversePlace(place));
      list.append(item);
    });
    list.hidden = reverseMatches.length === 0;
    const input = byId("reverse-input");
    input.setAttribute("aria-expanded", String(reverseMatches.length > 0));
    if (reverseActive >= 0) input.setAttribute("aria-activedescendant", `reverse-suggestion-${reverseActive}`);
    else input.removeAttribute("aria-activedescendant");
  }

  function reverseEventRow(place, event, entry) {
    const button = node("button", "reverse-event");
    button.type = "button";
    const title = node("span", "reverse-event-title", `${readableDate(event.event_date)} · ${eventTitle(event)}`);
    const phase = phaseNames[entry.phase] || entry.phase;
    const parts = [phase];
    const date = dateValue(entry.peak_utc);
    const formatter = date && place.timezone ? localFormatter(place.timezone) : null;
    if (event.event_family === "solar") {
      if (finite(entry.obscuration_pct)) parts.push(`Disco oculto ${formatted(entry.obscuration_pct, " %")}`);
      if (date) parts.push(formatter ? `Máximo ${formatter.time.format(date)} hora local` : `Máximo ${peakTime(entry.peak_utc)}`);
      if (finite(entry.duration_s)) {
        parts.push(entry.phase === "total" || entry.phase === "annular"
          ? `Fase central de ${duration(entry.duration_s)}`
          : `Visible durante ${duration(entry.duration_s)}`);
      }
    } else {
      if (finite(entry.altitude_deg)) parts.push(`Luna a ${formatted(entry.altitude_deg, "°")} en el máximo global`);
      if (date) parts.push(`${utcTimeFormatter.format(date)} UTC${formatter ? ` · ${formatter.time.format(date)} hora local` : ""}`);
      if (finite(entry.duration_s)) parts.push(`Fase global de ${duration(entry.duration_s)}`);
    }
    button.append(title, node("span", "reverse-event-detail", parts.join(" · ")));
    button.addEventListener("click", () => openReverseEvent(place, event.event_id));
    return button;
  }

  function selectReversePlace(place) {
    const input = byId("reverse-input");
    input.value = place.name || "";
    byId("reverse-clear").hidden = false;
    closeReverseSuggestions();
    const box = byId("reverse-results");
    box.replaceChildren();
    box.append(node("h3", "reverse-place", `${place.name || "Localidad"} · ${place.country_name || ""}`));
    const visible = Object.entries(place.events || {})
      .map(([id, entry]) => ({ entry, event: events.find((item) => item.event_id === id) }))
      .filter((item) => item.event)
      .sort((a, b) => a.event.event_date.localeCompare(b.event.event_date));
    box.append(node("p", "reverse-summary",
      `Desde aquí se ven ${visible.length} de los ${reverseCatalogSize()} eclipses con datos del catálogo. Pulsa uno para abrirlo en el planificador.`));
    const list = node("div", "reverse-events");
    visible.forEach(({ event, entry }) => list.append(reverseEventRow(place, event, entry)));
    if (!visible.length) list.append(node("p", "", "Ningún eclipse del catálogo es visible desde aquí en esta ventana de años."));
    box.append(list);
  }

  // Abre el eclipse elegido en el planificador y, si la localidad es una de sus
  // zonas analizadas, la selecciona y lleva hasta su tarjeta.
  function openReverseEvent(place, eventId) {
    familySelect.value = "all";
    fillEventOptions();
    if (![...eventSelect.options].some((option) => option.value === eventId)) return;
    eventSelect.value = eventId;
    renderEvent();
    const zone = locations.find((item) => item.name === place.name
      && Math.abs(item.latitude - place.latitude) < 0.011
      && Math.abs(item.longitude - place.longitude) < 0.011);
    if (zone) {
      chooseLocation(zone, false);
      scrollToCard(zone);
    } else {
      byId("event-content").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function initReverseSearch() {
    if (!placesData || !Array.isArray(placesData.places) || !placesData.places.length) return;
    byId("reverse-panel").hidden = false;
    const input = byId("reverse-input");
    const clear = byId("reverse-clear");
    input.addEventListener("input", () => {
      clear.hidden = !input.value;
      reverseMatches = findReverseMatches(input.value);
      reverseActive = reverseMatches.length ? 0 : -1;
      renderReverseSuggestions();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!reverseMatches.length) return;
        event.preventDefault();
        reverseActive = (reverseActive + (event.key === "ArrowDown" ? 1 : -1) + reverseMatches.length) % reverseMatches.length;
        renderReverseSuggestions();
      } else if (event.key === "Enter") {
        if (reverseActive >= 0 && reverseMatches[reverseActive]) {
          event.preventDefault();
          selectReversePlace(reverseMatches[reverseActive]);
        }
      } else if (event.key === "Escape") {
        closeReverseSuggestions();
      }
    });
    input.addEventListener("blur", () => setTimeout(closeReverseSuggestions, 150));
    clear.addEventListener("click", () => {
      input.value = "";
      clear.hidden = true;
      closeReverseSuggestions();
      byId("reverse-results").replaceChildren();
      input.focus();
    });
  }

  // Plan B por nubes: alternativas al destino elegido con mejor probabilidad
  // de cielo despejado, solo con la climatología ya cargada en el catálogo.
  function haversineKm(a, b) {
    const toRad = Math.PI / 180;
    const dLat = (b.latitude - a.latitude) * toRad;
    const dLon = (b.longitude - a.longitude) * toRad;
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(a.latitude * toRad) * Math.cos(b.latitude * toRad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  }

  function planBAlternatives(location) {
    const mine = finite(location.clear_probability_pct) ? location.clear_probability_pct : null;
    const scored = locations
      .filter((item) => item._key !== location._key && finite(item.clear_probability_pct)
        && (mine === null || item.clear_probability_pct > mine + 0.5))
      .map((item) => ({ item, distance: haversineKm(location, item) }));
    for (const radius of [1000, 2500]) {
      const within = scored.filter((entry) => entry.distance <= radius)
        .sort((a, b) => b.item.clear_probability_pct - a.item.clear_probability_pct || a.distance - b.distance);
      if (within.length) return { list: within.slice(0, 3), radius, mine };
    }
    return { list: [], radius: 2500, mine };
  }

  function renderPlanB(location) {
    const box = byId("plan-b");
    if (!box) return;
    box.replaceChildren();
    const { list, radius, mine } = planBAlternatives(location);
    if (!list.length) {
      box.append(node("p", "planb-empty", mine === null
        ? "Ninguna zona con dato de climatología ofrece alternativa a menos de 2.500 km."
        : `Ninguna otra zona del catálogo supera su probabilidad de cielo despejado (${formatted(mine, " %")}) a menos de 2.500 km.`));
      return;
    }
    box.append(node("p", "planb-intro", mine === null
      ? `Este destino no tiene dato de climatología; alternativas a menos de ${radius.toLocaleString("es-ES")} km con probabilidad de cielo despejado:`
      : `Alternativas a menos de ${radius.toLocaleString("es-ES")} km con más probabilidad de cielo despejado que este destino (${formatted(mine, " %")}):`));
    const listNode = node("div", "planb-list");
    list.forEach(({ item, distance }) => {
      const button = node("button", "planb-item");
      button.type = "button";
      const parts = [`a ${Math.round(distance).toLocaleString("es-ES")} km`, `cielo despejado ${formatted(item.clear_probability_pct, " %")}`];
      if (selectedEvent.event_family === "solar" && finite(item.phase_duration_s)
        && (item.local_phase === "total" || item.local_phase === "annular")) {
        parts.push(`${item.local_phase === "total" ? "Totalidad" : "Anularidad"} de ${duration(item.phase_duration_s)}`);
      } else if (finite(item.obscuration_pct)) {
        parts.push(`disco oculto ${formatted(item.obscuration_pct, " %")}`);
      }
      button.append(node("span", "planb-name", `${item.name} · ${item.country_name || ""}`),
        node("span", "planb-detail", parts.join(" · ")));
      button.addEventListener("click", () => {
        chooseLocation(item, true);
        const panel = byId("destination-panel");
        if (panel) panel.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      listNode.append(button);
    });
    box.append(listNode);
    box.append(node("p", "planb-note", "Probabilidades de la climatología de 30 años ya cargada en el catálogo; no es la previsión para ese día."));
  }

  // Vista «Día del eclipse» para el destino elegido: cuenta atrás, línea de
  // tiempo con contactos y salida/puesta de Sol, y modo campo de luz roja.
  let dayTimer = null;
  let dayWakeLock = null;
  let dayItems = [];
  let dayLocation = null;
  let dayNextIso = null;

  function zoneSun(location) {
    if (!derived || !derived.sun || !selectedEvent) return null;
    const index = String(location._key).split("-").pop();
    const entry = derived.sun[selectedEvent.event_id] && derived.sun[selectedEvent.event_id][index];
    return Array.isArray(entry) ? entry : null;
  }

  function dayMilestones(location) {
    const items = [];
    const sun = zoneSun(location);
    if (sun && sun[0]) items.push({ iso: sun[0], label: "Salida del Sol", kind: "sun" });
    if (selectedEvent.event_family === "solar") {
      const contacts = zoneContacts(location);
      if (contacts) {
        const central = location.local_phase === "total" ? "la totalidad"
          : location.local_phase === "annular" ? "la anularidad" : null;
        if (contacts.c1) items.push({ iso: contacts.c1[0], label: "Empieza el eclipse parcial", kind: "eclipse", contact: contacts.c1, countLabel: "el comienzo del eclipse" });
        if (contacts.c2 && central) items.push({ iso: contacts.c2[0], label: `Empieza ${central}`, kind: "eclipse", contact: contacts.c2, countLabel: "el comienzo de la fase central" });
        if (contacts.maximum) items.push({ iso: contacts.maximum[0], label: "Máximo del eclipse", kind: "eclipse", contact: contacts.maximum, countLabel: "el máximo" });
        if (contacts.c3 && central) items.push({ iso: contacts.c3[0], label: `Termina ${central}`, kind: "eclipse", contact: contacts.c3, countLabel: "el fin de la fase central" });
        if (contacts.c4) items.push({ iso: contacts.c4[0], label: "Termina el eclipse parcial", kind: "eclipse", contact: contacts.c4, countLabel: "el fin del eclipse" });
      }
    } else if (location.peak_time_utc) {
      items.push({ iso: location.peak_time_utc, label: "Máximo global del eclipse", kind: "eclipse", countLabel: "el máximo global",
        meta: finite(location.body_altitude_deg) ? `Luna a ${formatted(location.body_altitude_deg, "°")} sobre el horizonte` : "" });
    }
    if (sun && sun[1]) items.push({ iso: sun[1], label: "Puesta del Sol", kind: "sun" });
    return items.filter((item) => dateValue(item.iso)).sort((a, b) => a.iso.localeCompare(b.iso));
  }

  function renderDayTimeline() {
    const list = byId("day-timeline");
    list.replaceChildren();
    const now = Date.now();
    let nextMarked = false;
    dayNextIso = null;
    dayItems.forEach((item) => {
      const date = dateValue(item.iso);
      const li = node("li", "day-item");
      if (date.getTime() <= now) li.classList.add("past");
      else if (!nextMarked && item.kind === "eclipse") { li.classList.add("next"); nextMarked = true; dayNextIso = item.iso; }
      const time = node("span", "day-time", dayLocation.timezone ? timeWithSeconds(date, dayLocation.timezone) : `${peakTime(item.iso)} UTC`);
      const body = node("div", "day-body");
      body.append(node("span", "day-label", item.label));
      const meta = [];
      if (item.contact) {
        if (finite(item.contact[1])) meta.push(`Sol a ${formatted(item.contact[1], "°")}`);
        if (finite(item.contact[2])) meta.push(`acimut ${formatted(item.contact[2], "°")}`);
        if (item.contact[3]) meta.push("bajo el horizonte: se ve desde la salida del Sol");
      }
      if (item.meta) meta.push(item.meta);
      meta.push(`${utcTimeFormatter.format(date)} UTC`);
      body.append(node("span", "day-meta", meta.join(" · ")));
      li.append(time, body);
      list.append(li);
    });
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(total / 86400);
    const rest = total % 86400;
    const hh = String(Math.floor(rest / 3600)).padStart(2, "0");
    const mm = String(Math.floor((rest % 3600) / 60)).padStart(2, "0");
    const ss = String(rest % 60).padStart(2, "0");
    return days > 0 ? `${days} días ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
  }

  function updateDayCountdown() {
    const box = byId("day-countdown");
    const now = Date.now();
    const eclipseItems = dayItems.filter((item) => item.kind === "eclipse");
    const upcoming = eclipseItems.find((item) => dateValue(item.iso).getTime() > now);
    if (!upcoming) {
      box.textContent = eclipseItems.length ? "Este eclipse ya se ha visto desde aquí." : "";
      if (dayTimer) { clearInterval(dayTimer); dayTimer = null; }
      renderDayTimeline();
      return;
    }
    const started = eclipseItems.some((item) => dateValue(item.iso).getTime() <= now);
    const prefix = started ? "Eclipse en curso · faltan " : "Faltan ";
    box.textContent = `${prefix}${formatRemaining(dateValue(upcoming.iso).getTime() - now)} para ${upcoming.countLabel || "el máximo"}`;
    if (upcoming.iso !== dayNextIso) renderDayTimeline();
  }

  function dayNote(location) {
    const parts = [];
    if (selectedEvent.event_family === "solar") {
      parts.push("Contactos C1–C4 calculados con los elementos de Bessel del catálogo NASA del proyecto.");
    } else {
      parts.push("En un eclipse lunar la fase es la misma desde todo el hemisferio nocturno: las horas son las del máximo global.");
    }
    parts.push("Salida y puesta del Sol con el algoritmo solar de la NOAA (precisión de unos minutos), sin corrección por relieve ni refracción.");
    const sun = zoneSun(location);
    if (sun && (!sun[0] || !sun[1])) {
      const above = selectedEvent.event_family === "solar" ? finite(location.body_altitude_deg) && location.body_altitude_deg > 0 : false;
      parts.push(above
        ? "En torno a esta fecha el Sol no llega a ponerse en este lugar (día polar): no hay puesta que mostrar."
        : "En torno a esta fecha el Sol no llega a salir en este lugar (noche polar): no hay salida que mostrar.");
    }
    return parts.join(" ");
  }

  async function setFieldMode(on) {
    const view = byId("day-view");
    view.classList.toggle("field", on);
    byId("day-field").setAttribute("aria-pressed", String(on));
    if (on && navigator.wakeLock) {
      try { dayWakeLock = await navigator.wakeLock.request("screen"); } catch (error) { dayWakeLock = null; }
    }
    if (!on && dayWakeLock) { dayWakeLock.release(); dayWakeLock = null; }
  }

  function openDayView(location) {
    if (!location || !selectedEvent) return;
    dayLocation = location;
    byId("day-title").textContent = `${location.name} · ${eventTitle(selectedEvent)}`;
    byId("day-subtitle").textContent = `${readableDate(selectedEvent.event_date)} · ${location.country_name || ""} · horas locales del destino`;
    dayItems = dayMilestones(location);
    byId("day-note").textContent = dayNote(location);
    renderDayTimeline();
    const view = byId("day-view");
    view.hidden = false;
    document.body.style.overflow = "hidden";
    updateDayCountdown();
    if (dayTimer) clearInterval(dayTimer);
    dayTimer = setInterval(updateDayCountdown, 1000);
    view.scrollTop = 0;
    byId("day-title").focus({ preventScroll: true });
  }

  function closeDayView() {
    byId("day-view").hidden = true;
    document.body.style.overflow = "";
    if (dayTimer) { clearInterval(dayTimer); dayTimer = null; }
    setFieldMode(false);
    byId("day-open").focus({ preventScroll: true });
  }

  // Portada: banda compacta con el próximo eclipse del catálogo, su cuenta
  // atrás (al máximo de la mejor zona española, o de la mejor zona si desde
  // España no se ve) y qué se aprecia desde España.
  let nextEventRef = null;
  let nextTarget = null;

  function bestZone(zones, phases) {
    const rank = (zone) => { const index = phases.indexOf(zone.local_phase); return index === -1 ? 9 : index; };
    return [...zones].sort((a, b) => rank(a) - rank(b)
      || (b.obscuration_pct || 0) - (a.obscuration_pct || 0)
      || (b.phase_duration_s || 0) - (a.phase_duration_s || 0))[0] || null;
  }

  function shortZoneName(zone) {
    return (zone.name || "").split(",")[0];
  }

  function initNextPanel() {
    const panel = byId("next-panel");
    if (!panel) return;
    const now = Date.now();
    for (const event of events) {
      if (!Array.isArray(event.locations) || !event.locations.length) continue;
      const lastPeak = Math.max(...event.locations.map((zone) => dateValue(zone.peak_time_utc)?.getTime() || 0));
      if (lastPeak <= now) continue;
      const spanish = event.locations.filter((zone) => zone.country_code === "ES");
      const hero = bestZone(spanish.length ? spanish : event.locations,
        ["total", "annular", "partial", "penumbral"]);
      if (!hero) continue;
      nextEventRef = event;
      nextTarget = dateValue(hero.peak_time_utc);
      byId("next-title").textContent = `${readableDate(event.event_date)} · ${eventTitle(event)}`;
      const parts = [];
      if (spanish.length) {
        const phase = phaseNames[hero.local_phase] || hero.local_phase;
        let text = `Desde España se ve ${event.event_family === "solar" ? "un eclipse " : "un eclipse lunar "}${phase.toLowerCase()}: en ${shortZoneName(hero)}`;
        if (event.event_family === "solar" && finite(hero.obscuration_pct)) text += ` el disco se oculta un ${formatted(hero.obscuration_pct, " %")}`;
        if ((hero.local_phase === "total" || hero.local_phase === "annular") && finite(hero.phase_duration_s)) {
          text += ` y la fase central dura ${duration(hero.phase_duration_s)}`;
        }
        parts.push(`${text}.`);
        const ceuta = spanish.find((zone) => zone.name === "Ceuta");
        if (ceuta && ceuta !== hero) {
          let extra = `En Ceuta: ${phaseNames[ceuta.local_phase] || ceuta.local_phase}`;
          if (finite(ceuta.phase_duration_s) && (ceuta.local_phase === "total" || ceuta.local_phase === "annular")) extra += ` de ${duration(ceuta.phase_duration_s)}`;
          if (ceuta.timezone && dateValue(ceuta.peak_time_utc)) extra += `, máximo a las ${localFormatter(ceuta.timezone).time.format(dateValue(ceuta.peak_time_utc))}`;
          parts.push(`${extra}.`);
        }
      } else {
        const centralCountries = [...new Set(event.locations
          .filter((zone) => zone.local_phase === "total" || zone.local_phase === "annular")
          .map((zone) => zone.country_name).filter(Boolean))].slice(0, 3);
        parts.push(centralCountries.length
          ? `Desde España no se aprecia; la franja central pasa por ${centralCountries.join(", ")}.`
          : "Desde España no se aprecia este eclipse.");
        parts.push(`El mejor punto del catálogo es ${shortZoneName(hero)} (${hero.country_name || ""}).`);
      }
      byId("next-spain").textContent = parts.join(" ");
      panel.hidden = false;
      const update = () => {
        const box = byId("next-countdown");
        if (!nextTarget) { box.textContent = ""; return; }
        const remaining = nextTarget.getTime() - Date.now();
        const heroTime = hero.timezone ? localFormatter(hero.timezone).time.format(nextTarget) : `${peakTime(hero.peak_time_utc)} UTC`;
        box.textContent = remaining > 0
          ? `Faltan ${formatRemaining(remaining)} para el máximo en ${shortZoneName(hero)} (${heroTime})`
          : `El máximo en ${shortZoneName(hero)} es hoy (${heroTime})`;
      };
      update();
      setInterval(update, 1000);
      byId("next-open").addEventListener("click", () => {
        familySelect.value = "all";
        fillEventOptions();
        eventSelect.value = event.event_id;
        renderEvent();
        document.querySelector(".hero-row").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
  }

  function initialize() {
    if (!data || data.schema_version !== 1 || !Array.isArray(data.events)) {
      familySelect.disabled = true;
      eventSelect.disabled = true;
      eventSelect.append(node("option", "", "Catálogo no disponible"));
      const error = byId("load-error");
      error.hidden = false;
      error.append(node("strong", "", "Falta el catálogo local"), node("p", "", "Prepara los datos con el pipeline y vuelve a abrir esta página. La aplicación necesita el archivo data/gold/planner_data.js junto al proyecto."));
      return;
    }
    // La ventana se calcula con la fecha actual: los eclipses pasados desaparecen y los del
    // margen exportado entran como pendientes sin volver a ejecutar el pipeline.
    const years = data.planning_start && data.planning_end_exclusive
      ? Number(data.planning_end_exclusive.slice(0, 4)) - Number(data.planning_start.slice(0, 4)) : 3;
    const [windowStart, windowEnd] = currentWindow(years > 0 ? years : 3);
    events = data.events
      .filter((event) => event && typeof event.event_id === "string" && typeof event.event_date === "string")
      .filter((event) => event.event_date >= windowStart && event.event_date < windowEnd)
      .sort((a, b) => a.event_date.localeCompare(b.event_date) || a.event_id.localeCompare(b.event_id));
    const summary = byId("catalog-summary");
    const total = node("span");
    total.append(node("strong", "", String(events.length)), document.createTextNode(" eclipses en el catálogo"));
    summary.append(total);
    const lastDay = dateValue(windowEnd);
    if (lastDay) lastDay.setUTCDate(lastDay.getUTCDate() - 1);
    summary.append(node("span", "", `${readableDate(windowStart)} — ${lastDay ? dateFormatter.format(lastDay) : "fin no disponible"}`));
    const catalogEnd = data.catalog_end_exclusive || data.planning_end_exclusive;
    if (typeof catalogEnd === "string" && catalogEnd < windowEnd) {
      const notice = byId("window-notice");
      notice.hidden = false;
      notice.textContent = `Los datos exportados llegan hasta el ${readableDate(catalogEnd)} (excluido). Para completar la ventana actual ejecuta python src/eclipse_pipeline.py.`;
    }
    const ready = events.filter((event) => event.status === "ready").length;
    const partial = events.filter((event) => event.status === "partial").length;
    const pending = events.length - ready - partial;
    summary.append(node("span", "", `${ready} preparados · ${partial} parciales · ${pending} pendientes`));
    const generated = dateValue(data.generated_at_utc);
    if (generated) byId("prepared-at").textContent = `Datos exportados: ${dateTimeFormatter.format(generated)} UTC`;
    familySelect.addEventListener("change", fillEventOptions);
    eventSelect.addEventListener("change", renderEvent);
    countrySelect.addEventListener("change", () => chooseCountry(countrySelect.value));
    sortSelect.addEventListener("change", () => {
      sortLocations();
      locationsPage = 0;
      renderLocations();
      syncUrl();
    });
    // Flechas del paginador: botones nativos enfocables con aria-label; si la
    // flecha pulsada queda deshabilitada en el extremo, el foco pasa a la otra
    // para no perder el hilo de teclado. Las flechas del teclado también pasan
    // de página mientras el foco está dentro del paginador.
    if (pagePrev) pagePrev.addEventListener("click", () => { goToPage(locationsPage - 1); if (pagePrev.disabled) pageNext.focus({ preventScroll: true }); });
    if (pageNext) pageNext.addEventListener("click", () => { goToPage(locationsPage + 1); if (pageNext.disabled) pagePrev.focus({ preventScroll: true }); });
    if (pager) pager.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft" && pagePrev && !pagePrev.disabled) { event.preventDefault(); goToPage(locationsPage - 1); }
      if (event.key === "ArrowRight" && pageNext && !pageNext.disabled) { event.preventDefault(); goToPage(locationsPage + 1); }
    });
    if (phaseSelect) phaseSelect.addEventListener("change", () => { locationsPage = 0; renderLocations(); });
    if (durationSelect) durationSelect.addEventListener("change", () => { locationsPage = 0; renderLocations(); });
    if (climateOnly) climateOnly.addEventListener("change", () => { locationsPage = 0; renderLocations(); });
    if (filtersClear) filtersClear.addEventListener("click", () => clearAllFilters());
    // Barra de filtros: fija junto a la rejilla en escritorio; en pantallas
    // estrechas se abre como panel deslizable (drawer) con fondo, botón de
    // cierre, Escape y devolución del foco al botón que la abrió.
    const setFiltersOpen = (open, refocus = true) => {
      if (!filtersSidebar) return;
      filtersSidebar.classList.toggle("open", open);
      if (filtersBackdrop) filtersBackdrop.hidden = !open;
      if (filtersOpen) filtersOpen.setAttribute("aria-expanded", String(open));
      document.body.classList.toggle("filters-locked", open);
      if (!refocus) return;
      if (open && filtersClose) filtersClose.focus({ preventScroll: true });
      if (!open && filtersOpen && filtersOpen.offsetParent !== null) filtersOpen.focus({ preventScroll: true });
    };
    if (filtersOpen) filtersOpen.addEventListener("click", () => setFiltersOpen(true));
    if (filtersClose) filtersClose.addEventListener("click", () => setFiltersOpen(false));
    if (filtersBackdrop) filtersBackdrop.addEventListener("click", () => setFiltersOpen(false));
    if (window.matchMedia) {
      const desktopQuery = window.matchMedia("(min-width: 1051px)");
      if (desktopQuery.addEventListener) desktopQuery.addEventListener("change", (event) => { if (event.matches) setFiltersOpen(false, false); });
    }
    if (searchInput) searchInput.addEventListener("input", () => {
      locationQuery = searchInput.value.trim();
      searchClear.hidden = !searchInput.value;
      locationsPage = 0;
      renderLocations();
    });
    if (searchClear) searchClear.addEventListener("click", () => clearLocationSearch(true));
    initReverseSearch();
    initNextPanel();
    // Salto mapa/destinos en pantallas estrechas (control segmentado fijo): lleva a la
    // sección y mueve el foco a su título, como un enlace de salto; el segmento activo
    // sigue a la sección que ocupa el centro de la pantalla.
    const jumpMap = byId("jump-map");
    const jumpList = byId("jump-list");
    if (jumpMap && jumpList) {
      const markJump = (which) => {
        jumpMap.setAttribute("aria-pressed", String(which === "map"));
        jumpList.setAttribute("aria-pressed", String(which === "list"));
      };
      const jumpTo = (target, heading, which) => {
        markJump(which);
        const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        if (heading) heading.focus({ preventScroll: true });
      };
      jumpMap.addEventListener("click", () => jumpTo(document.querySelector(".map-panel"), byId("map-title"), "map"));
      jumpList.addEventListener("click", () => jumpTo(byId("locations-title"), byId("locations-title"), "list"));
      if ("IntersectionObserver" in window) {
        const band = { rootMargin: "-40% 0px -40% 0px" };
        new IntersectionObserver((entries) => { entries.forEach((entry) => { if (entry.isIntersecting) markJump("map"); }); }, band).observe(document.querySelector(".map-panel"));
        new IntersectionObserver((entries) => { entries.forEach((entry) => { if (entry.isIntersecting) markJump("list"); }); }, band).observe(locationContainer);
      }
    }
    byId("compare-float").addEventListener("click", () => {
      const panel = byId("compare-panel");
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
      byId("compare-title").focus({ preventScroll: true });
    });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(([entry]) => {
        compareInView = entry.isIntersecting;
        updateCompareFloat();
      }).observe(byId("compare-panel"));
    }
    byId("compare-clear").addEventListener("click", () => {
      compareKeys = [];
      renderLocations();
      const location = locations.find((item) => item._key === selectedLocation);
      if (location) showMapDetail(location);
      byId("locations-title").focus({ preventScroll: true });
    });
    byId("day-open").addEventListener("click", () => {
      const location = locations.find((item) => item._key === destinationKey);
      if (location) openDayView(location);
    });
    byId("day-close").addEventListener("click", closeDayView);
    byId("day-field").addEventListener("click", () => setFieldMode(!byId("day-view").classList.contains("field")));
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (filtersSidebar && filtersSidebar.classList.contains("open")) { setFiltersOpen(false); return; }
      if (!byId("day-view").hidden) closeDayView();
    });
    byId("destination-close").addEventListener("click", () => {
      const key = destinationKey;
      destinationKey = null;
      if (window.EclipseLive) window.EclipseLive.hide();
      renderLocations();
      syncUrl();
      const card = key && byId(`location-${key}`);
      if (card) card.focus();
    });
    enableMapDrag(byId("map-container"));
    byId("map-zoom-in").addEventListener("click", () => leafletMap ? leafletMap.zoomIn() : zoomMapAt(2));
    byId("map-zoom-out").addEventListener("click", () => leafletMap ? leafletMap.zoomOut() : zoomMapAt(1 / 2));
    // Zoom cooperativo con la rueda, patrón de Google Maps: la rueda desplaza la página
    // salvo con Ctrl/Cmd o con el mapa capturado. Así el mapa no secuestra el
    // desplazamiento al pasar el cursor por encima.
    const mapContainer = byId("map-container");
    // La zona de este mapa es su panel entero (botones de zoom, leyenda y detalle de la
    // zona incluidos) más la barra lateral de filtros: cambiar la configuración del
    // mapa —un filtro, la ordenación, el botón +— es seguir usándolo y no debe soltar
    // la rueda. Solo un clic en contenido ajeno al mapa y a sus controles la libera.
    const mapZones = [mapContainer.closest(".map-panel"), byId("filters-sidebar")].filter(Boolean);
    mapZones.forEach((zone) => { if (!wheelZones.includes(zone)) wheelZones.push(zone); });
    document.addEventListener("pointerdown", (event) => {
      if (mapZones.some((zone) => zone.contains(event.target))) mapWheelArmed = true;
      else if (!wheelZones.some((zone) => zone.contains(event.target))) mapWheelArmed = false;
    }, true);
    // Leaflet captura la rueda él mismo: se intercepta en el padre, en fase de captura,
    // antes de que le llegue; sin preventDefault, la página se desplaza con normalidad.
    mapContainer.parentElement.addEventListener("wheel", (event) => {
      if (!leafletMap || !mapContainer.contains(event.target)) return;
      if (event.ctrlKey || event.metaKey || mapWheelArmed) return;
      event.stopPropagation();
    }, { capture: true, passive: true });
    // Rueda del ratón (o gesto de dos dedos en el panel táctil) sobre el mapa SVG: zoom hacia el cursor.
    mapContainer.addEventListener("wheel", (event) => {
      if (!mapSvg) return;
      if (!event.ctrlKey && !event.metaKey && !mapWheelArmed) return;
      event.preventDefault();
      const steps = Math.max(-3, Math.min(3, -event.deltaY / (event.deltaMode === 1 ? 3 : 100)));
      zoomMapAt(Math.pow(1.35, steps), svgPointFromEvent(event));
    }, { passive: false });
    byId("map-reset").addEventListener("click", () => {
      if (leafletMap) {
        resetLeafletView();
        return;
      }
      mapZoom = 1;
      mapCenter = [mapWidth / 2, mapHeight / 2];
      updateMapView();
    });
    // Cuando el panel aplica una estancia (al abrirlo o al pulsar «Consultar» en el
    // formulario), la URL se actualiza con sus fechas (?ci= y ?co=).
    window.addEventListener("eclipse-stay-change", syncUrl);
    // Prioridad al abrir: el plan del enlace (?e=&c=&z=&s=&ci=&co=), después el último
    // eclipse consultado en esta sesión (al volver de la guía) y, si no hay ninguno, el primero.
    const params = new URLSearchParams(window.location.search);
    const wantedId = params.get("e") || sessionEventId();
    const wantedEvent = wantedId && events.find((event) => event.event_id === wantedId);
    if (wantedEvent) familySelect.value = wantedEvent.event_family;
    fillEventOptions();
    if (wantedEvent && [...eventSelect.options].some((option) => option.value === wantedEvent.event_id)) {
      eventSelect.value = wantedEvent.event_id;
      renderEvent();
      restorePlan(params);
    }
    byId("share-event").addEventListener("click", async () => {
      const button = byId("share-event");
      const link = window.location.href;
      let copied = false;
      try { await navigator.clipboard.writeText(link); copied = true; }
      catch (error) {
        const area = document.createElement("textarea");
        area.value = link;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        try { copied = document.execCommand("copy"); } catch (ignored) {}
        area.remove();
      }
      button.textContent = copied ? "Enlace copiado ✓" : "Copia el enlace de la barra de direcciones";
      window.setTimeout(() => { button.textContent = "Copiar enlace a este eclipse"; }, 2600);
    });
    if (!events.length) {
      const empty = byId("load-error");
      empty.hidden = false;
      empty.append(node("strong", "", "No hay eclipses en el catálogo local"), node("p", "", "Revisa la ventana de fechas y prepara de nuevo los datos."));
    }
  }

  initialize();
})();
