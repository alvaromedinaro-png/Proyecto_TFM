"""Consistencia de app/places_data.js (búsqueda inversa) con el Gold publicado.

El fichero lo genera src/build_derived_web_data.py; este test no lo regenera:
comprueba que el artefacto commiteado sigue en pie con el catálogo, que cada
zona publicada aparece en la inversa con su misma fase, y el caso de Ceuta en
2027 (totalidad de 4 min 48 s, el dato de referencia del proyecto para España).
"""
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parent.parent


def _load_js_global(path, name):
    text = path.read_text(encoding="utf-8")
    match = re.search(name + r" = (\{.*\});\s*$", text, re.DOTALL)
    return json.loads(match.group(1))


class PlacesDataTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.places = _load_js_global(ROOT / "app/places_data.js", "window.ECLIPSE_PLACES")
        cls.planner = json.loads((ROOT / "data/gold/planner_data.json").read_text(encoding="utf-8"))

    def test_every_published_zone_appears_with_its_phase(self):
        by_key = {}
        for place in self.places["places"]:
            by_key[(place["name"], round(place["latitude"], 2), round(place["longitude"], 2))] = place
        checked = 0
        for event in self.planner["events"]:
            for zone in event["locations"]:
                key = (zone["name"], round(zone["latitude"], 2), round(zone["longitude"], 2))
                self.assertIn(key, by_key)
                entry = by_key[key]["events"].get(event["event_id"])
                self.assertIsNotNone(entry, f"{zone['name']} sin entrada para {event['event_id']}")
                self.assertEqual(entry["phase"], zone["local_phase"])
                checked += 1
        self.assertEqual(checked, 3926)

    def test_ceuta_sees_totality_in_2027(self):
        ceuta = next(place for place in self.places["places"] if place["name"] == "Ceuta")
        entry = ceuta["events"]["NASA-SE-09568"]
        self.assertEqual(entry["phase"], "total")
        self.assertEqual(entry["obscuration_pct"], 100.0)
        self.assertAlmostEqual(entry["duration_s"], 288.2, delta=3.0)


if __name__ == "__main__":
    unittest.main()
