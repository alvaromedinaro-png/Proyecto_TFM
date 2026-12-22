"use strict";

// Consultas en directo para el destino elegido. El catálogo, la astronomía y la climatología
// llegan preparados en planner_data.js; aquí solo se consulta lo que cambia con el tiempo:
// - el pronóstico meteorológico de Open-Meteo, cuando el eclipse entra en su horizonte de 16 días;
// - los alojamientos registrados en OpenStreetMap (API Overpass) alrededor del destino;
// - con el servidor local, precios para las fechas y personas elegidas y fotos de cada alojamiento
//   (la de TripAdvisor y las de Wikimedia Commons tomadas a su alrededor).
// Solo se envían las coordenadas del destino, nunca la ubicación del usuario.
window.EclipseLive = (() => {
  const forecastDays = 16;
  const forecastUrl = "https://api.open-meteo.com/v1/forecast";
  // Instancias públicas de Overpass: se consultan a la vez y se usa la primera que responde,
  // porque cualquiera de ellas puede estar saturada. Si fallan todas, se recurre a Photon.
  const overpassUrls = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
  ];
  const photonUrl = "https://photon.komoot.io/api/";
  // Radio de búsqueda: 8 km y, si apenas hay resultados (zonas rurales), 25 km.
  const lodgingRadiusM = 8000;
  const wideLodgingRadiusM = 25000;
  const minLodgings = 5;
  const listedLodgings = 15;
  const clearCloudCoverPct = 20; // mismo umbral que «cielo despejado» en la climatología
  const lodgingTypes = {
    hotel: "Hotel", motel: "Motel", hostel: "Albergue", guest_house: "Casa de huéspedes",
    apartment: "Apartamento", chalet: "Casa rural", camp_site: "Camping"
  };
  const number = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
  const integer = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 });
  const longDate = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const lodgingCache = new Map();
  const byId = (id) => document.getElementById(id);
  let request = 0;
  let lodgingRequest = 0; // las fechas pueden cambiar sin volver a pedir el pronóstico
  let current = null;     // destino abierto en el panel: { location, day, stay }
  let panelOpen = false;  // el panel está visible (la estancia solo viaja a la URL con el panel abierto)
  const commonsUrl = "https://commons.wikimedia.org/w/api.php";
  const commonsRadiusM = 150;
  const photoCache = new Map();
  const maxNights = 30;
  const maxAdults = 8;
  const maxRooms = 4;
  let map = null;
  let tileLayer = null;
  let markerLayer = null;
  let markersById = new Map();
  let siteMarker = null;
  let priceLayer = null;
  // «Más cercano»: alojamientos cargados, punto de referencia (el de observación o el que elige el
  // usuario en el mapa) y la tarjeta superpuesta al mapa que los muestra.
  let nearby = null;
  let nearbyCard = null;
  let nearbyCollapsed = true; // por defecto solo el más cercano, para no tapar el mapa
  let refMarker = null;
  let popupJustClosed = false;
  // Zoom cooperativo del mapa de alojamientos, como en el mapa de zonas: la rueda
  // desplaza la página salvo con Ctrl/Cmd o con el mapa capturado. La zona de captura
  // es el bloque entero de «Dónde alojarse» —el mapa y sus controles asociados: el
  // formulario de estancia, los chips de categoría, la lista— porque cambiar esos
  // ajustes es seguir usando el mapa y no debe soltar la rueda. El registro de zonas
  // es compartido con el mapa de zonas (app.js): un clic dentro de la zona del otro
  // mapa no cambia el estado de este, y solo un clic fuera de todas las zonas libera.
  const wheelZones = window.__mapWheelZones || (window.__mapWheelZones = []);
  const lodgingMapEl = byId("lodging-map");
  const lodgingZone = lodgingMapEl ? lodgingMapEl.closest("section") : null;
  if (lodgingZone && !wheelZones.includes(lodgingZone)) wheelZones.push(lodgingZone);
  let lodgingWheelArmed = false;
  document.addEventListener("pointerdown", (event) => {
    if (lodgingZone && lodgingZone.contains(event.target)) lodgingWheelArmed = true;
    else if (!wheelZones.some((zone) => zone.contains(event.target))) lodgingWheelArmed = false;
  }, true);
  let serverStatus = null;
  // Filtros del alojamiento. Se conservan al cambiar de destino, como las personas del formulario.
  const lodgingGroups = {
    hotel: "Hoteles", motel: "Hoteles", guest_house: "Pensiones y hostales", hostel: "Albergues",
    apartment: "Apartamentos y casas", chalet: "Apartamentos y casas", camp_site: "Campings"
  };
  const maxPriceOptions = [50, 80, 100, 150, 200, 300];
  const filters = { group: "", pricedOnly: false, maxPrice: 0, sort: "price" };
  let lodgingView = null; // alojamientos de OpenStreetMap del destino abierto: { items, location, stay }
  let priceView = null;   // precios ya consultados: { location, stay, id, radiusM, name, hotels, total, nextOffset, ... }
  let priceMarkers = new Map();
  const euro = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function link(text, href, className = "") {
    const anchor = node("a", className, text);
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  }

  function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  // Fecha local del máximo en la zona horaria del lugar (YYYY-MM-DD), o la fecha UTC si no la hay.
  function localDay(date, timeZone) {
    try {
      return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: timeZone || "UTC" }).format(date);
    } catch (error) {
      return date.toISOString().slice(0, 10);
    }
  }

  function shiftDay(day, offset) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  }

  function distanceKm(lat1, lon1, lat2, lon2) {
    const rad = Math.PI / 180;
    const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(a));
  }

  async function fetchJson(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (options.signal) options.signal.addEventListener("abort", () => controller.abort());
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function message(container, title, text, className = "live-message") {
    const box = node("div", className);
    box.append(node("strong", "", title));
    if (text) box.append(node("p", "", text));
    container.replaceChildren(box);
  }

  // ---------- Pronóstico ----------

  function forecastStat(label, value, note) {
    const item = node("div", "stat");
    item.append(node("dt", "", label));
    const content = node("dd", value === "—" ? "unavailable" : "", value);
    if (note) content.append(node("small", "", note));
    item.append(content);
    return item;
  }

  async function renderForecast(location, peak, id) {
    const container = byId("live-forecast");
    const now = new Date();
    const days = (peak.getTime() - now.getTime()) / 86400000;
    const climate = finite(location.clear_probability_pct) ? `${number.format(location.clear_probability_pct)} %` : null;
    if (days < -0.25) {
      message(container, "El eclipse ya ha pasado", "No hay pronóstico que consultar para esta fecha.");
      return;
    }
    if (days > forecastDays - 1) {
      const from = new Date(peak.getTime() - (forecastDays - 1) * 86400000);
      message(container, `Faltan ${Math.ceil(days)} días`,
        `El pronóstico real se consultará aquí automáticamente a partir del ${longDate.format(from)}, cuando el eclipse entre en el horizonte de ${forecastDays} días del modelo.`
        + (climate ? ` Hasta entonces, la mejor referencia es la climatología: cielo despejado en el ${climate} de los años.` : " Hasta entonces, la referencia es la climatología histórica."));
      return;
    }
    if (!finite(location.latitude) || !finite(location.longitude)) {
      message(container, "Pronóstico no disponible", "Esta zona no tiene coordenadas.");
      return;
    }
    message(container, "Consultando el pronóstico…", "", "live-message loading");
    const params = new URLSearchParams({
      latitude: location.latitude.toFixed(4), longitude: location.longitude.toFixed(4),
      hourly: "cloud_cover,cloud_cover_low,precipitation_probability,precipitation,temperature_2m",
      timezone: "UTC", forecast_days: String(forecastDays)
    });
    let body;
    try {
      body = await fetchJson(`${forecastUrl}?${params}`, {}, 20000);
    } catch (error) {
      if (id !== request) return;
      message(container, "No se pudo consultar el pronóstico", "Comprueba la conexión y vuelve a elegir el destino. La climatología de la tarjeta sigue siendo válida como referencia.", "live-message error");
      return;
    }
    if (id !== request) return;
    const hourly = body && body.hourly;
    const times = hourly && Array.isArray(hourly.time) ? hourly.time.map((value) => new Date(`${value}:00Z`).getTime()) : [];
    if (!times.length) {
      message(container, "Pronóstico no disponible", "El servicio no devolvió datos para esta zona.", "live-message error");
      return;
    }
    // Hora del pronóstico más cercana al máximo del eclipse.
    let index = 0;
    times.forEach((time, position) => { if (Math.abs(time - peak.getTime()) < Math.abs(times[index] - peak.getTime())) index = position; });
    if (Math.abs(times[index] - peak.getTime()) > 90 * 60000) {
      message(container, "Pronóstico aún no disponible para esa hora", "El modelo todavía no cubre la hora del máximo. Vuelve a consultarlo en unas horas.");
      return;
    }
    const value = (name) => (hourly[name] && finite(hourly[name][index]) ? hourly[name][index] : null);
    const cloud = value("cloud_cover");
    const result = node("div");
    const verdict = cloud === null ? "Nubosidad no disponible" : cloud <= clearCloudCoverPct ? "Cielo despejado previsto" : cloud <= 60 ? "Nubes parciales previstas" : "Cielo cubierto previsto";
    result.append(node("p", `forecast-verdict${cloud !== null && cloud <= clearCloudCoverPct ? " good" : ""}`, verdict));
    const stats = node("dl", "climate-stats forecast-stats");
    const fmt = (v, unit) => (v === null ? "—" : `${number.format(v)}${unit}`);
    stats.append(
      forecastStat("Nubosidad", fmt(cloud, " %"), `Baja: ${fmt(value("cloud_cover_low"), " %")}`),
      forecastStat("Probabilidad de lluvia", fmt(value("precipitation_probability"), " %"), `Precipitación: ${fmt(value("precipitation"), " mm")}`),
      forecastStat("Temperatura", fmt(value("temperature_2m"), " °C"), "A 2 m del suelo")
    );
    result.append(stats);
    // Evolución de la nubosidad en las horas alrededor del máximo.
    const strip = node("ol", "cloud-strip");
    strip.setAttribute("aria-label", "Nubosidad prevista alrededor del máximo");
    for (let offset = -3; offset <= 3; offset += 1) {
      const position = index + offset;
      if (position < 0 || position >= times.length) continue;
      const cover = hourly.cloud_cover[position];
      const item = node("li", offset === 0 ? "peak" : "");
      const bar = node("span", "cloud-bar");
      bar.style.height = `${finite(cover) ? Math.max(4, cover) : 0}%`;
      item.append(bar, node("small", "", offset === 0 ? "Máx." : `${offset > 0 ? "+" : ""}${offset} h`));
      item.title = `${offset === 0 ? "Hora del máximo" : `${offset > 0 ? "+" : ""}${offset} h`}: ${finite(cover) ? `${number.format(cover)} % de nubes` : "sin dato"}`;
      strip.append(item);
    }
    result.append(strip);
    const reliability = days > 7 ? "A más de una semana el pronóstico es poco fiable; úsalo como tendencia." : days > 3 ? "Fiabilidad media: revísalo de nuevo en los próximos días." : "Pronóstico a corto plazo: es la mejor referencia disponible.";
    result.append(node("p", "live-note", `${reliability}${climate ? ` Climatología del lugar: despejado el ${climate} de los años.` : ""} Fuente: Open-Meteo, consultado ahora.`));
    container.replaceChildren(result);
  }

  // ---------- Alojamientos ----------

  function lodgingName(tags) {
    return tags.name || tags["name:es"] || tags["name:en"] || "";
  }

  function lodgingQuery(origin) {
    const types = Object.keys(lodgingTypes).join("|");
    return `[out:json][timeout:20];nwr["tourism"~"^(${types})$"](around:${origin.radius},${origin.lat.toFixed(5)},${origin.lon.toFixed(5)});out center tags 300;`;
  }

  function lodgingItem(origin, id, tags, itemLat, itemLon) {
    if (!finite(itemLat) || !finite(itemLon)) return null;
    const distance = distanceKm(origin.lat, origin.lon, itemLat, itemLon);
    if (distance > origin.radius / 1000) return null;
    const website = tags.website || tags["contact:website"] || "";
    const image = /^https:\/\/\S+\.(jpe?g|png|webp)$/i.test(tags.image || "") ? tags.image : "";
    return {
      id, name: lodgingName(tags), type: tags.tourism, stars: tags.stars || "", city: tags["addr:city"] || "",
      lat: itemLat, lon: itemLon, website: /^https?:\/\//i.test(website) ? website : "", image, distance
    };
  }

  async function fromOverpass(origin) {
    const body = new URLSearchParams({ data: lodgingQuery(origin) }).toString();
    const controllers = overpassUrls.map(() => new AbortController());
    const attempts = overpassUrls.map((url, position) => fetchJson(url, {
      method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: controllers[position].signal
    }, 30000).then((json) => {
      if (!Array.isArray(json.elements)) throw new Error("Respuesta sin elementos");
      controllers.forEach((controller, other) => { if (other !== position) controller.abort(); });
      return json.elements;
    }));
    const elements = await Promise.any(attempts);
    return elements.map((element) => lodgingItem(origin, `${element.type}/${element.id}`, element.tags || {},
      finite(element.lat) ? element.lat : element.center && element.center.lat,
      finite(element.lon) ? element.lon : element.center && element.center.lon));
  }

  // Respaldo rápido: Photon busca por texto, así que solo encuentra alojamientos con «hotel» en el nombre.
  async function fromPhoton(origin) {
    const dLat = origin.radius / 111320;
    const dLon = dLat / Math.max(0.2, Math.cos(origin.lat * Math.PI / 180));
    const params = new URLSearchParams({
      q: "hotel", lat: origin.lat.toFixed(5), lon: origin.lon.toFixed(5), limit: "50",
      bbox: [origin.lon - dLon, origin.lat - dLat, origin.lon + dLon, origin.lat + dLat].map((v) => v.toFixed(5)).join(",")
    });
    Object.keys(lodgingTypes).forEach((type) => params.append("osm_tag", `tourism:${type}`));
    const json = await fetchJson(`${photonUrl}?${params}`, {}, 15000);
    return (Array.isArray(json.features) ? json.features : []).map((feature) => {
      const p = feature.properties || {};
      const [itemLon, itemLat] = feature.geometry && Array.isArray(feature.geometry.coordinates) ? feature.geometry.coordinates : [];
      return lodgingItem(origin, `${p.osm_type}/${p.osm_id}`, { name: p.name, tourism: p.osm_value, "addr:city": p.city }, itemLat, itemLon);
    });
  }

  async function fetchLodgings(lat, lon) {
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (lodgingCache.has(key)) return lodgingCache.get(key);
    let result = await searchLodgings({ lat, lon, radius: lodgingRadiusM });
    if (result.items.length < minLodgings) result = await searchLodgings({ lat, lon, radius: wideLodgingRadiusM });
    lodgingCache.set(key, result);
    return result;
  }

  async function searchLodgings(origin) {
    let items;
    let complete = true;
    try {
      items = await fromOverpass(origin);
    } catch (error) {
      items = await fromPhoton(origin);
      complete = false;
    }
    // Un mismo alojamiento puede estar como punto y como edificio: se quitan los homónimos a menos de 200 m.
    const unique = [];
    items.filter(Boolean).sort((a, b) => a.distance - b.distance).forEach((item) => {
      const name = item.name.trim().toLocaleLowerCase("es");
      if (name && unique.some((other) => other.name.trim().toLocaleLowerCase("es") === name && distanceKm(other.lat, other.lon, item.lat, item.lon) < 0.2)) return;
      unique.push(item);
    });
    return { complete, items: unique, radius: origin.radius };
  }

  // Búsqueda de Booking con las fechas y personas elegidas.
  function bookingUrl(text, stay) {
    const [inYear, inMonth, inDay] = stay.checkin.split("-").map(Number);
    const [outYear, outMonth, outDay] = stay.checkout.split("-").map(Number);
    // Las fechas van en los dos formatos que entiende Booking: si la búsqueda lleva directamente a la
    // ficha de un hotel, conserva las del formato por campos.
    const params = new URLSearchParams({
      ss: text, checkin: stay.checkin, checkout: stay.checkout,
      checkin_year: String(inYear), checkin_month: String(inMonth), checkin_monthday: String(inDay),
      checkout_year: String(outYear), checkout_month: String(outMonth), checkout_monthday: String(outDay),
      group_adults: String(stay.adults), no_rooms: String(stay.rooms), group_children: "0", selected_currency: "EUR"
    });
    return `https://www.booking.com/searchresults.es.html?${params}`;
  }

  // Google Maps no admite fechas en la URL. Google Hoteles (el mismo mapa con precios) tampoco tiene
  // parámetros documentados, pero sí interpreta las fechas escritas en la búsqueda: «hoteles en X del
  // 5 de febrero de 2027 al 7 de febrero de 2027» abre con esas fechas. El número de personas no lo
  // interpreta (deja 2) ni las coordenadas, así que se busca por nombre del lugar.
  const monthNames = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

  function spokenDate(day) {
    const [year, month, date] = day.split("-").map(Number);
    return `${date} de ${monthNames[month - 1]} de ${year}`;
  }

  function googleHotelsUrl(place, stay) {
    const q = `hoteles en ${place} del ${spokenDate(stay.checkin)} al ${spokenDate(stay.checkout)}`;
    return `https://www.google.com/travel/search?${new URLSearchParams({ q, hl: "es" })}`;
  }

  function isReference(location) {
    return location.candidate_type === "astronomical_reference" || /^Referencia\b/i.test(location.name || "");
  }

  function searchLinks(location, stay) {
    const container = byId("lodging-links");
    const lat = location.latitude.toFixed(5);
    const lon = location.longitude.toFixed(5);
    const place = `${location.name}, ${location.country_name || ""}`.replace(/,\s*$/, "");
    // Los puntos de referencia astronómica no tienen un pueblo con nombre: ahí solo sirve el mapa
    // por coordenadas, que no lleva fechas.
    const links = isReference(location)
      ? [link("Ver hoteles en Google Maps", `https://www.google.com/maps/search/hoteles/@${lat},${lon},13z`, "action-link primary")]
      : [link("Ver hoteles en Google con tus fechas", googleHotelsUrl(place, stay), "action-link primary")];
    if (!isReference(location)) {
      links.push(link("Disponibilidad en Booking", bookingUrl(place, stay), "action-link"));
    }
    container.replaceChildren(...links);
  }

  function hotelLinks(item, location, stay) {
    const area = item.city || (isReference(location) ? location.country_name || "" : location.name);
    const wrap = node("span", "lodging-actions");
    // Google Maps busca el nombre alrededor de las coordenadas del alojamiento, así no confunde homónimos.
    const at = `@${item.lat.toFixed(6)},${item.lon.toFixed(6)},17z`;
    wrap.append(link("Ubicación (Google Maps)", item.name
      ? `https://www.google.com/maps/search/${encodeURIComponent(item.name)}/${at}`
      : `https://www.google.com/maps/search/?api=1&query=${item.lat.toFixed(6)},${item.lon.toFixed(6)}`));
    if (item.name) {
      wrap.append(link("Booking", bookingUrl(`${item.name}${area ? `, ${area}` : ""}`, stay)));
    }
    if (item.website) wrap.append(link("Web", item.website));
    return wrap;
  }

  function lodgingDescription(item) {
    const parts = [lodgingTypes[item.type] || "Alojamiento"];
    if (/^\d(\.\d)?S?$/i.test(item.stars)) parts.push(`${item.stars.replace(/S$/i, "")} ★`);
    parts.push(`${number.format(item.distance)} km`);
    return parts.join(" · ");
  }

  // Mapa base del destino: mapa vectorial de OpenFreeMap (calles, comercios y nombres nítidos al
  // acercar), dibujado con MapLibre GL dentro de Leaflet. No pide clave y admite peticiones sin
  // Referer, así que funciona también con la página abierta como archivo. MapLibre se carga solo al
  // abrir un destino (unos 250 KB). Sin WebGL, si no carga o si el estilo no responde, se usan las
  // teselas de Esri, que tampoco exigen clave ni Referer (OpenStreetMap y CARTO sí lo exigen).
  // El mismo estilo en los dos temas: los estilos oscuros de OpenFreeMap («dark», «fiord») apenas tienen
  // contraste y no muestran comercios ni transporte. En modo noche se atenúa con CSS.
  const vectorStyle = "https://tiles.openfreemap.org/styles/liberty";
  const vectorAssets = {
    css: { url: "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.24.1/maplibre-gl.min.css", integrity: "sha512-KIMsMWIdnoG9OwZa+oaIafmbDonqck1UCmq+/zcUi2aaZ97N9QE6TqpTM+n36EO40HGh64hU/375zxtjx7WTyQ==" },
    gl: { url: "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.24.1/maplibre-gl.min.js", integrity: "sha512-Ktl9Zvfa9ZNMY92eXRPU5/bEglvxKBLdiVPIyBJ5ubyCkggk64Kdl7AhiDc00p70+OxDzbj5TryToLw82/yb+A==" },
    plugin: { url: "https://cdn.jsdelivr.net/npm/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js", integrity: "sha384-tXYNKOHx4T02jMP7YYCtBxPIv1B5gaA5mcVPBzqMp6d7VzWzxJgI2aWF/nJLrQdS" }
  };
  const vectorLoadMs = 12000;
  const esri = "https://server.arcgisonline.com/ArcGIS/rest/services";
  const lodgingCredit = 'Alojamientos &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const tileAttribution = `Teselas &copy; <a href="https://www.esri.com/">Esri</a> · ${lodgingCredit}`;
  const vectorAttribution = `<a href="https://openfreemap.org/">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> · Datos y ${lodgingCredit}`;
  let vectorReady = null;
  let vectorFailed = false;
  let tileToken = 0;

  function darkTheme() {
    const root = document.documentElement;
    return root.dataset.theme === "dark" || (!root.dataset.theme && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function rasterTiles(dark) {
    return dark
      ? [`${esri}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${esri}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`]
      : [`${esri}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`];
  }

  function webglAvailable() {
    try {
      const canvas = document.createElement("canvas");
      return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
    } catch (error) {
      return false;
    }
  }

  function loadAsset(asset, tag) {
    return new Promise((resolve, reject) => {
      const element = document.createElement(tag);
      if (tag === "link") {
        element.rel = "stylesheet";
        element.href = asset.url;
      } else {
        element.src = asset.url;
        element.async = false;
      }
      element.integrity = asset.integrity;
      element.crossOrigin = "anonymous";
      element.onload = resolve;
      element.onerror = reject;
      document.head.append(element);
    });
  }

  // Devuelve true si MapLibre y su capa para Leaflet están listos; se intenta una sola vez.
  function loadVector() {
    if (!vectorReady) {
      vectorReady = !webglAvailable() ? Promise.resolve(false) : Promise.all([
        loadAsset(vectorAssets.css, "link").catch(() => null),
        loadAsset(vectorAssets.gl, "script").then(() => loadAsset(vectorAssets.plugin, "script"))
      ]).then(() => Boolean(window.maplibregl && window.L && window.L.maplibreGL), () => false);
    }
    return vectorReady;
  }

  function addRaster(dark) {
    rasterTiles(dark).forEach((url, position) => tileLayer.addLayer(window.L.tileLayer(url, { maxZoom: 18, maxNativeZoom: 16, attribution: position ? "" : tileAttribution })));
  }

  function addVector() {
    const layer = window.L.maplibreGL({ style: vectorStyle, attributionControl: { customAttribution: vectorAttribution } });
    tileLayer.addLayer(layer);
    const gl = layer.getMaplibreMap();
    let loaded = false;
    // Si el estilo no llega a cargarse, se cambia a Esri para el resto de la sesión. Los fallos de
    // teselas sueltas una vez cargado no cuentan.
    const fail = () => {
      if (loaded || !tileLayer.hasLayer(layer)) return;
      vectorFailed = true;
      setTiles();
    };
    gl.once("load", () => { loaded = true; });
    gl.on("error", fail);
    setTimeout(fail, vectorLoadMs);
  }

  async function setTiles() {
    tileToken += 1;
    const token = tileToken;
    const dark = darkTheme();
    const vector = !vectorFailed && await loadVector();
    if (token !== tileToken || !tileLayer) return;
    // Con el mapa vectorial no se recarga el estilo al cambiar de tema: solo cambia el atenuado (CSS).
    if (vector && tileLayer.getLayers().length && !tileLayer.getLayers()[0].getTileUrl) return;
    tileLayer.clearLayers();
    if (vector) addVector();
    else addRaster(dark);
  }

  // ---------- Pines del mapa del destino ----------

  // Icono de cama de Lucide (licencia ISC).
  const bedIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/></svg>';

  function lodgingPin(item) {
    return window.L.marker([item.lat, item.lon], {
      keyboard: false, // la lista de debajo da acceso con teclado; 300 pines enfocables no
      title: item.name || lodgingTypes[item.type] || "Alojamiento",
      icon: window.L.divIcon({ className: "lodging-pin", html: bedIcon, iconSize: [24, 24], iconAnchor: [12, 12], popupAnchor: [0, -12] })
    });
  }

  function sitePin(location) {
    return window.L.marker([location.latitude, location.longitude], {
      zIndexOffset: 500, title: `${location.name || "Zona"}: punto de observación`,
      icon: window.L.divIcon({ className: "site-pin", html: "", iconSize: [20, 20], iconAnchor: [10, 10], popupAnchor: [0, -10] })
    });
  }

  function referencePin(latlng) {
    const pin = window.L.marker(latlng, {
      draggable: true, autoPan: true, zIndexOffset: 1000, title: "Tu punto de búsqueda: arrástralo para moverlo",
      icon: window.L.divIcon({ className: "ref-pin", html: "<span></span>", iconSize: [30, 38], iconAnchor: [15, 36] })
    });
    pin.on("dragend", () => setReference(pin.getLatLng(), true));
    return pin;
  }

  // ---------- Alojamiento más cercano a un punto elegido ----------

  function formatDistance(km) {
    return km < 1 ? `${Math.max(10, Math.round(km * 100) * 10)} m` : `${number.format(km)} km`;
  }

  // Centra el mapa con el punto en la mitad superior, para que la tarjeta no lo tape.
  function focusPoint(lat, lon, minZoom) {
    if (!map) return;
    const zoom = Math.max(map.getZoom(), minZoom);
    const cardHeight = nearbyCard && !nearbyCard.hidden ? nearbyCard.offsetHeight : 0;
    const target = map.project([lat, lon], zoom).add([0, cardHeight / 2]);
    map.setView(map.unproject(target, zoom), zoom);
  }

  function focusLodging(item) {
    const marker = markersById.get(item.id) || priceMarkers.get(item.id);
    if (!marker || !map) return;
    focusPoint(item.lat, item.lon, 15);
    marker.openPopup();
  }

  function createNearbyCard() {
    const Card = window.L.Control.extend({
      options: { position: "bottomleft" },
      onAdd() {
        const element = node("section", "nearby-card");
        element.setAttribute("aria-label", "Alojamientos más cercanos al punto elegido");
        element.hidden = true;
        // Los clics, arrastres y la rueda sobre la tarjeta no mueven el mapa ni el punto de búsqueda.
        window.L.DomEvent.disableClickPropagation(element);
        window.L.DomEvent.disableScrollPropagation(element);
        return element;
      }
    });
    return new Card().addTo(map).getContainer();
  }

  function setReference(latlng, fromDrag = false, excludeId = null) {
    if (!nearby || !map) return;
    const lat = latlng.lat;
    const lon = latlng.lng;
    const offset = distanceKm(nearby.center.lat, nearby.center.lon, lat, lon);
    if (offset > nearby.radiusKm) {
      // Fuera del círculo no se han descargado alojamientos: el «más cercano» sería falso.
      if (fromDrag && refMarker) refMarker.setLatLng([nearby.ref.lat, nearby.ref.lon]);
      renderNearby(`Ese punto queda fuera de la zona buscada (${number.format(nearby.radiusKm)} km alrededor del punto de observación). Elige uno dentro del círculo.`);
      return;
    }
    nearby.ref = { lat, lon };
    nearby.custom = true;
    nearby.excludeId = excludeId;
    if (refMarker) refMarker.setLatLng([lat, lon]);
    else refMarker = referencePin([lat, lon]).addTo(markerLayer);
    renderNearby();
  }

  function resetReference() {
    if (!nearby) return;
    if (refMarker) markerLayer.removeLayer(refMarker);
    refMarker = null;
    nearby.ref = { ...nearby.center };
    nearby.custom = false;
    nearby.excludeId = null;
    renderNearby();
  }

  // Tarjeta compacta sobre el mapa: el más cercano y, al desplegarla, los tres siguientes. Las
  // indicaciones y acciones van debajo del mapa para no taparlo.
  function renderNearby(note = "") {
    if (!nearbyCard || !nearby) return;
    const card = nearbyCard;
    const ranked = nearbyCandidates()
      .filter((item) => item.id !== nearby.excludeId)
      .map((item) => ({ item, km: distanceKm(nearby.ref.lat, nearby.ref.lon, item.lat, item.lon) }))
      .sort((a, b) => a.km - b.km);
    const shown = ranked.slice(0, 4);
    // Los pines de la tarjeta se resaltan en el mapa.
    [markersById, priceMarkers].forEach((markers) => markers.forEach((marker) => { const element = marker.getElement(); if (element) element.classList.remove("near", "nearest"); }));
    shown.forEach(({ item }, position) => {
      const marker = markersById.get(item.id) || priceMarkers.get(item.id);
      const element = marker && marker.getElement();
      if (element) element.classList.add("near", ...(position ? [] : ["nearest"]));
    });

    card.hidden = !shown.length;
    card.classList.toggle("collapsed", nearbyCollapsed);
    if (shown.length) {
      const head = node("div", "nearby-head");
      head.append(node("span", "nearby-label", nearby.custom ? "Más cercano a tu punto" : "Más cercano a la observación"));
      if (shown.length > 1) {
        const toggle = node("button", "nearby-toggle", nearbyCollapsed ? `${shown.length - 1} más` : "Menos");
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", String(!nearbyCollapsed));
        toggle.addEventListener("click", () => { nearbyCollapsed = !nearbyCollapsed; renderNearby(note); });
        head.append(toggle);
      }
      const rows = node("ol", "nearby-list");
      shown.forEach(({ item, km }, position) => {
        const row = node("li", position ? "" : "first");
        const button = node("button", "nearby-row");
        button.type = "button";
        const name = node("span", "nearby-name", item.name || `${lodgingTypes[item.type] || "Alojamiento"} sin nombre`);
        button.append(name, node("span", "nearby-pill", formatDistance(km)));
        button.title = lodgingDescription(item).split(" · ").slice(0, -1).join(" · ");
        button.addEventListener("click", () => focusLodging(item));
        row.append(button);
        rows.append(row);
      });
      card.replaceChildren(head, rows);
    }

    // Debajo del mapa: cómo cambiar el punto, avisos y acciones.
    const hint = byId("nearby-hint");
    if (!hint) return;
    hint.hidden = false;
    const text = node("span", note ? "nearby-note warn" : "nearby-note", note || (!shown.length
      ? (nearby.items.length
        ? "Ningún alojamiento cumple los filtros elegidos. Quita alguno para verlos."
        : `OpenStreetMap no registra alojamientos a menos de ${number.format(nearby.radiusKm)} km del punto de observación.`)
      : nearby.custom
        ? "Distancias en línea recta desde tu punto (pin rojo). Arrástralo o pulsa en otro sitio del mapa."
        : "Pulsa en el mapa para ver los alojamientos más cercanos a otro punto, por ejemplo una estación o un barrio."));
    text.setAttribute("role", "status");
    const actions = node("span", "nearby-actions");
    if (nearby.custom) {
      const back = node("button", "nearby-link", "Volver al punto de observación");
      back.type = "button";
      back.addEventListener("click", () => { resetReference(); frameNearby(); });
      actions.append(back);
    }
    if (shown.length) {
      const all = node("button", "nearby-link", "Ver todos");
      all.type = "button";
      all.addEventListener("click", () => byId("lodging-status").scrollIntoView({ behavior: "smooth", block: "start" }));
      actions.append(all);
    }
    hint.replaceChildren(text, actions);
  }

  // Encuadra el punto de referencia y los alojamientos de la tarjeta por encima de ella.
  function frameNearby() {
    if (!map || !nearby) return;
    const points = nearbyCandidates()
      .map((item) => ({ item, km: distanceKm(nearby.ref.lat, nearby.ref.lon, item.lat, item.lon) }))
      .sort((a, b) => a.km - b.km).slice(0, 4).map(({ item }) => [item.lat, item.lon]);
    if (!points.length) return;
    const cardHeight = nearbyCard && !nearbyCard.hidden ? nearbyCard.offsetHeight : 0;
    map.fitBounds([[nearby.ref.lat, nearby.ref.lon], ...points], { paddingTopLeft: [40, 40], paddingBottomRight: [40, cardHeight + 30], maxZoom: 16 });
  }

  function ensureMap(location) {
    const container = byId("lodging-map");
    if (!window.L) {
      container.hidden = true;
      return null;
    }
    container.hidden = false;
    if (!map) {
      map = window.L.map(container, { scrollWheelZoom: true, wheelPxPerZoomLevel: 90 });
      // Zoom cooperativo, como en el mapa de zonas: se intercepta la rueda en el padre,
      // en fase de captura, antes de que llegue a Leaflet, y solo se frena si el mapa no
      // está capturado (la captura la decide el pointerdown del bloque, más arriba);
      // sin preventDefault, la página se desplaza con normalidad. Botones, doble clic y
      // pinza táctil quedan intactos.
      container.parentElement.addEventListener("wheel", (event) => {
        if (!container.contains(event.target) || event.ctrlKey || event.metaKey || lodgingWheelArmed) return;
        event.stopPropagation();
      }, { capture: true, passive: true });
      map.setMaxZoom(18);
      // La tarjeta de «más cercano» ocupa la parte de abajo: los créditos van arriba.
      map.attributionControl.setPosition("topright");
      tileLayer = window.L.layerGroup().addTo(map);
      setTiles();
      markerLayer = window.L.layerGroup().addTo(map);
      priceLayer = window.L.layerGroup().addTo(map);
      nearbyCard = createNearbyCard();
      // Pulsar el mapa elige el punto desde el que buscar el alojamiento más cercano. Un clic que
      // solo cierra la ventana de un alojamiento no lo mueve.
      map.on("popupclose", () => {
        popupJustClosed = true;
        setTimeout(() => { popupJustClosed = false; }, 0);
      });
      map.on("click", (event) => {
        if (!popupJustClosed && nearby && nearby.items.length) setReference(event.latlng);
      });
      // El mapa sigue el modo día / noche de la página.
      new MutationObserver(setTiles).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }
    markerLayer.clearLayers();
    priceLayer.clearLayers();
    markersById = new Map();
    priceMarkers = new Map();
    nearby = null;
    refMarker = null;
    nearbyCard.hidden = true;
    const hint = byId("nearby-hint");
    if (hint) hint.hidden = true;
    const site = siteMarker = sitePin(location);
    site.bindPopup(node("strong", "", `${location.name || "Zona"}: punto de observación`));
    markerLayer.addLayer(site);
    map.setView([location.latitude, location.longitude], 11);
    setTimeout(() => map.invalidateSize(), 0);
    return map;
  }

  function addLodgingMarkers(items, location, stay, radius) {
    if (!map) return;
    const area = window.L.circle([location.latitude, location.longitude], { radius, color: "#176a65", weight: 1, fill: false, dashArray: "4 6", interactive: false }).addTo(markerLayer);
    const queryName = priceQueryName(location, items);
    items.forEach((item) => {
      const marker = lodgingPin(item);
      const popup = node("div", "lodging-popup");
      const pictures = node("div", "popup-photos");
      popup.append(node("strong", "", item.name || "Alojamiento sin nombre"), node("span", "", lodgingDescription(item)), pictures, hotelLinks(item, location, stay));
      marker.bindPopup(popup, { maxWidth: 280 });
      marker.on("popupopen", () => {
        if (pictures.dataset.loaded) return;
        pictures.dataset.loaded = "1";
        popupDetails(item, location, queryName, stay, pictures, marker);
      });
      markerLayer.addLayer(marker);
      markersById.set(item.id, marker);
    });
    const center = { lat: location.latitude, lon: location.longitude };
    nearby = { items, center, ref: { ...center }, radiusKm: radius / 1000, custom: false, excludeId: null };
    renderNearby();
    // Sin alojamientos, se ve la zona buscada entera; con ellos, los más cercanos al detalle de calle.
    if (items.length) frameNearby();
    else map.fitBounds(area.getBounds(), { padding: [10, 10] });
  }

  // Con deferPrices (panel abierto desde un enlace) los precios no se consultan solos:
  // cada consulta gasta cuota de la API, así que se ofrece el botón y decide el usuario.
  function pricesOrOffer(location, stay, id, radiusM, items, deferPrices) {
    if (deferPrices) renderDeferredPrices(location, stay, radiusM, items);
    else renderPrices(location, stay, id, radiusM, items);
  }

  function renderDeferredPrices(location, stay, radiusM, items) {
    const box = byId("lodging-prices");
    if (!box) return;
    box.replaceChildren();
    const message = node("div", "live-message");
    message.append(
      node("strong", "", "Precios sin consultar todavía"),
      node("p", "", "Has abierto este destino desde un enlace y los precios no se consultan solos. Pulsa el botón para ver la disponibilidad y los precios para tus fechas.")
    );
    const button = node("button", "secondary-button", "Consultar disponibilidad y precios");
    button.type = "button";
    button.addEventListener("click", () => {
      renderPrices(location, stay, lodgingRequest, radiusM, items);
    });
    message.append(button);
    box.append(node("h5", "prices-heading", "Disponibilidad y precio para tus fechas"), message);
  }

  async function renderLodgings(location, stay, id, deferPrices = false) {
    const status = byId("lodging-status");
    const list = byId("lodging-list");
    list.replaceChildren();
    lodgingView = null;
    priceView = null;
    renderFilters();
    if (!finite(location.latitude) || !finite(location.longitude)) {
      status.textContent = "Esta zona no tiene coordenadas para buscar alojamiento.";
      return;
    }
    searchLinks(location, stay);
    ensureMap(location);
    status.className = "lodging-status loading";
    status.textContent = "Buscando alojamientos en OpenStreetMap… puede tardar hasta medio minuto.";
    let result;
    try {
      result = await fetchLodgings(location.latitude, location.longitude);
    } catch (error) {
      if (id !== lodgingRequest) return;
      pricesOrOffer(location, stay, id, lodgingRadiusM, [], deferPrices);
      status.className = "lodging-status error";
      status.textContent = "No se pudo consultar OpenStreetMap ahora mismo (el servicio público puede estar saturado o no hay conexión). Los enlaces de Google Maps y Booking funcionan igualmente; vuelve a elegir el destino para reintentarlo.";
      return;
    }
    if (id !== lodgingRequest) return;
    const items = result.items;
    pricesOrOffer(location, stay, id, result.radius, items, deferPrices);
    const named = items.filter((item) => item.name);
    status.className = "lodging-status";
    const partial = result.complete ? "" : " Búsqueda parcial: el servicio principal no respondió y solo se muestran alojamientos con «hotel» en el nombre.";
    const km = result.radius / 1000;
    const widened = result.radius > lodgingRadiusM ? ` Se amplió la búsqueda a ${km} km porque cerca del punto apenas hay alojamientos registrados.` : "";
    if (!items.length) {
      addLodgingMarkers([], location, stay, result.radius);
      status.textContent = `OpenStreetMap no registra alojamientos a menos de ${km} km.${partial} Puede ser un hueco en los datos abiertos: usa los enlaces de búsqueda.`;
      return;
    }
    status.textContent = `${items.length} alojamientos en OpenStreetMap a menos de ${km} km (${named.length} con nombre). Es un mínimo: la cobertura de los datos abiertos varía según el país.${widened}${partial}`;
    lodgingView = { items, location, stay };
    addLodgingMarkers(items, location, stay, result.radius);
    refreshLodgingView(false);
  }

  // ---------- Filtros de alojamiento ----------

  // Tipo de un alojamiento de TripAdvisor en los mismos grupos que OpenStreetMap; null si no se reconoce.
  function hotelGroup(hotel) {
    const type = String(hotel.type || "");
    if (/hostel|albergue/i.test(type)) return "Albergues";
    if (/b&b|bed and breakfast|inn|guest|hostal|pensi/i.test(type)) return "Pensiones y hostales";
    if (/apart|vacation|condo|villa|cottage/i.test(type)) return "Apartamentos y casas";
    if (/camp/i.test(type)) return "Campings";
    if (/hotel|motel|resort/i.test(type)) return "Hoteles";
    return null;
  }

  function typeAllowed(item) {
    return !filters.group || lodgingGroups[item.type] === filters.group;
  }

  function hasPrice(hotel) {
    return Boolean(hotel.price && finite(hotel.price.min));
  }

  // Solo hay reseña real si Xotelo/TripAdvisor trae una nota válida y al menos una opinión.
  // Sin reseñas no se muestra una puntuación: un 0 parecería una valoración pésima.
  function hasReview(hotel) {
    return Boolean(hotel && finite(hotel.rating) && hotel.rating > 0 && hotel.rating <= 5
      && finite(hotel.reviews) && hotel.reviews > 0);
  }

  function reviewText(hotel) {
    if (!hasReview(hotel)) return "";
    const source = hotel.review_source || "TripAdvisor";
    return `★ ${number.format(hotel.rating)}/5 · ${integer.format(hotel.reviews)} ${hotel.reviews === 1 ? "reseña" : "reseñas"} en ${source}`;
  }

  // Alojamientos con precio que cumplen los filtros (tipo y precio máximo), sin los de precio atípico.
  function pricedVisible() {
    if (!priceView) return [];
    return priceView.hotels.filter((hotel) => hasPrice(hotel) && !hotel.price.outlier
      && (!filters.group || hotelGroup(hotel) === filters.group)
      && (!filters.maxPrice || hotel.price.min <= filters.maxPrice));
  }

  // Lo que puede salir en la tarjeta «más cercano»: con «Solo con precio», los alojamientos con tarifa.
  function nearbyCandidates() {
    if (!nearby) return [];
    if (filters.pricedOnly && priceView) {
      return pricedVisible().map((hotel) => ({
        id: `ta/${hotel.key}`, name: hotel.name, type: "", stars: "", lat: hotel.lat, lon: hotel.lon, distance: hotel.distance_km
      }));
    }
    return nearby.items.filter(typeAllowed);
  }

  function filterChip(label, count, value) {
    const chip = node("button", "filter-chip", label);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(filters.group === value));
    if (count !== null) chip.append(node("small", "", String(count)));
    chip.addEventListener("click", () => { filters.group = value; refreshLodgingView(); });
    return chip;
  }

  function filterSelect(label, options, value, onChange) {
    const field = node("label", "filter-field", label);
    const select = node("select");
    options.forEach(([optionValue, text]) => {
      const option = node("option", "", text);
      option.value = String(optionValue);
      option.selected = String(optionValue) === String(value);
      select.append(option);
    });
    select.addEventListener("change", () => { onChange(select.value); refreshLodgingView(); });
    field.append(select);
    return field;
  }

  function renderFilters() {
    const box = byId("lodging-filters");
    if (!box) return;
    const items = lodgingView ? lodgingView.items : [];
    if (!items.length) {
      box.hidden = true;
      return;
    }
    const counts = new Map();
    items.forEach((item) => {
      const group = lodgingGroups[item.type];
      if (group) counts.set(group, (counts.get(group) || 0) + 1);
    });
    // Un tipo elegido para otro destino que aquí no existe no debe dejar el mapa vacío.
    if (filters.group && !counts.has(filters.group)) filters.group = "";
    const controls = [];
    // Con un solo tipo de alojamiento, los botones de tipo no filtrarían nada.
    if (counts.size > 1) {
      const chips = node("div", "filter-chips");
      chips.append(filterChip("Todos", items.length, ""));
      [...new Set(Object.values(lodgingGroups))].filter((group) => counts.has(group))
        .forEach((group) => chips.append(filterChip(group, counts.get(group), group)));
      controls.push(chips);
    }
    const anyPrice = priceView && priceView.hotels.some(hasPrice);
    if (anyPrice) {
      const only = node("label", "filter-field");
      const check = node("input");
      check.type = "checkbox";
      check.checked = filters.pricedOnly;
      check.addEventListener("change", () => { filters.pricedOnly = check.checked; refreshLodgingView(); });
      only.append(check, document.createTextNode("Solo con precio en el mapa"));
      controls.push(only,
        filterSelect("Precio máx./noche", [[0, "Sin límite"], ...maxPriceOptions.map((value) => [value, euro.format(value)])], filters.maxPrice,
          (value) => { filters.maxPrice = Number(value); }),
        filterSelect("Ordenar precios por", [["price", "Precio"], ["distance", "Distancia"], ["rating", "Valoración"]], filters.sort,
          (value) => { filters.sort = value; }));
    }
    // Los controles se rehacen en cada cambio: se devuelve el foco al mismo control para el teclado.
    const focused = box.contains(document.activeElement) ? [...box.querySelectorAll("button, input, select")].indexOf(document.activeElement) : -1;
    box.replaceChildren(...controls);
    box.hidden = !controls.length;
    if (focused >= 0) {
      const again = box.querySelectorAll("button, input, select")[focused];
      if (again) again.focus();
    }
  }

  // Aplica los filtros al mapa, a la tarjeta «más cercano», a la lista y a los precios.
  function refreshLodgingView(reframe = false) {
    renderFilters();
    if (lodgingView && markerLayer) {
      lodgingView.items.forEach((item) => {
        const marker = markersById.get(item.id);
        if (!marker) return;
        const visible = typeAllowed(item) && !(filters.pricedOnly && priceView);
        if (visible && !markerLayer.hasLayer(marker)) markerLayer.addLayer(marker);
        if (!visible && markerLayer.hasLayer(marker)) markerLayer.removeLayer(marker);
      });
    }
    drawPrices();
    renderNearby();
    if (reframe) frameNearby();
    renderLodgingList();
  }

  function renderLodgingList() {
    const list = byId("lodging-list");
    if (!list || !lodgingView) return;
    const { items, location, stay } = lodgingView;
    list.replaceChildren();
    items.filter((item) => item.name && typeAllowed(item)).slice(0, listedLodgings).forEach((item) => {
      const row = node("li");
      const title = node("button", "lodging-name", item.name);
      title.type = "button";
      title.addEventListener("click", () => focusLodging(item));
      // Alternativa con teclado a pulsar el mapa: buscar los alojamientos más cercanos a este.
      const around = node("button", "lodging-around", "Ver los más cercanos a este");
      around.type = "button";
      around.addEventListener("click", () => {
        setReference({ lat: item.lat, lng: item.lon }, false, item.id);
        focusPoint(item.lat, item.lon, 14);
        byId("lodging-map").scrollIntoView({ behavior: "smooth", block: "center" });
      });
      row.append(title, node("span", "lodging-meta", lodgingDescription(item)), hotelLinks(item, location, stay), around);
      list.append(row);
    });
  }

  // ---------- Precios (solo con la app servida por src/app_server.py) ----------

  // El servidor de precios solo existe en local; en la versión publicada no se consulta.
  const servedLocally = /^https?:$/.test(window.location.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

  function priceServer() {
    if (!servedLocally) return Promise.resolve(null);
    if (!serverStatus) serverStatus = fetchJson("/api/status", {}, 5000).catch(() => null);
    return serverStatus;
  }

  // Localidad que se busca en TripAdvisor: el nombre del destino o, si es una referencia NASA
  // sin nombre de lugar, la localidad más repetida entre los alojamientos de OpenStreetMap.
  function priceQueryName(location, items) {
    if (!isReference(location)) return location.name;
    const counts = new Map();
    items.forEach((item) => { if (item.city) counts.set(item.city, (counts.get(item.city) || 0) + 1); });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([city]) => city)[0] || "";
  }

  function priceNote(box, title, text, className = "live-message") {
    const message = node("div", className);
    message.append(node("strong", "", title));
    if (text) message.append(node("p", "", text));
    box.replaceChildren(node("h5", "prices-heading", "Disponibilidad y precio para tus fechas"), message);
  }

  async function renderPrices(location, stay, id, radiusM, items) {
    const box = byId("lodging-prices");
    if (!box) return;
    box.replaceChildren();
    const status = await priceServer();
    if (id !== lodgingRequest) return;
    if (!status) {
      const opened = window.location.protocol === "file:"
        ? "La app está abierta como archivo. Para ver aquí la disponibilidad, el precio de tus fechas y la foto de TripAdvisor de cada alojamiento, ábrela con «abrir_planificador.bat» (o «python src/app_server.py»)."
        : "La disponibilidad, el precio de tus fechas y la foto de TripAdvisor de cada alojamiento se consultan con el servidor local de la app («python src/app_server.py»), que no forma parte de esta versión publicada.";
      priceNote(box, "Precios dentro de la app", `${opened} El enlace de Booking de cada alojamiento lleva a tus fechas y su ventana en el mapa muestra las fotos que tenga en OpenStreetMap o Wikimedia Commons.`);
      return;
    }
    if (!status.prices) {
      priceNote(box, "Precios sin activar", "El servidor local no tiene clave de RapidAPI. Créala gratis y guárdala en la variable RAPIDAPI_KEY o en el archivo .rapidapi_key de tu carpeta de usuario (instrucciones en el README).");
      return;
    }
    const name = priceQueryName(location, items);
    if (!name) {
      priceNote(box, "Sin localidad para buscar precios", "Este punto no tiene nombre de localidad. Elige una zona cercana con nombre o usa los enlaces de búsqueda.");
      return;
    }
    priceNote(box, "Consultando disponibilidad y precios…", "Ofertas de Booking, Agoda y otras agencias para tus fechas y personas; puede tardar unos segundos.", "live-message loading");
    const view = { location, stay, id, radiusM, name, hotels: [], total: 0, nextOffset: 0, days_ahead: null, retrieved_utc: "" };
    let body;
    try {
      body = await fetchPriceBatch(view, 0);
    } catch (error) {
      if (id !== lodgingRequest) return;
      priceNote(box, "No se pudieron consultar los precios", "El servicio de tarifas no respondió. Los enlaces de Google Maps y Booking siguen mostrando el precio real.", "live-message error");
      return;
    }
    if (id !== lodgingRequest) return;
    if (body.status === "no_key") {
      priceNote(box, "Precios sin activar", "Falta la clave de RapidAPI en el servidor local (instrucciones en el README).");
      return;
    }
    if (body.status === "no_location") {
      priceNote(box, "Localidad no encontrada", `TripAdvisor no reconoce «${name}». Usa los enlaces de búsqueda.`);
      return;
    }
    if (body.status === "no_hotels") {
      priceNote(box, "Sin alojamientos con precio cerca", `TripAdvisor no tiene alojamientos de «${body.location && body.location.name || name}» a menos de ${Math.min(25, radiusM / 1000)} km de este punto.`);
      return;
    }
    if (body.status !== "ok") {
      priceNote(box, "Precios no disponibles", "Los enlaces de Google Maps y Booking siguen mostrando el precio real.", "live-message error");
      return;
    }
    addPriceBatch(view, body);
    priceView = view;
    refreshLodgingView();
  }

  // Un lote de tarifas del servidor local, a partir del alojamiento `offset` de su lista.
  function fetchPriceBatch(view, offset) {
    const { location, stay } = view;
    const params = new URLSearchParams({
      name: view.name, country: location.country_name || "", lat: location.latitude.toFixed(5), lon: location.longitude.toFixed(5),
      checkin: stay.checkin, checkout: stay.checkout, adults: String(stay.adults), rooms: String(stay.rooms),
      radius_km: String(Math.min(25, view.radiusM / 1000)), offset: String(offset)
    });
    return fetchJson(`/api/prices?${params}`, {}, 60000);
  }

  function addPriceBatch(view, body) {
    const known = new Set(view.hotels.map((hotel) => hotel.key));
    view.hotels.push(...body.hotels.filter((hotel) => !known.has(hotel.key)));
    Object.assign(view, {
      total: body.total_nearby, nextOffset: body.next_offset, nights: body.nights, adults: body.adults, rooms: body.rooms,
      days_ahead: body.days_ahead, retrieved_utc: body.retrieved_utc
    });
    markOutliers(view.hotels);
  }

  // Igual que mark_outliers del servidor, pero sobre todos los lotes consultados: más de 4 veces la
  // tarifa más barata de otro alojamiento y más de 500 € por noche.
  function markOutliers(hotels) {
    const priced = hotels.filter(hasPrice).map((hotel) => hotel.price);
    priced.forEach((price) => {
      const others = priced.filter((other) => other !== price).map((other) => other.min);
      price.outlier = others.length > 0 && price.min > Math.max(500, 4 * Math.min(...others));
    });
  }

  async function loadMorePrices(button) {
    const view = priceView;
    if (!view || view.nextOffset === null || view.nextOffset === undefined) return;
    button.disabled = true;
    button.textContent = "Consultando más precios…";
    let body;
    try {
      body = await fetchPriceBatch(view, view.nextOffset);
    } catch (error) {
      body = null;
    }
    if (view !== priceView || view.id !== lodgingRequest) return;
    if (!body || body.status !== "ok") {
      button.disabled = false;
      button.textContent = "No se pudieron consultar más precios: reintentar";
      return;
    }
    addPriceBatch(view, body);
    refreshLodgingView();
  }

  const priceSorters = {
    price: (a, b) => a.price.min - b.price.min || a.distance_km - b.distance_km,
    distance: (a, b) => a.distance_km - b.distance_km,
    // Sin reseñas va detrás de cualquier nota real, aunque sea baja; a igual nota manda el
    // número de opiniones y, después, el precio más bajo.
    rating: (a, b) => (hasReview(b) ? b.rating : -1) - (hasReview(a) ? a.rating : -1)
      || (b.reviews || 0) - (a.reviews || 0) || a.price.min - b.price.min
  };

  // Lista y pines de precios según los filtros. Las tarifas atípicas van al final y no tienen pin.
  function drawPrices() {
    const box = byId("lodging-prices");
    const view = priceView;
    if (!box || !view) return;
    const { stay, location, name } = view;
    if (priceLayer) priceLayer.clearLayers();
    priceMarkers = new Map();
    const all = view.hotels;
    const priced = all.filter((hotel) => hasPrice(hotel) && !hotel.price.outlier);
    const outliers = all.filter((hotel) => hasPrice(hotel) && hotel.price.outlier).length;
    const groupOk = (hotel) => !filters.group || hotelGroup(hotel) === filters.group;
    const priceOk = (hotel) => !filters.maxPrice || hotel.price.min <= filters.maxPrice;
    const sorter = priceSorters[filters.sort] || priceSorters.price;
    const shown = [
      ...all.filter((hotel) => hasPrice(hotel) && !hotel.price.outlier && groupOk(hotel) && priceOk(hotel)).sort(sorter),
      ...all.filter((hotel) => hasPrice(hotel) && hotel.price.outlier && groupOk(hotel) && priceOk(hotel)).sort(sorter)
    ];
    const cheapest = priced.slice().sort(priceSorters.price)[0];
    // El distintivo no premia una nota alta sostenida por dos opiniones: exige al menos 20
    // reseñas reales y un precio no marcado como atípico.
    const bestReviewed = shown.filter((hotel) => !hotel.price.outlier && hasReview(hotel) && hotel.reviews >= 20)
      .sort((a, b) => b.rating - a.rating || b.reviews - a.reviews || a.price.min - b.price.min)[0] || null;
    const nights = view.nights;
    const group = `${view.adults} ${view.adults === 1 ? "adulto" : "adultos"}, ${view.rooms} ${view.rooms === 1 ? "habitación" : "habitaciones"}`;
    const range = `${shortDate(stay.checkin)}–${shortDate(stay.checkout)}`;
    const perNight = view.rooms > 1 ? "por habitación y noche" : "por noche";
    const radiusKm = Math.min(25, view.radiusM / 1000);
    const heading = node("h5", "prices-heading", `Disponibilidad y precio · ${range} · ${nights} ${nights === 1 ? "noche" : "noches"} · ${group}`);
    const filtered = filters.group || filters.maxPrice;
    const summary = node("p", "lodging-status", priced.length
      ? `Disponibles ${priced.length} de los ${all.length} alojamientos consultados (de ${view.total} en TripAdvisor a menos de ${radiusKm} km), desde ${euro.format(cheapest.price.min)} ${perNight} (${euro.format(cheapest.price.total)} en total)${outliers ? `; ${outliers} más con un precio atípico` : ""}.${filtered ? ` Con tus filtros: ${shown.length}.` : ""} Pulsa un nombre para ver sus fotos.`
      : `Ninguno de los ${all.length} alojamientos consultados publica todavía una oferta fiable para esas fechas. Es habitual a más de un año vista: consulta más alojamientos, vuelve más adelante o prueba otras fechas.`);
    const far = finite(view.days_ahead) && view.days_ahead > 330
      ? node("p", "live-message error", `Faltan ${view.days_ahead} días: muchos alojamientos aún no han abierto reservas para esas fechas y algunas agencias devuelven tarifas provisionales o desproporcionadas. Tómalas como orientación y compruébalas en la agencia.`)
      : null;
    const list = node("ol", "price-list");
    const area = isReference(location) ? name : location.name;
    shown.forEach((hotel) => {
      const row = node("li", hotel.price.outlier ? "suspect" : "");
      const info = node("div", "price-info");
      const meta = [hotel.type, `${number.format(hotel.distance_km)} km`].filter(Boolean).join(" · ");
      const review = reviewText(hotel);
      const title = node("button", "lodging-name", hotel.name);
      title.type = "button";
      title.setAttribute("aria-expanded", "false");
      const badge = hotel.price.outlier
        ? node("span", "availability doubtful", "Por confirmar")
        : node("span", "availability", "Disponible");
      const titleLine = node("span", "price-title");
      titleLine.append(title, badge);
      if (hotel === bestReviewed) titleLine.append(node("span", "availability review-best", "Mejor valorado"));
      info.append(titleLine, node("span", "lodging-meta", meta));
      if (review) info.append(node("span", "hotel-review", review));
      const actions = node("span", "lodging-actions");
      actions.append(link("Reservar en Booking", bookingUrl(`${hotel.name}${area ? `, ${area}` : ""}`, stay)));
      if (/^https:\/\/www\.tripadvisor\./.test(hotel.url)) actions.append(link("TripAdvisor", hotel.url));
      info.append(actions);
      const price = node("div", "price-value");
      price.append(node("strong", "", euro.format(hotel.price.min)), node("small", "", `${perNight} · ${hotel.price.provider}`));
      if (finite(hotel.price.total)) price.append(node("small", "price-total", `${euro.format(hotel.price.total)} en total`));
      if (hotel.price.outlier) price.append(node("small", "suspect-note", "Precio atípico: verifícalo"));
      price.title = (hotel.price.offers || []).map((offer) => `${offer.provider}: ${euro.format(offer.rate)}`).join("\n");
      const photos = node("div", "hotel-photos");
      photos.hidden = true;
      title.addEventListener("click", () => {
        const open = photos.hidden;
        photos.hidden = !open;
        title.setAttribute("aria-expanded", String(open));
        if (open && !photos.childElementCount) renderPhotos(hotel, area, photos);
        if (open && map) map.setView([hotel.lat, hotel.lon], Math.max(map.getZoom(), 14));
      });
      row.append(info, price, photos);
      list.append(row);
      if (map && priceLayer && !hotel.price.outlier) {
        const pin = window.L.marker([hotel.lat, hotel.lon], { icon: window.L.divIcon({ className: "price-pin-anchor", html: "", iconSize: [0, 0] }) });
        pin.on("add", () => {
          const element = pin.getElement();
          if (element && !element.firstChild) element.append(node("span", "price-pin", euro.format(hotel.price.min)));
        });
        const popup = node("div", "lodging-popup");
        if (hotel.image) popup.append(photo(tripadvisorImage(hotel.image, 300), `Foto de ${hotel.name}`, "popup-photo"));
        popup.append(node("strong", "", hotel.name), node("span", "", `${euro.format(hotel.price.min)} ${perNight} · ${euro.format(hotel.price.total)} en total · ${hotel.price.provider}`), node("span", "", meta));
        if (review) popup.append(node("span", "", review));
        const more = node("button", "popup-more", "Ver fotos y reservar");
        more.type = "button";
        more.addEventListener("click", () => {
          if (photos.hidden) title.click();
          row.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
        popup.append(more);
        pin.bindPopup(popup);
        priceLayer.addLayer(pin);
        priceMarkers.set(`ta/${hotel.key}`, pin);
      }
    });
    const empty = priced.length && !shown.length
      ? node("p", "lodging-meta", "Ningún alojamiento con precio cumple los filtros elegidos.")
      : null;
    const remaining = view.total - all.length;
    let more = null;
    if (view.nextOffset !== null && view.nextOffset !== undefined && remaining > 0) {
      more = node("button", "more-prices", `Consultar más precios (quedan ${remaining} alojamientos en TripAdvisor)`);
      more.type = "button";
      more.addEventListener("click", () => loadMorePrices(more));
    }
    const note = node("p", "live-note", `«Disponible» significa que al menos una de las agencias que recoge Xotelo a partir de TripAdvisor (Booking, Agoda, Expedia…) ofrece habitación para esas fechas y personas; no garantiza la reserva. La puntuación (sobre 5) y el número de reseñas son los reales de TripAdvisor; si un alojamiento no tiene reseñas, no se muestra puntuación. Tarifa más baja ${perNight}, consultada ahora (${new Date(view.retrieved_utc).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}); puede no incluir impuestos y cambiar al reservar. Cada tarifa es una consulta a un servicio gratuito, por eso se piden por lotes.`);
    // Los que no publican tarifa se resumen en una línea para no alargar la lista. Sin oferta no
    // distingue «completo» de «aún sin precio»: para fechas lejanas suele ser lo segundo.
    const unpriced = filters.maxPrice ? [] : all.filter((hotel) => !hasPrice(hotel) && groupOk(hotel));
    const rest = unpriced.length ? node("p", "lodging-meta unpriced", `Sin oferta para esas fechas: ${unpriced.slice(0, 8).map((hotel) => hotel.name).join(", ")}${unpriced.length > 8 ? ` y ${unpriced.length - 8} más` : ""}.`) : null;
    box.replaceChildren(...[heading, summary, far, list.children.length ? list : null, empty, rest, more, note].filter(Boolean));
  }

  // ---------- Fotos del alojamiento ----------

  function shortDate(day) {
    return day.split("-").reverse().join("/");
  }

  // La foto de TripAdvisor llega a través del servidor local, que la pide al CDN ya redimensionada
  // (300 o 500 px de ancho, de los tamaños que admite).
  function tripadvisorImage(url, width) {
    return `/api/photo?${new URLSearchParams({ url: url.split("?")[0], w: String(width) })}`;
  }

  function photo(src, alt, className = "") {
    const image = node("img", className);
    image.src = src;
    image.alt = alt;
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => {
      const figure = image.closest("figure");
      (figure || image).remove();
    });
    return image;
  }

  function figure(src, alt, href, credit) {
    const item = node("figure", "photo");
    const anchor = link("", href);
    anchor.append(photo(src, alt));
    item.append(anchor, node("figcaption", "", credit));
    return item;
  }

  function plainText(html) {
    return new DOMParser().parseFromString(String(html || ""), "text/html").body.textContent.trim();
  }

  const nameWords = (text) => (text.toLocaleLowerCase("es").normalize("NFD").replace(/[̀-ͯ]/g, "").match(/[a-z0-9]{4,}/g) || [])
    .filter((word) => !["hotel", "hostal", "apartamento", "apartamentos", "suites", "resort", "spain", "espana"].includes(word));

  // Fotos de Wikimedia Commons tomadas a menos de 150 m del alojamiento y cuyo título cita su nombre:
  // las del entorno sin relación con él se descartan. Las palabras de la localidad («Málaga» en
  // «AC Hotel Málaga Palacio») no cuentan: aparecen en casi todas las fotos del lugar.
  async function commonsPhotos(hotel, area) {
    const key = `${hotel.lat.toFixed(5)},${hotel.lon.toFixed(5)}`;
    if (photoCache.has(key)) return photoCache.get(key);
    const params = new URLSearchParams({
      action: "query", format: "json", origin: "*", generator: "geosearch", ggscoord: `${hotel.lat}|${hotel.lon}`,
      ggsradius: String(commonsRadiusM), ggsnamespace: "6", ggslimit: "20", prop: "imageinfo",
      iiprop: "url|mime|extmetadata", iiurlwidth: "360", iiextmetadatafilter: "Artist|LicenseShortName"
    });
    const body = await fetchJson(`${commonsUrl}?${params}`, {}, 15000);
    const placeWords = nameWords(area || "");
    const words = nameWords(hotel.name).filter((word) => !placeWords.includes(word));
    const pages = Object.values((body.query && body.query.pages) || {});
    const photos = pages.map((page) => {
      const info = (page.imageinfo || [])[0] || {};
      const title = (page.title || "").replace(/^File:/, "").replace(/\.[a-z]+$/i, "");
      const meta = info.extmetadata || {};
      return {
        title, thumb: info.thumburl, href: info.descriptionurl, mime: info.mime,
        own: words.some((word) => nameWords(title).includes(word)),
        author: plainText(meta.Artist && meta.Artist.value).slice(0, 60),
        license: plainText(meta.LicenseShortName && meta.LicenseShortName.value)
      };
    }).filter((item) => item.thumb && /^image\/(jpeg|png|webp)$/.test(item.mime || ""))
      .filter((item) => item.own).slice(0, 6);
    photoCache.set(key, photos);
    return photos;
  }

  // Ventana de un alojamiento del mapa: disponibilidad y precio para las fechas elegidas (con el servidor
  // local, buscándolo en TripAdvisor por nombre y posición) y fotos del propio alojamiento: la de
  // TripAdvisor, la que tenga etiquetada en OpenStreetMap o las de Wikimedia Commons que lo citan.
  async function popupDetails(item, location, queryName, stay, container, marker) {
    const area = isReference(location) ? item.city || queryName : location.name;
    const refresh = () => { if (marker.getPopup()) marker.getPopup().update(); };
    const offer = node("div", "popup-offer loading", "Consultando disponibilidad…");
    const strip = node("div", "popup-strip");
    const google = link("Ver fotos en Google Imágenes", `https://www.google.com/search?${new URLSearchParams({ tbm: "isch", q: `${item.name} ${area || ""}`.trim() })}`, "popup-more-photos");
    container.replaceChildren(offer, strip, google);
    const nights = nightsBetween(stay.checkin, stay.checkout);
    const range = `${shortDate(stay.checkin)}–${shortDate(stay.checkout)}`;
    let tripadvisor = null;
    const status = item.name ? await priceServer() : null;
    if (!item.name) {
      offer.remove();
    } else if (!status || !status.prices || !queryName) {
      offer.className = "popup-offer muted";
      // Solo abierta como archivo tiene sentido indicar el lanzador; en la web publicada no hay servidor de precios.
      offer.textContent = status ? "Sin precios en el servidor para esta zona: comprueba la disponibilidad en Booking."
        : window.location.protocol === "file:" ? `Disponibilidad y precio del ${range}: abre la app con «abrir_planificador.bat». Booking ya lleva tus fechas.`
        : `Disponibilidad y precio del ${range}: consúltalos en Booking, que ya lleva tus fechas.`;
    } else {
      const params = new URLSearchParams({
        name: queryName, country: location.country_name || "", lat: location.latitude.toFixed(5), lon: location.longitude.toFixed(5),
        checkin: stay.checkin, checkout: stay.checkout, adults: String(stay.adults), rooms: String(stay.rooms),
        hotel_name: item.name, hotel_lat: item.lat.toFixed(6), hotel_lon: item.lon.toFixed(6)
      });
      try {
        const body = await fetchJson(`/api/hotel?${params}`, {}, 30000);
        if (body.status === "ok") {
          tripadvisor = body.hotel;
          const price = tripadvisor.price;
          const perNight = stay.rooms > 1 ? "por habitación y noche" : "por noche";
          if (tripadvisor.available) {
            offer.className = "popup-offer ok";
            offer.replaceChildren(node("strong", "", `Disponible del ${range}`),
              node("span", "", `${euro.format(price.min)} ${perNight} · ${euro.format(price.total)} en total (${nights} ${nights === 1 ? "noche" : "noches"}) · ${price.provider}`));
          } else {
            offer.className = "popup-offer none";
            offer.replaceChildren(node("strong", "", `Sin oferta del ${range}`),
              node("span", "", price && price.error ? "No se pudo consultar ahora." : "Ninguna agencia publica habitación para esas fechas y personas (puede estar completo o sin abrir aún)."));
          }
        } else {
          offer.className = "popup-offer muted";
          offer.textContent = body.status === "not_found" ? "No figura en TripAdvisor: comprueba la disponibilidad en Booking." : "Sin datos de disponibilidad para esta zona: compruébala en Booking.";
        }
      } catch (error) {
        offer.className = "popup-offer muted";
        offer.textContent = "No se pudo consultar la disponibilidad ahora mismo.";
      }
    }
    const review = reviewText(tripadvisor);
    if (review) offer.append(node("span", "", review));
    const sources = [];
    if (tripadvisor && tripadvisor.image) sources.push({ src: tripadvisorImage(tripadvisor.image, 300), href: tripadvisor.url || tripadvisor.image, title: "Foto de TripAdvisor" });
    if (item.image) sources.push({ src: item.image, href: item.image, title: "Foto etiquetada en OpenStreetMap" });
    if (item.name) {
      try {
        (await commonsPhotos({ lat: item.lat, lon: item.lon, name: item.name }, area)).forEach((picture) => sources.push({
          src: picture.thumb, href: picture.href,
          title: `Wikimedia Commons · ${picture.author || "autor en la ficha"}${picture.license ? ` · ${picture.license}` : ""}`
        }));
      } catch (error) {
        // sin fotos de Commons: queda el enlace a Google Imágenes
      }
    }
    sources.slice(0, 3).forEach((source) => {
      const anchor = link("", source.href);
      anchor.title = source.title;
      anchor.append(photo(source.src, `${item.name || "Alojamiento"}: ${source.title}`));
      strip.append(anchor);
    });
    if (!strip.childElementCount) strip.remove();
    refresh();
  }

  async function renderPhotos(hotel, area, container) {
    const query = `${hotel.name}${area ? ` ${area}` : ""}`;
    const links = node("p", "lodging-actions photo-links");
    links.append(link("Más fotos en Google Imágenes", `https://www.google.com/search?${new URLSearchParams({ tbm: "isch", q: query })}`));
    if (/^https:\/\/www\.tripadvisor\./.test(hotel.url)) links.append(link("Todas las fotos en TripAdvisor", hotel.url));
    const gallery = node("div", "photo-strip");
    if (hotel.image) {
      gallery.append(figure(tripadvisorImage(hotel.image, 500), `Foto de ${hotel.name}`, /^https:\/\/www\.tripadvisor\./.test(hotel.url) ? hotel.url : hotel.image, "Alojamiento · TripAdvisor"));
    }
    const status = node("p", "lodging-meta", "Buscando más fotos del alojamiento en Wikimedia Commons…");
    container.replaceChildren(gallery, status, links);
    try {
      const photos = await commonsPhotos(hotel, area);
      photos.forEach((item) => gallery.append(figure(item.thumb, item.title, item.href,
        `Wikimedia Commons · ${item.author || "autor en la ficha"}${item.license ? ` · ${item.license}` : ""}`)));
      status.textContent = photos.length
        ? "Foto de TripAdvisor y fotos de Wikimedia Commons que citan el alojamiento; pulsa una para ver su autor y licencia."
        : hotel.image ? "Foto de TripAdvisor. Para ver más, usa los enlaces." : "No hay fotos de este alojamiento en TripAdvisor ni en Wikimedia Commons: usa los enlaces.";
    } catch (error) {
      status.textContent = "No se pudieron buscar más fotos ahora mismo; los enlaces muestran más.";
    }
  }

  // ---------- Fechas y personas ----------

  function today() {
    return new Date().toISOString().slice(0, 10);
  }

  function nightsBetween(checkin, checkout) {
    return Math.round((new Date(`${checkout}T00:00:00Z`) - new Date(`${checkin}T00:00:00Z`)) / 86400000);
  }

  // Comprueba el formulario y devuelve la estancia, o un mensaje si no es válida.
  function readStay(values) {
    const { checkin, checkout } = values;
    const adults = Number(values.adults);
    const rooms = Number(values.rooms);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkin || "") || !/^\d{4}-\d{2}-\d{2}$/.test(checkout || "")) return { error: "Indica las fechas de entrada y salida." };
    // El formato no basta: una fecha que el calendario no tiene (2027-13-40, posible
    // desde un enlace) daría noches NaN y rompería el panel. Se exige que el día
    // exista y que al formatearlo vuelva a salir el mismo.
    const realDay = (value) => { const parsed = new Date(`${value}T00:00:00Z`); return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value; };
    if (!realDay(checkin) || !realDay(checkout)) return { error: "Indica las fechas de entrada y salida." };
    if (checkin < today()) return { error: "La fecha de entrada ya ha pasado." };
    const nights = nightsBetween(checkin, checkout);
    if (nights < 1) return { error: "La salida debe ser posterior a la entrada." };
    if (nights > maxNights) return { error: `La estancia puede ser de ${maxNights} noches como máximo.` };
    if (!Number.isInteger(adults) || adults < 1 || adults > maxAdults) return { error: `Indica entre 1 y ${maxAdults} adultos.` };
    if (!Number.isInteger(rooms) || rooms < 1 || rooms > Math.min(maxRooms, adults)) return { error: `Indica entre 1 y ${Math.min(maxRooms, adults)} habitaciones (no más que adultos).` };
    return { stay: { checkin, checkout, adults, rooms } };
  }

  function fillStayForm(stay) {
    const form = byId("stay-form");
    if (!form) return;
    byId("stay-checkin").value = stay.checkin;
    byId("stay-checkout").value = stay.checkout;
    byId("stay-adults").value = String(stay.adults);
    byId("stay-rooms").value = String(stay.rooms);
    byId("stay-checkin").min = today();
    byId("stay-checkout").min = shiftDay(stay.checkin, 1);
    byId("stay-error").hidden = true;
  }

  function subtitle(day, stay) {
    const nights = nightsBetween(stay.checkin, stay.checkout);
    return `Eclipse el ${longDate.format(new Date(`${day}T00:00:00Z`))} (fecha local). Alojamiento del ${longDate.format(new Date(`${stay.checkin}T00:00:00Z`))} al ${longDate.format(new Date(`${stay.checkout}T00:00:00Z`))}: ${nights} ${nights === 1 ? "noche" : "noches"}, ${stay.adults} ${stay.adults === 1 ? "adulto" : "adultos"}.`;
  }

  function bindStayForm() {
    const form = byId("stay-form");
    if (!form || form.dataset.bound) return;
    form.dataset.bound = "1";
    byId("stay-checkin").addEventListener("change", () => {
      const checkin = byId("stay-checkin").value;
      if (!checkin) return;
      byId("stay-checkout").min = shiftDay(checkin, 1);
      // Si la salida queda antes de la nueva entrada, se mantiene el mismo número de noches.
      if (byId("stay-checkout").value <= checkin && current) {
        byId("stay-checkout").value = shiftDay(checkin, Math.max(1, nightsBetween(current.stay.checkin, current.stay.checkout)));
      }
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!current) return;
      const result = readStay({
        checkin: byId("stay-checkin").value, checkout: byId("stay-checkout").value,
        adults: byId("stay-adults").value, rooms: byId("stay-rooms").value
      });
      const error = byId("stay-error");
      error.hidden = !result.error;
      error.textContent = result.error || "";
      if (result.error) return;
      current.stay = result.stay;
      notifyStayChange();
      byId("destination-subtitle").textContent = subtitle(current.day, current.stay);
      lodgingRequest += 1;
      renderLodgings(current.location, current.stay, lodgingRequest);
    });
  }

  // ---------- Panel ----------

  // Avisa de que la estancia vigente ha cambiado, para que app.js la refleje en la URL.
  function notifyStayChange() {
    window.dispatchEvent(new CustomEvent("eclipse-stay-change"));
  }

  // La estancia del panel abierto, para que la URL pueda guardarla; con el panel
  // cerrado no hay estancia que compartir.
  function getStay() {
    return panelOpen && current ? current.stay : null;
  }

  function show(location, event, options) {
    const panel = byId("destination-panel");
    if (!panel || !location) return;
    request += 1;
    lodgingRequest += 1;
    const id = request;
    const peak = new Date(location.peak_time_utc || `${event.event_date}T12:00:00Z`);
    const day = localDay(Number.isNaN(peak.getTime()) ? new Date(`${event.event_date}T12:00:00Z`) : peak, location.timezone);
    // Por defecto, dos noches: la anterior y la del eclipse, válidas para eclipses de día y de noche.
    // Se conservan las personas que ya se hubieran indicado para otro destino.
    const people = current ? { adults: current.stay.adults, rooms: current.stay.rooms } : { adults: 2, rooms: 1 };
    let stay = { checkin: shiftDay(day, -1), checkout: shiftDay(day, 1), ...people };
    // Las fechas que trae el enlace solo se aplican si pasan la misma validación que el
    // formulario (readStay: formato, entrada no pasada, orden y número de noches); si no
    // la pasan, quedan las de por defecto y no se muestra ningún error.
    if (options && options.stayDates) {
      const checked = readStay({ checkin: options.stayDates.checkin, checkout: options.stayDates.checkout, adults: people.adults, rooms: people.rooms });
      if (checked.stay) stay = checked.stay;
    }
    current = { location, day, stay };
    panelOpen = true;
    panel.hidden = false;
    bindStayForm();
    fillStayForm(stay);
    byId("destination-title").textContent = `${location.name || "Zona"}${location.country_name ? ` · ${location.country_name}` : ""}`;
    byId("destination-subtitle").textContent = subtitle(day, stay);
    renderForecast(location, Number.isNaN(peak.getTime()) ? new Date(`${event.event_date}T12:00:00Z`) : peak, id);
    // Si el panel se abre desde un enlace (options.restored), los precios no se
    // consultan solos: la restauración no debe gastar cuota de la API.
    renderLodgings(location, stay, lodgingRequest, Boolean(options && options.restored));
    notifyStayChange();
  }

  function hide() {
    request += 1;
    lodgingRequest += 1;
    panelOpen = false;
    const panel = byId("destination-panel");
    if (panel) panel.hidden = true;
  }

  return { show, hide, readStay, bookingUrl, getStay };
})();
