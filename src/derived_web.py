"""Datos derivados para la web: contactos C1-C4 por zona y franja central por evento.

Todo se calcula con los mismos elementos besselianos NASA y la misma matemática
(``solar_state``) que el pipeline usa para las circunstancias locales publicadas
en el Gold. No se modifica ninguna salida Gold: este módulo solo produce datos
nuevos (ficheros aparte) para la aplicación web.

Contactos solares para un observador:
- C1: comienza el eclipse parcial (separación = radio exterior de la penumbra).
- C2: comienza la fase central, totalidad o anularidad (separación = |radio umbral|).
- C3: termina la fase central.
- C4: termina el eclipse parcial.
En cada contacto se anota la altura y el acimut del Sol. Si el contacto geométrico
ocurre con el Sol bajo el horizonte, se marca con ``below_horizon``: lo visible
desde ahí empieza (o termina) con la salida (o la puesta) del Sol.
"""
from datetime import datetime, timedelta, timezone
import math
import re

from bs4 import BeautifulSoup
import numpy as np

try:
    from .eclipse_locations import parse_besselian, solar_state
except ImportError:  # ejecución como script suelto dentro de src/
    from eclipse_locations import parse_besselian, solar_state


def sun_angles(elements, event, longitude, t):
    """Declinación del Sol y ángulo horario del observador (grados) en el instante t.

    Replica las definiciones de ``solar_state``: t son horas desde t0 (TDT) y el
    ángulo horario se corrige con ΔT como hace la propia ``solar_state``.
    """
    coeff = np.array(elements["coefficients"])
    declination, mu = [float(np.polynomial.polynomial.polyval(t, coeff[:, column])) for column in (2, 5)]
    hour_angle = mu + longitude - event["delta_t_s"] * 360.0 / 86164.0905
    return declination, hour_angle


def sun_azimuth_deg(latitude, declination_deg, hour_angle_deg):
    """Acimut del Sol en grados desde el norte, hacia el este (0=N, 90=E, 180=S)."""
    phi = np.radians(latitude)
    delta = np.radians(declination_deg)
    h = np.radians(hour_angle_deg)
    a = np.arctan2(np.sin(h), np.cos(h) * np.sin(phi) - np.tan(delta) * np.cos(phi))
    return float((np.degrees(a) + 180.0) % 360.0)


def _instant(event, elements, t):
    base = datetime.fromisoformat(event["event_date"]).replace(tzinfo=timezone.utc)
    return base + timedelta(hours=elements["t0_td_hours"] + float(t), seconds=-event["delta_t_s"])


def _state(elements, event, latitude, longitude, elevation, t):
    separation, outer, inner, magnitude, altitude = solar_state(
        elements, event, latitude, longitude, elevation, t)
    declination, hour_angle = sun_angles(elements, event, longitude, t)
    return {"separation": float(separation), "outer": float(outer), "inner": float(inner),
            "altitude": float(altitude),
            "azimuth": sun_azimuth_deg(latitude, declination, hour_angle)}


def _crossing(elements, event, latitude, longitude, elevation, t_from, direction, kind, step, limit_steps=720):
    """Primer instante desde t_from en la dirección dada en que termina la condición.

    kind="external": dentro mientras separación < radio exterior y Sol visible.
    kind="internal": dentro mientras separación < |radio umbral| y Sol visible.
    Devuelve (t_contacto, estado) o None si no hay cruce dentro de la ventana ±3 h.
    """
    def inside(t):
        state = _state(elements, event, latitude, longitude, elevation, t)
        radius = state["outer"] if kind == "external" else abs(state["inner"])
        return state["separation"] < radius and state["altitude"] > 0, state

    ok, _ = inside(t_from)
    if not ok:
        return None
    inside_t, outside_t = t_from, t_from
    for _ in range(limit_steps):
        outside_t += direction * step
        if not -3.0 <= outside_t <= 3.0:
            return None
        ok, _ = inside(outside_t)
        if not ok:
            break
        inside_t = outside_t
    else:
        return None
    for _ in range(40):
        midpoint = (inside_t + outside_t) / 2
        ok, _ = inside(midpoint)
        if ok:
            inside_t = midpoint
        else:
            outside_t = midpoint
    t_contact = (inside_t + outside_t) / 2
    return t_contact, _state(elements, event, latitude, longitude, elevation, t_contact)


def _contact_entry(event, elements, t, state):
    entry = {"time_utc": _instant(event, elements, t).isoformat(),
             "sun_altitude_deg": round(state["altitude"], 1),
             "sun_azimuth_deg": round(state["azimuth"], 1)}
    if state["altitude"] <= 0.05:
        entry["below_horizon"] = True
    return entry


def solar_contacts(elements, event, latitude, longitude, elevation=0.0):
    """Contactos C1-C4 y máximo local de un eclipse solar para un observador.

    Devuelve None si el eclipse no es visible (Sol sobre el horizonte y magnitud
    positiva en el máximo), como ``solar_circumstances``. Las claves c2/c3 solo
    existen si hay fase central en ese lugar.
    """
    grid = np.linspace(-3, 3, 241)
    state = solar_state(elements, event, latitude, longitude, elevation, grid)
    visible_magnitude = np.where(state[4] > 0, state[3], -np.inf)
    index = int(np.argmax(visible_magnitude))
    if visible_magnitude[index] <= 0:
        return None
    low, high = grid[max(0, index - 1)], grid[min(len(grid) - 1, index + 1)]
    for _ in range(30):
        left, right = low + (high - low) / 3, high - (high - low) / 3
        ls = solar_state(elements, event, latitude, longitude, elevation, left)
        rs = solar_state(elements, event, latitude, longitude, elevation, right)
        lv, rv = (ls[3] if ls[4] > 0 else -np.inf), (rs[3] if rs[4] > 0 else -np.inf)
        if lv < rv:
            low = left
        else:
            high = right
    t_max = (low + high) / 2
    max_state = _state(elements, event, latitude, longitude, elevation, t_max)
    if max_state["altitude"] <= 0:
        return None
    result = {"maximum": _contact_entry(event, elements, t_max, max_state),
              "central": max_state["separation"] < abs(max_state["inner"])}
    first = _crossing(elements, event, latitude, longitude, elevation, t_max, -1, "external", 1 / 60)
    last = _crossing(elements, event, latitude, longitude, elevation, t_max, 1, "external", 1 / 60)
    if first:
        result["c1"] = _contact_entry(event, elements, first[0], first[1])
    if last:
        result["c4"] = _contact_entry(event, elements, last[0], last[1])
    if result["central"]:
        start = _crossing(elements, event, latitude, longitude, elevation, t_max, -1, "internal", 1 / 600)
        end = _crossing(elements, event, latitude, longitude, elevation, t_max, 1, "internal", 1 / 600)
        if start:
            result["c2"] = _contact_entry(event, elements, start[0], start[1])
        if end:
            result["c3"] = _contact_entry(event, elements, end[0], end[1])
    return result


_COORD_TOKEN = re.compile(r"\d{1,2}\s+\d{1,2}(?:\.\d+)?[NS]\s+\d{1,3}\s+\d{1,2}(?:\.\d+)?[EW]")
_COORD_PARTS = re.compile(r"(\d{1,2})\s+(\d{1,2}(?:\.\d+)?)([NS])\s+(\d{1,3})\s+(\d{1,2}(?:\.\d+)?)([EW])")
_ROW_LABEL = re.compile(r"^\s*(Limits|\d{2}:\d{2})\s+")
_RATIO = re.compile(r"\b[01]\.\d{3}\b")


def _coordinate(token):
    lat_d, lat_m, ns, lon_d, lon_m, ew = _COORD_PARTS.match(token).groups()
    latitude = (float(lat_d) + float(lat_m) / 60) * (-1 if ns == "S" else 1)
    longitude = (float(lon_d) + float(lon_m) / 60) * (-1 if ew == "W" else 1)
    return [round(longitude, 3), round(latitude, 3)]


def noaa_sun_altitude(latitude_deg, longitude_deg, moment):
    """Altitud geométrica del Sol con el algoritmo solar de la NOAA
    (hoja «Solar Calculations» de la NOAA: serie de Fourier de la declinación y
    la ecuación del tiempo). Precisión típica ~0,01–0,3° frente a las efemérides
    de Bessel del proyecto (comprobado en el generador: peor caso 0,31°)."""
    day_of_year = moment.timetuple().tm_yday
    hour = moment.hour + moment.minute / 60 + moment.second / 3600
    gamma = 2 * math.pi / 365 * (day_of_year - 1 + (hour - 12) / 24)
    eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(gamma) - 0.032077 * math.sin(gamma)
                       - 0.014615 * math.cos(2 * gamma) - 0.040849 * math.sin(2 * gamma))
    decl = (0.006918 - 0.399912 * math.cos(gamma) + 0.070257 * math.sin(gamma)
            - 0.006758 * math.cos(2 * gamma) + 0.000907 * math.sin(2 * gamma)
            - 0.002697 * math.cos(3 * gamma) + 0.00148 * math.sin(3 * gamma))
    true_solar_time = (hour * 60 + eqtime + 4 * longitude_deg) % 1440
    hour_angle = true_solar_time / 4 - 180
    if hour_angle < -180:
        hour_angle += 360
    phi = math.radians(latitude_deg)
    cos_zenith = (math.sin(phi) * math.sin(decl)
                  + math.cos(phi) * math.cos(decl) * math.cos(math.radians(hour_angle)))
    return 90 - math.degrees(math.acos(max(-1.0, min(1.0, cos_zenith))))


def _altitude_crossing(latitude, longitude, start, end, rising):
    lo, hi = start, end
    for _ in range(40):
        mid = lo + (hi - lo) / 2
        if (noaa_sun_altitude(latitude, longitude, mid) > 0) == rising:
            hi = mid
        else:
            lo = mid
    return lo + (hi - lo) / 2


def sun_events_around(latitude, longitude, peak):
    """(salida, puesta) del Sol que abrazan el instante dado, buscándolas hacia
    atrás y hacia delante en pasos de 10 min hasta 25 h. Un lado es None cuando
    no hay cruce del horizonte en esa ventana (día o noche polar)."""
    def search(direction):
        step = timedelta(minutes=10)
        moment = peak
        altitude_here = noaa_sun_altitude(latitude, longitude, moment)
        for _ in range(150):
            following = moment + direction * step
            altitude_next = noaa_sun_altitude(latitude, longitude, following)
            if direction > 0 and altitude_here > 0 >= altitude_next:
                return _altitude_crossing(latitude, longitude, moment, following, rising=False)
            if direction < 0 and altitude_next <= 0 < altitude_here:
                return _altitude_crossing(latitude, longitude, following, moment, rising=True)
            moment, altitude_here = following, altitude_next
        return None
    return search(-1), search(1)


def parse_path_rows(path_html):
    """Filas completas de la tabla NASA: horarias y las dos filas «Limits» de los extremos.

    ``parse_path`` descarta las filas sin línea central o sin duración; para dibujar
    la franja hacen falta también los extremos (donde la sombra entra y sale) y los
    límites presentes en las filas en que falta el opuesto (marcado «-»).
    Cada fila: {"terminal": bool, "north": [lon, lat] | None, "south": ..., "center": ...}.
    """
    soup = BeautifulSoup(path_html, "html.parser")
    rows = []
    for block in soup.find_all("pre"):
        for line in block.get_text().splitlines():
            label = _ROW_LABEL.match(line)
            if not label:
                continue
            rest = line[label.end():]
            ratio = _RATIO.search(rest)
            region = rest[:ratio.start()] if ratio else rest
            tokens = []
            for match in re.finditer(r"(" + _COORD_TOKEN.pattern + r")|(-)", region):
                tokens.append(match.group(1) if match.group(1) else None)
            slots, index = [], 0
            while index < len(tokens) and len(slots) < 3:
                if tokens[index] is None:
                    slots.append(None)
                    index += 2  # un límite ausente ocupa dos guiones (latitud y longitud)
                else:
                    slots.append(_coordinate(tokens[index]))
                    index += 1
            if len(slots) == 3:
                rows.append({"terminal": label.group(1) == "Limits",
                             "north": slots[0], "south": slots[1], "center": slots[2]})
    if len(rows) < 5:
        raise ValueError("La tabla NASA no trae filas suficientes para dibujar la franja.")
    return rows


def _unwrap(points):
    """Longitudes continuas: sin saltos de ±360 al cruzar el antimeridiano."""
    result = [list(points[0])]
    for point in points[1:]:
        lon = point[0]
        previous = result[-1][0]
        while lon - previous > 180:
            lon -= 360
        while lon - previous < -180:
            lon += 360
        result.append([lon, point[1]])
    return result


def _clip_lon(ring, bound, keep_below):
    """Recorte de Sutherland-Hodgman contra un semieje vertical de longitud."""
    def inside(point):
        return point[0] <= bound if keep_below else point[0] >= bound

    def crossing(a, b):
        t = (bound - a[0]) / (b[0] - a[0])
        return [bound, a[1] + t * (b[1] - a[1])]

    output = []
    for a, b in zip(ring, ring[1:]):
        if inside(b):
            if not inside(a):
                output.append(crossing(a, b))
            output.append(list(b))
        elif inside(a):
            output.append(crossing(a, b))
    return output


def _split_ring(ring):
    """Parte un anillo con longitudes continuas en anillos dentro de [-180, 180]."""
    pieces = []
    for shift in (0, -360, 360):
        moved = [[lon + shift, lat] for lon, lat in ring]
        clipped = _clip_lon(_clip_lon(moved, 180, True), -180, False)
        if len(clipped) >= 3:
            if clipped[0] != clipped[-1]:
                clipped.append(list(clipped[0]))
            pieces.append(clipped)
    return pieces


def _split_line(points):
    """Parte una polilínea con longitudes continuas en tramos dentro de [-180, 180]."""
    segments, current = [], []
    for point in points:
        lon, lat = point
        for shift in (0, -360, 360):
            moved = lon + shift
            if -180 <= moved <= 180:
                if current and abs(current[-1][0] - moved) > 180:
                    segments.append(current)
                    current = []
                current.append([moved, lat])
                break
    if len(current) >= 2:
        segments.append(current)
    return segments


def band_polygon(path_html):
    """Franja central desde la tabla de trayectoria publicada por la NASA.

    Devuelve {"polygons": [anillo, ...], "center": [tramo, ...]} con coordenadas
    [lon, lat] dentro de [-180, 180] (la franja puede partirse en el antimeridiano),
    y "ring" con las longitudes continuas para comprobaciones geométricas.
    El anillo sigue el límite norte en orden cronológico, cierra por el extremo
    final (fila «Limits»), vuelve por el límite sur y cierra por el extremo inicial.
    """
    rows = parse_path_rows(path_html)
    north = [row["north"] for row in rows if row["north"]]
    south = [row["south"] for row in rows if row["south"]]
    center = [row["center"] for row in rows if row["center"]]
    if len(north) < 3 or len(south) < 3 or len(center) < 3:
        raise ValueError("La tabla NASA no trae límites suficientes para dibujar la franja.")
    start, end = rows[0], rows[-1]
    ring = _unwrap(north + [end["center"]] + south[::-1] + [start["center"]])
    if ring[0] != ring[-1]:
        ring.append(list(ring[0]))
    # Tramos de cierre en los extremos (filas «Limits»): son la única interpolación
    # del anillo; las cadenas de límites tabulados son el dato publicado por la NASA.
    n_north = len(north)
    caps = [[ring[n_north - 1], ring[n_north]], [ring[n_north], ring[n_north + 1]],
            [ring[-3], ring[-2]], [ring[-2], ring[-1]]]
    return {"polygons": _split_ring(ring), "center": _split_line(_unwrap(center)),
            "ring": ring, "caps": caps}
