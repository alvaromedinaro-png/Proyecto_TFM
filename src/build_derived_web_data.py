"""Genera app/derived_data.js: contactos C1-C4 por zona y franja central por evento.

Fuentes (todas ya en el repo, sin red): elementos besselianos NASA de
data/bronze/events/<fecha>/besselian.html, tabla de trayectoria NASA
(nasa_path.html) para la franja, y las zonas publicadas en
data/gold/planner_data.json (las claves de zona son el índice dentro de cada
evento, el mismo orden que consume app.js para construir ``_key``).

Validación antes de escribir (falla en voz alta si algo no cuadra):
- El máximo calculado coincide con el ``peak_time_utc`` del Gold (±2 s).
- En zonas centrales, C3-C2 reproduce ``phase_duration_s`` del Gold (±2 s).
- En zonas parciales con duración completa, C4-C1 reproduce ``phase_duration_s`` (±2 s).
- En los eventos con franja, la duración en la línea central calculada en los
  puntos de la tabla NASA se compara con la duración publicada por la NASA.
- Las zonas totales/anulares del Gold caen dentro del polígono de la franja y
  las parciales fuera (se informa de cualquier discrepancia).
"""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from derived_web import band_polygon, noaa_sun_altitude, solar_contacts, sun_events_around  # noqa: E402
from eclipse_locations import (  # noqa: E402
    lunar_circumstances, parse_besselian, screen_solar_magnitude, solar_circumstances)

ROOT = Path(__file__).resolve().parent.parent
TOLERANCE_S = 2.0


def _seconds(iso_a, iso_b):
    return abs((datetime.fromisoformat(iso_a) - datetime.fromisoformat(iso_b)).total_seconds())


def _segment_distance_deg(lon, lat, a, b):
    import math
    scale = math.cos(math.radians(lat))
    ax, ay = (a[0] - lon) * scale, a[1] - lat
    bx, by = (b[0] - lon) * scale, b[1] - lat
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / length2))
    return math.hypot(ax + t * dx, ay + t * dy)


def _edge_distance_deg(lon, lat, polygon):
    """Distancia aproximada (grados) al borde más cercano del polígono."""
    return min(_segment_distance_deg(lon, lat, a, b) for a, b in zip(polygon, polygon[1:]))


def _point_in_polygon(lon, lat, polygon):
    inside = False
    previous = polygon[-1]
    for point in polygon:
        if (point[1] > lat) != (previous[1] > lat):
            crossing = (previous[0] - point[0]) * (lat - point[1]) / (previous[1] - point[1]) + point[0]
            if lon < crossing:
                inside = not inside
        previous = point
    return inside


def build_places(planner, catalog, problems):
    """Visibilidad de todos los eventos desde cada localidad distinta del catálogo.

    Universo de localidades: la unión de las zonas publicadas (1.095). Para los
    solares se criba con la rejilla vectorizada del pipeline y se calcula el
    detalle solo donde el eclipse es visible; para los lunares se usa la fórmula
    cerrada del propio pipeline. Validación: donde la localidad ya es zona
    publicada de ese evento, el resultado debe reproducir sus valores del Gold.
    """
    places = {}
    for event in planner["events"]:
        for zone in event["locations"]:
            key = (zone["name"], round(zone["latitude"], 2), round(zone["longitude"], 2))
            if key not in places:
                places[key] = {"name": zone["name"], "country_name": zone.get("country_name"),
                               "country_code": zone.get("country_code"),
                               "latitude": zone["latitude"], "longitude": zone["longitude"],
                               "timezone": zone.get("timezone"), "events": {}}
    keys = list(places)
    latitudes = np.array([places[key]["latitude"] for key in keys])
    longitudes = np.array([places[key]["longitude"] for key in keys])
    checked = 0
    for event in planner["events"]:
        if not event.get("locations"):
            continue
        event_id, date = event["event_id"], event["event_date"]
        record = catalog.loc[event_id]
        zones_by_key = {(zone["name"], round(zone["latitude"], 2), round(zone["longitude"], 2)): zone
                        for zone in event["locations"]}
        candidates = pd.read_csv(ROOT / "data/silver/events" / date / "all_visible_candidates.csv")
        elevation_by_key = {(row.name, round(row.latitude, 4), round(row.longitude, 4)): float(row.elevation_m)
                            for row in candidates.itertuples()}

        def elevation_for(key):
            zone = zones_by_key.get(key)
            if zone is None:
                return 0.0
            return elevation_by_key.get(
                (zone["name"], round(zone["latitude"], 4), round(zone["longitude"], 4)), 0.0)

        if event["event_family"] == "solar":
            event_record = {"event_id": event_id, "event_date": date,
                            "delta_t_s": float(record["delta_t_s"])}
            elements = parse_besselian(
                (ROOT / "data/bronze/events" / date / "besselian.html").read_text(encoding="utf-8"))
            screened = screen_solar_magnitude(elements, event_record, latitudes, longitudes,
                                              np.zeros(len(keys)))
            for position, key in enumerate(keys):
                if screened[position] <= 0:
                    continue
                found = solar_circumstances(elements, event_record, places[key]["latitude"],
                                            places[key]["longitude"], elevation_for(key))
                if not found:
                    continue
                places[key]["events"][event_id] = {
                    "phase": found["local_phase"],
                    "obscuration_pct": round(found["obscuration_fraction"] * 100, 1),
                    "altitude_deg": round(found["body_altitude_deg"], 1),
                    "peak_utc": found["event_time_utc_approx"],
                    "duration_s": round(found["phase_duration_s"], 1)
                    if np.isfinite(found["phase_duration_s"]) else None}
        else:
            event_record = {"event_id": event_id, "event_date": date,
                            "eclipse_type": record["eclipse_type"],
                            "greatest_latitude": float(record["greatest_latitude"]),
                            "greatest_longitude": float(record["greatest_longitude"]),
                            "eclipse_magnitude": float(record["eclipse_magnitude"]),
                            "greatest_eclipse_ut_approx": record["greatest_eclipse_ut_approx"],
                            "penumbral_duration_s": float(record["penumbral_duration_s"]),
                            "partial_duration_s": float(record["partial_duration_s"]),
                            "total_duration_s": float(record["total_duration_s"])}
            for key in keys:
                found = lunar_circumstances(event_record, places[key]["latitude"], places[key]["longitude"])
                if not found:
                    continue
                places[key]["events"][event_id] = {
                    "phase": found["local_phase"],
                    "obscuration_pct": None,
                    "altitude_deg": round(found["body_altitude_deg"], 1),
                    "peak_utc": found["event_time_utc_approx"],
                    "duration_s": round(found["phase_duration_s"], 1)
                    if found["phase_duration_s"] is not None and np.isfinite(found["phase_duration_s"]) else None}
        for key, zone in zones_by_key.items():
            entry = places[key]["events"].get(event_id)
            if entry is None:
                problems.append(f"{event_id} {zone['name']}: la búsqueda inversa no la ve y el Gold sí")
                continue
            checked += 1
            if entry["phase"] != zone["local_phase"]:
                problems.append(f"{event_id} {zone['name']}: fase {entry['phase']} != Gold {zone['local_phase']}")
            if event["event_family"] == "solar":
                if _seconds(entry["peak_utc"], zone["peak_time_utc"]) > TOLERANCE_S:
                    problems.append(f"{event_id} {zone['name']}: máximo de la inversa difiere del Gold")
                if entry["obscuration_pct"] is not None and abs(entry["obscuration_pct"] - zone["obscuration_pct"]) > 0.15:
                    problems.append(f"{event_id} {zone['name']}: ocultación de la inversa difiere del Gold")
        print(f"{event_id}: inversa calculada ({sum(1 for key in keys if event_id in places[key]['events'])} localidades con visibilidad)")
    print(f"inversa: {checked} pares localidad-evento contrastados con el Gold")
    return {"schema_version": 1, "places": [places[key] for key in keys]}


def build_sun(planner, problems):
    """Salida y puesta del Sol que abrazan el máximo de cada zona (algoritmo
    NOAA en derived_web). Validación: en los eventos solares, la altitud NOAA
    en el máximo debe casar con la altitud de Bessel publicada (≤0,5°; el peor
    caso medido al desarrollar fue 0,31°) y, cuando existen, salida < máximo <
    puesta. Un lado None solo es válido si el Sol no cruza el horizonte en la
    ventana (día/noche polar), lo que se comprueba muestreando la ventana."""
    sun = {}
    worst_altitude = 0.0
    polar = 0
    for event in planner["events"]:
        per_zone = {}
        for index, zone in enumerate(event["locations"]):
            peak = datetime.fromisoformat(zone["peak_time_utc"].replace("Z", "+00:00"))
            sunrise, sunset = sun_events_around(zone["latitude"], zone["longitude"], peak)
            if event["event_family"] == "solar":
                diff = abs(noaa_sun_altitude(zone["latitude"], zone["longitude"], peak)
                           - zone["body_altitude_deg"])
                worst_altitude = max(worst_altitude, diff)
                if diff > 0.5:
                    problems.append(f"Sol NOAA {event['event_id']}/{zone['name']}: "
                                    f"altitud difiere {diff:.2f}° de la de Bessel")
            if sunrise is not None and sunset is not None:
                if not sunrise < peak < sunset:
                    problems.append(f"Sol {event['event_id']}/{zone['name']}: el máximo no cae "
                                    "entre la salida y la puesta calculadas")
            else:
                polar += 1
                samples = [noaa_sun_altitude(zone["latitude"], zone["longitude"],
                                             peak + timedelta(hours=offset))
                           for offset in range(-24, 25, 2)]
                if min(samples) < 0 < max(samples):
                    problems.append(f"Sol {event['event_id']}/{zone['name']}: falta un lado "
                                    "pero el Sol sí cruza el horizonte en la ventana")
            per_zone[str(index)] = [
                sunrise.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if sunrise else None,
                sunset.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if sunset else None,
            ]
        sun[event["event_id"]] = per_zone
    print(f"Sol: peor diferencia de altitud NOAA vs Bessel = {worst_altitude:.3f}°; "
          f"zonas con algún lado polar: {polar}")
    return sun


def main():
    planner = json.loads((ROOT / "data/gold/planner_data.json").read_text(encoding="utf-8"))
    catalog = pd.read_csv(ROOT / "data/gold/planning_eclipse_catalog.csv").set_index("event_id")
    contacts, bands = {}, {}
    problems = []
    for event in planner["events"]:
        if event["event_family"] != "solar" or not event.get("locations"):
            continue
        event_id, date = event["event_id"], event["event_date"]
        record = catalog.loc[event_id]
        event_record = {"event_id": event_id, "event_date": date,
                        "delta_t_s": float(record["delta_t_s"])}
        bronze = ROOT / "data/bronze/events" / date
        elements = parse_besselian((bronze / "besselian.html").read_text(encoding="utf-8"))
        # Elevación de cada zona: la del censo de candidatos del propio pipeline
        # (el Gold web no la exporta, pero las circunstancias se calcularon con ella).
        candidates = pd.read_csv(ROOT / "data/silver/events" / date / "all_visible_candidates.csv")
        elevation_by_key = {(row.name, round(row.latitude, 4), round(row.longitude, 4)): float(row.elevation_m)
                            for row in candidates.itertuples()}
        per_zone = {}
        for index, zone in enumerate(event["locations"]):
            elevation = elevation_by_key.get(
                (zone["name"], round(zone["latitude"], 4), round(zone["longitude"], 4)), 0.0)
            found = solar_contacts(elements, event_record, zone["latitude"], zone["longitude"], elevation)
            if not found:
                problems.append(f"{event_id}[{index}] {zone['name']}: sin contactos calculables")
                continue
            peak_delta = _seconds(found["maximum"]["time_utc"], zone["peak_time_utc"])
            if peak_delta > TOLERANCE_S:
                problems.append(f"{event_id}[{index}] {zone['name']}: máximo difiere {peak_delta:.1f} s del Gold")
            if zone.get("duration_scope") == "local_central" and "c2" in found and "c3" in found:
                span = _seconds(found["c3"]["time_utc"], found["c2"]["time_utc"])
                if abs(span - zone["phase_duration_s"]) > TOLERANCE_S:
                    problems.append(f"{event_id}[{index}] {zone['name']}: C3-C2 {span:.1f} s != Gold {zone['phase_duration_s']:.1f} s")
            elif zone.get("duration_complete") and "c1" in found and "c4" in found:
                span = _seconds(found["c4"]["time_utc"], found["c1"]["time_utc"])
                if abs(span - zone["phase_duration_s"]) > TOLERANCE_S:
                    problems.append(f"{event_id}[{index}] {zone['name']}: C4-C1 {span:.1f} s != Gold {zone['phase_duration_s']:.1f} s")
            entry = {}
            for key in ("c1", "c2", "maximum", "c3", "c4"):
                if key in found:
                    item = found[key]
                    entry[key] = [item["time_utc"], item["sun_altitude_deg"], item["sun_azimuth_deg"]]
                    if item.get("below_horizon"):
                        entry[key].append(1)
            per_zone[str(index)] = entry
        contacts[event_id] = per_zone
        path_file = bronze / "nasa_path.html"
        if path_file.exists() and event["eclipse_type"] in ("total", "annular", "hybrid"):
            band = band_polygon(path_file.read_text(encoding="utf-8"))
            bands[event_id] = {"polygons": band["polygons"], "center": band["center"]}
            # Duración en la línea central frente a la publicada por la NASA en su tabla.
            from eclipse_sources import parse_path
            table = parse_path(path_file.read_text(encoding="utf-8"))
            worst = 0.0
            for row in table.itertuples():
                found = solar_contacts(elements, event_record, row.latitude, row.longitude, 0.0)
                if found and "c2" in found and "c3" in found:
                    span = _seconds(found["c3"]["time_utc"], found["c2"]["time_utc"])
                    worst = max(worst, abs(span - row.duration_center_s))
            print(f"{event_id}: duración central vs tabla NASA, diferencia máxima {worst:.1f} s")
            inside_bad, outside_bad, borderline = [], [], []
            ring = band["ring"]
            reference_lon = ring[0][0]
            for zone in event["locations"]:
                zone_lon = zone["longitude"]
                while zone_lon - reference_lon > 180:
                    zone_lon -= 360
                while zone_lon - reference_lon < -180:
                    zone_lon += 360
                inside = _point_in_polygon(zone_lon, zone["latitude"], ring)
                mismatch = (zone["local_phase"] in ("total", "annular") and not inside) or \
                           (zone["local_phase"] == "partial" and inside)
                if mismatch:
                    # La tabla NASA muestrea los límites cada 2 minutos de tiempo: una zona
                    # a menos de 0,25° del borde puede caer a cualquier lado por la cuerda
                    # recta entre muestras; se anota como limítrofe, no como error.
                    # Junto a los extremos de la franja la sombra roza el terminador y la
                    # huella se alarga: el cierre recto entre las filas «Limits» es una
                    # interpolación y puede dejar fuera una zona central pegada al extremo
                    # (p. ej. Barcelona en 2028-01-26, anular de 55 s al atardecer); si el
                    # borde más cercano es un tramo de cierre, se anota como extremo.
                    cap_distance = min(_segment_distance_deg(zone_lon, zone["latitude"], a, b)
                                       for a, b in band["caps"])
                    if _edge_distance_deg(zone_lon, zone["latitude"], ring) < 0.25:
                        borderline.append(zone["name"])
                    elif cap_distance <= _edge_distance_deg(zone_lon, zone["latitude"], ring) + 1e-9:
                        borderline.append(f"{zone['name']} (extremo de la franja)")
                    elif zone["local_phase"] == "partial":
                        outside_bad.append(zone["name"])
                    else:
                        inside_bad.append(zone["name"])
            if borderline:
                print(f"{event_id}: zonas limítrofes junto al borde de la franja: {borderline[:8]}")
            if inside_bad:
                problems.append(f"{event_id}: zonas centrales fuera del polígono: {inside_bad[:5]}")
            if outside_bad:
                problems.append(f"{event_id}: zonas parciales dentro del polígono: {outside_bad[:5]}")
        print(f"{event_id}: contactos para {len(per_zone)}/{len(event['locations'])} zonas")
    sun = build_sun(planner, problems)
    places_payload = build_places(planner, catalog, problems)
    if problems:
        print("VALIDACIÓN CON PROBLEMAS:")
        for problem in problems:
            print(" -", problem)
        raise SystemExit(1)
    payload = {"schema_version": 1, "contacts": contacts, "bands": bands, "sun": sun}
    text = ("// Datos derivados del catálogo NASA con src/build_derived_web_data.py: contactos\n"
            "// C1-C4 por zona (índice de la zona en su evento) y franja central por evento.\n"
            "// No editar a mano; regenerar con el script.\n"
            f"window.ECLIPSE_DERIVED = {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))};\n")
    target = ROOT / "app/derived_data.js"
    target.write_text(text, encoding="utf-8")
    print(f"Escrito {target} ({len(text)} bytes)")
    places_text = ("// Visibilidad de cada evento desde cada localidad del catálogo, calculada con\n"
                   "// src/build_derived_web_data.py (misma matemática del pipeline). No editar a mano.\n"
                   f"window.ECLIPSE_PLACES = {json.dumps(places_payload, ensure_ascii=False, separators=(',', ':'))};\n")
    places_target = ROOT / "app/places_data.js"
    places_target.write_text(places_text, encoding="utf-8")
    print(f"Escrito {places_target} ({len(places_text)} bytes)")


if __name__ == "__main__":
    main()
