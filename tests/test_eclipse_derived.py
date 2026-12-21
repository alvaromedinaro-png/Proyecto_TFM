"""Contactos C1-C4 y franja central: datos derivados para la web (pieza 1 de la hoja de ruta).

Las referencias son las del propio repo: las circunstancias del Gold (calculadas
por el pipeline con la elevación real de cada zona) y la tabla de trayectoria
publicada por la NASA en data/bronze.
"""
from datetime import datetime
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from derived_web import (band_polygon, noaa_sun_altitude, parse_path_rows,  # noqa: E402
                         solar_contacts, sun_azimuth_deg, sun_events_around)
from eclipse_locations import parse_besselian  # noqa: E402
from eclipse_sources import parse_path  # noqa: E402
import pandas as pd  # noqa: E402


def _event_record(event_id):
    catalog = pd.read_csv(ROOT / "data/gold/planning_eclipse_catalog.csv").set_index("event_id")
    record = catalog.loc[event_id]
    return {"event_id": event_id, "event_date": str(record["event_date"])[:10],
            "delta_t_s": float(record["delta_t_s"])}


def _zone(event_id, name):
    planner = json.loads((ROOT / "data/gold/planner_data.json").read_text(encoding="utf-8"))
    event = next(item for item in planner["events"] if item["event_id"] == event_id)
    return next(zone for zone in event["locations"] if zone["name"] == name)


def _elevation(event_date, zone):
    candidates = pd.read_csv(ROOT / "data/silver/events" / event_date / "all_visible_candidates.csv")
    match = candidates[(candidates.name == zone["name"])
                       & (candidates.latitude.round(4) == round(zone["latitude"], 4))
                       & (candidates.longitude.round(4) == round(zone["longitude"], 4))]
    return float(match.iloc[0].elevation_m) if len(match) else 0.0


def _seconds(a, b):
    return abs((datetime.fromisoformat(a) - datetime.fromisoformat(b)).total_seconds())


class SunAzimuthTest(unittest.TestCase):
    def test_noon_points_south_and_morning_east(self):
        self.assertAlmostEqual(sun_azimuth_deg(40.0, 0.0, 0.0), 180.0, places=6)
        self.assertAlmostEqual(sun_azimuth_deg(40.0, 0.0, -90.0), 90.0, places=6)
        self.assertAlmostEqual(sun_azimuth_deg(40.0, 0.0, 90.0), 270.0, places=6)


class SolarContactsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.event = _event_record("NASA-SE-09568")
        cls.elements = parse_besselian(
            (ROOT / "data/bronze/events/2027-08-02/besselian.html").read_text(encoding="utf-8"))

    def _contacts(self, name):
        zone = _zone("NASA-SE-09568", name)
        found = solar_contacts(self.elements, self.event, zone["latitude"], zone["longitude"],
                               _elevation("2027-08-02", zone))
        return zone, found

    def test_central_zone_contacts_reproduce_gold(self):
        zone, found = self._contacts("Cadiz")
        self.assertIsNotNone(found)
        for key in ("c1", "c2", "maximum", "c3", "c4"):
            self.assertIn(key, found)
        self.assertLessEqual(_seconds(found["maximum"]["time_utc"], zone["peak_time_utc"]), 2.0)
        self.assertLessEqual(abs(_seconds(found["c3"]["time_utc"], found["c2"]["time_utc"])
                                 - zone["phase_duration_s"]), 2.0)
        order = [found[key]["time_utc"] for key in ("c1", "c2", "maximum", "c3", "c4")]
        self.assertEqual(order, sorted(order))

    def test_partial_zone_has_only_external_contacts(self):
        zone, found = self._contacts("Madrid, SPAIN")
        self.assertIsNotNone(found)
        self.assertNotIn("c2", found)
        self.assertNotIn("c3", found)
        if zone.get("duration_complete"):
            self.assertLessEqual(abs(_seconds(found["c4"]["time_utc"], found["c1"]["time_utc"])
                                     - zone["phase_duration_s"]), 2.0)


class BandPolygonTest(unittest.TestCase):
    def _band(self, fecha):
        return band_polygon((ROOT / "data/bronze/events" / fecha / "nasa_path.html").read_text(encoding="utf-8"))

    @staticmethod
    def _inside(lon, lat, ring):
        inside = False
        previous = ring[-1]
        for point in ring:
            if (point[1] > lat) != (previous[1] > lat):
                crossing = (previous[0] - point[0]) * (lat - point[1]) / (previous[1] - point[1]) + point[0]
                if lon < crossing:
                    inside = not inside
            previous = point
        return inside

    def test_rows_include_terminal_limits(self):
        html = (ROOT / "data/bronze/events/2027-08-02/nasa_path.html").read_text(encoding="utf-8")
        rows = parse_path_rows(html)
        self.assertTrue(rows[0]["terminal"])
        self.assertTrue(rows[-1]["terminal"])
        self.assertGreater(len(rows), len(parse_path(html)))

    def test_band_contains_total_zone_and_excludes_partial(self):
        band = self._band("2027-08-02")
        cadiz = _zone("NASA-SE-09568", "Cadiz")
        madrid = _zone("NASA-SE-09568", "Madrid, SPAIN")
        self.assertTrue(self._inside(cadiz["longitude"], cadiz["latitude"], band["ring"]))
        self.assertFalse(self._inside(madrid["longitude"], madrid["latitude"], band["ring"]))
        for polygon in band["polygons"]:
            for lon, lat in polygon:
                self.assertTrue(-180 <= lon <= 180)
                self.assertTrue(-90 <= lat <= 90)

    def test_antimeridian_band_is_split_and_contains_sydney(self):
        band = self._band("2028-07-22")
        sydney = _zone("NASA-SE-09570", "Sydney, AUSTRALIA")
        self.assertTrue(self._inside(sydney["longitude"], sydney["latitude"], band["ring"]))
        for polygon in band["polygons"]:
            for lon, lat in polygon:
                self.assertTrue(-180 <= lon <= 180)


def _cadiz():
    return _zone("NASA-SE-09568", "Cadiz")


class SunEventsTest(unittest.TestCase):
    def test_noaa_altitude_matches_besselian_at_cadiz_peak(self):
        zone = _cadiz()
        peak = datetime.fromisoformat(zone["peak_time_utc"].replace("Z", "+00:00"))
        # body_altitude_deg del Gold es la altitud de Bessel del pipeline.
        self.assertAlmostEqual(
            noaa_sun_altitude(zone["latitude"], zone["longitude"], peak),
            zone["body_altitude_deg"], delta=0.5)

    def test_sun_events_bracket_cadiz(self):
        zone = _cadiz()
        peak = datetime.fromisoformat(zone["peak_time_utc"].replace("Z", "+00:00"))
        sunrise, sunset = sun_events_around(zone["latitude"], zone["longitude"], peak)
        self.assertIsNotNone(sunrise)
        self.assertIsNotNone(sunset)
        self.assertLess(sunrise, peak)
        self.assertLess(peak, sunset)
        # Cádiz, 2 de agosto: salida ≈05:36 UTC y puesta ≈19:27 UTC (NOAA).
        self.assertEqual((sunrise.hour, sunrise.minute // 10), (5, 3))
        self.assertEqual((sunset.hour, sunset.minute // 10), (19, 2))

    def test_polar_night_has_no_sun_events(self):
        planner = json.loads((ROOT / "data/gold/planner_data.json").read_text(encoding="utf-8"))
        event = next(item for item in planner["events"] if item["event_id"] == "NASA-LE-09710")
        alert = next(zone for zone in event["locations"] if zone["name"] == "Alert, NU")
        peak = datetime.fromisoformat(alert["peak_time_utc"].replace("Z", "+00:00"))
        sunrise, sunset = sun_events_around(alert["latitude"], alert["longitude"], peak)
        self.assertIsNone(sunrise)
        self.assertIsNone(sunset)


if __name__ == "__main__":
    unittest.main()
