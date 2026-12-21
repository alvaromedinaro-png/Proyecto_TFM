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
from datetime import datetime
from pathlib import Path
import sys

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from derived_web import band_polygon, solar_contacts  # noqa: E402
from eclipse_locations import parse_besselian  # noqa: E402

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
    if problems:
        print("VALIDACIÓN CON PROBLEMAS:")
        for problem in problems:
            print(" -", problem)
        raise SystemExit(1)
    payload = {"schema_version": 1, "contacts": contacts, "bands": bands}
    text = ("// Datos derivados del catálogo NASA con src/build_derived_web_data.py: contactos\n"
            "// C1-C4 por zona (índice de la zona en su evento) y franja central por evento.\n"
            "// No editar a mano; regenerar con el script.\n"
            f"window.ECLIPSE_DERIVED = {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))};\n")
    target = ROOT / "app/derived_data.js"
    target.write_text(text, encoding="utf-8")
    print(f"Escrito {target} ({len(text)} bytes)")


if __name__ == "__main__":
    main()
