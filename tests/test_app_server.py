"""Servidor local de la app: validación, emparejamiento de localidad y precios, sin red."""
from pathlib import Path
from urllib.parse import parse_qs
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
import urllib.request

from src import app_server as server


class FakeResponse:
    def __init__(self, body):
        self.body = body

    def raise_for_status(self):
        pass

    def json(self):
        return self.body


class FakeClient:
    """Responde como Xotelo y registra las llamadas."""

    def __init__(self):
        self.headers = {}
        self.calls = []

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append((url, dict(params or {}), dict(headers or {})))
        if url.endswith("/api/search"):
            # Formato real de la búsqueda geográfica: primero un homónimo lejano, que debe descartarse.
            return FakeResponse({"error": None, "result": {"list": [
                {"hotel_key": None, "location_key": "g999", "name": "Malaga", "latitude": 41.9, "longitude": -74.0},
                {"hotel_key": None, "location_key": "g187438", "name": "Malaga", "place_name": "Andalucia, Spain",
                 "latitude": 36.718468, "longitude": -4.422782}]}})
        if url.endswith("/api/list"):
            return FakeResponse({"error": None, "result": {"list": [
                {"name": "Cerca", "key": "g187438-d1", "accommodation_type": "Hotel",
                 "geo": {"latitude": 36.7215, "longitude": -4.4215}, "review_summary": {"rating": 4.5, "count": 10},
                 "url": "https://www.tripadvisor.com/Hotel_Review-g187438-d1.html",
                 "image": "https://dynamic-media-cdn.tripadvisor.com/media/photo-o/1.jpg"},
                {"name": "Lejos", "key": "g187438-d2", "geo": {"latitude": 37.5, "longitude": -4.4}},
                {"name": "Sin tarifa", "key": "g187438-d3", "geo": {"latitude": 36.73, "longitude": -4.42},
                 "image": "https://otro.example/foto.jpg"}]}})
        if url.endswith("/api/rates"):
            rates = [] if params["hotel_key"] == "g187438-d3" else [
                {"code": "BookingCom", "name": "Booking.com", "rate": 120}, {"code": "Agoda", "name": "Agoda.com", "rate": 95}]
            return FakeResponse({"error": None, "result": {"rates": rates}})
        raise AssertionError(url)


def query(**overrides):
    values = {"name": "Málaga", "country": "España", "lat": "36.7213", "lon": "-4.4214",
              "checkin": "2027-08-01", "checkout": "2027-08-03", "radius_km": "8"}
    values.update(overrides)
    return parse_qs("&".join(f"{key}={value}" for key, value in values.items()))


class AppServerTest(unittest.TestCase):
    def setUp(self):
        server._rates_cache.clear()
        server._list_cache.clear()
        self.tmp = tempfile.TemporaryDirectory()
        self.cache = Path(self.tmp.name) / "locations.json"

    def tearDown(self):
        server._list_files_loaded.discard(Path(self.tmp.name) / "xotelo_lists.json")
        self.tmp.cleanup()

    def test_parse_query_validates_dates_and_coordinates(self):
        params = server.parse_query(query())
        self.assertEqual((params["checkin"], params["checkout"]), ("2027-08-01", "2027-08-03"))
        for bad in ({"lat": "95"}, {"checkin": "2027-13-01"}, {"checkout": "2027-08-01"}, {"name": ""}):
            with self.assertRaises(ValueError):
                server.parse_query(query(**bad))
        self.assertEqual(server.parse_query(query(radius_km="900"))["radius_km"], server.MAX_RADIUS_KM)
        self.assertEqual((params["adults"], params["rooms"]), (2, 1))  # valores por defecto
        self.assertEqual(server.parse_query(query(adults="4", rooms="2"))["rooms"], 2)
        for bad in ({"adults": "0"}, {"adults": "9"}, {"adults": "2", "rooms": "3"}, {"rooms": "x"}):
            with self.assertRaises(ValueError):
                server.parse_query(query(**bad))

    def test_location_key_is_taken_from_any_field(self):
        self.assertEqual(server.location_key({"location_key": "g187438"}), "g187438")
        self.assertEqual(server.location_key({"url": "https://x/Tourism-g187438-Malaga.html"}), "g187438")
        self.assertIsNone(server.location_key({"name": "sin clave"}))

    def test_prices_filter_by_distance_and_take_cheapest_offer(self):
        client = FakeClient()
        service = server.PriceService("clave", client, self.cache)
        result = service.prices(server.parse_query(query()))
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["location"]["key"], "g187438")
        self.assertEqual([hotel["name"] for hotel in result["hotels"]], ["Cerca", "Sin tarifa"])
        self.assertEqual(result["hotels"][0]["price"]["min"], 95)
        self.assertEqual(result["hotels"][0]["price"]["provider"], "Agoda.com")
        self.assertIsNone(result["hotels"][1]["price"])
        self.assertEqual(result["nights"], 2)
        self.assertEqual(result["hotels"][0]["price"]["total"], 190)  # 95 € × 1 habitación × 2 noches
        self.assertEqual([hotel["available"] for hotel in result["hotels"]], [True, False])
        # Las reseñas reales vienen del resumen de TripAdvisor que expone Xotelo.
        self.assertEqual((result["hotels"][0]["rating"], result["hotels"][0]["reviews"],
                          result["hotels"][0]["review_source"]), (4.5, 10, "TripAdvisor"))
        self.assertEqual((result["hotels"][1]["rating"], result["hotels"][1]["reviews"],
                          result["hotels"][1]["review_source"]), (None, 0, None))
        # Solo se reenvían fotos del CDN de TripAdvisor.
        self.assertTrue(result["hotels"][0]["image"].startswith(server.IMAGE_PREFIX))
        self.assertEqual(result["hotels"][1]["image"], "")
        rates = [params for url, params, _ in client.calls if url.endswith("/api/rates")]
        self.assertTrue(all(params["currency"] == "EUR" and params["adults"] == 2 for params in rates))
        # La clave solo viaja a RapidAPI, nunca a los endpoints libres.
        self.assertTrue(all("X-RapidAPI-Key" not in headers for url, _, headers in client.calls if "rapidapi" not in url))

    def test_prices_are_requested_in_batches(self):
        client = FakeClient()
        service = server.PriceService("clave", client, self.cache)
        with unittest.mock.patch.object(server, "PRICED_HOTELS", 1):
            first = service.prices(server.parse_query(query()))
            second = service.prices(server.parse_query(query(offset=str(first["next_offset"]))))
        self.assertEqual(([hotel["name"] for hotel in first["hotels"]], first["next_offset"]), (["Cerca"], 1))
        self.assertEqual(([hotel["name"] for hotel in second["hotels"]], second["next_offset"]), (["Sin tarifa"], None))
        # Cada lote solo pide las tarifas de sus alojamientos.
        self.assertEqual(len([url for url, _, _ in client.calls if url.endswith("/api/rates")]), 2)
        self.assertEqual(server.parse_query(query(offset="x"))["offset"], 0)

    def test_people_and_rooms_reach_the_rates_and_the_total(self):
        client = FakeClient()
        service = server.PriceService("clave", client, self.cache)
        result = service.prices(server.parse_query(query(adults="4", rooms="2", checkout="2027-08-04")))
        rates = [params for url, params, _ in client.calls if url.endswith("/api/rates")]
        self.assertTrue(all((params["adults"], params["rooms"]) == (4, 2) for params in rates))
        self.assertEqual((result["adults"], result["rooms"], result["nights"]), (4, 2, 3))
        self.assertEqual(result["hotels"][0]["price"]["total"], 95 * 2 * 3)
        # Otra composición del grupo no reutiliza la tarifa guardada.
        service.prices(server.parse_query(query(adults="2", rooms="1", checkout="2027-08-04")))
        self.assertEqual(len([url for url, _, _ in client.calls if url.endswith("/api/rates")]), 2 * len(rates))

    def test_disproportionate_rates_are_flagged(self):
        hotels = [{"price": {"min": 733}}, {"price": {"min": 7911}}, {"price": None}, {"price": {"error": True}}]
        server.mark_outliers(hotels)
        self.assertFalse(hotels[0]["price"]["outlier"])
        self.assertTrue(hotels[1]["price"]["outlier"])
        normal = [{"price": {"min": 90}}, {"price": {"min": 300}}]
        server.mark_outliers(normal)
        self.assertFalse(any(hotel["price"]["outlier"] for hotel in normal))  # caro, pero por debajo de 500 €

    def test_review_fields_only_accept_real_tripadvisor_reviews(self):
        service = server.PriceService(None, FakeClient(), self.cache)
        service._hotel_list = lambda key: {"list": [
            {"name": "Sin reseñas", "key": "g1-d1", "geo": {"latitude": 36.7215, "longitude": -4.4215},
             "review_summary": {"rating": 0, "count": 0}},
            {"name": "Nota imposible", "key": "g1-d2", "geo": {"latitude": 36.7216, "longitude": -4.4216},
             "review_summary": {"rating": 5.5, "count": 30}},
            {"name": "Bien valorado", "key": "g1-d3", "geo": {"latitude": 36.7217, "longitude": -4.4217},
             "review_summary": {"rating": 4.8, "count": 74}}]}
        hotels = service.nearby_hotels({"key": "g1"}, 36.7213, -4.4214, 8)
        self.assertEqual([(hotel["rating"], hotel["reviews"], hotel["review_source"]) for hotel in hotels],
                         [(None, 0, None), (None, 0, None), (4.8, 74, "TripAdvisor")])

    def test_hotel_list_is_cached_on_disk_with_reviews(self):
        client = FakeClient()
        service = server.PriceService("clave", client, self.cache)
        service.prices(server.parse_query(query()))
        self.assertEqual(len([url for url, _, _ in client.calls if url.endswith("/api/list")]), 1)
        self.assertTrue(service.lists_file.exists())
        server._list_cache.clear()
        server._list_files_loaded.discard(service.lists_file)
        client = FakeClient()
        cached = server.PriceService(None, client, self.cache)._hotel_list("g187438")
        self.assertFalse(client.calls)  # ni siquiera hace falta la clave para reutilizar la lista
        self.assertEqual(cached["list"][0]["review_summary"], {"rating": 4.5, "count": 10})

    def test_location_search_is_cached_on_disk(self):
        service = server.PriceService("clave", FakeClient(), self.cache)
        service.prices(server.parse_query(query()))
        client = FakeClient()
        server.PriceService(None, client, self.cache).prices(server.parse_query(query()))
        self.assertFalse(any(url.endswith("/api/search") for url, _, _ in client.calls))

    def test_hotel_search_is_the_fallback_and_failures_are_cached(self):
        class GeoFails(FakeClient):
            def get(self, url, params=None, headers=None, timeout=None):
                if url.endswith("/api/search"):
                    self.calls.append((url, dict(params or {}), dict(headers or {})))
                    if params.get("location_type") == "geo" or params["query"] == "Nada":
                        return FakeResponse({"error": {"message": "Failed to search data"}, "result": None})
                    return FakeResponse({"error": None, "result": {"list": [
                        {"name": "Hotel en Portugal", "location_key": "g189180", "latitude": 41.1, "longitude": -8.6},
                        {"name": "Parador De Ceuta", "location_key": "g187504", "latitude": 35.888, "longitude": -5.316}]}})
                return super().get(url, params, headers, timeout)
        client = GeoFails()
        service = server.PriceService("clave", client, self.cache)
        self.assertEqual(service.find_location("Ceuta", "España", 35.889, -5.321)["key"], "g187504")
        self.assertIsNone(service.find_location("Nada", "España", 35.0, -5.0))
        searches = len(client.calls)
        self.assertIsNone(service.find_location("Nada", "España", 35.0, -5.0))
        self.assertEqual(len(client.calls), searches)  # el fallo reciente no gasta otra búsqueda

    def test_photos_only_come_from_the_tripadvisor_cdn(self):
        class PhotoClient(FakeClient):
            kind = "image/jpeg"

            def get(self, url, params=None, headers=None, timeout=None, stream=False):
                self.calls.append((url, dict(params or {}), {}))
                response = FakeResponse(None)
                response.status_code = 200
                response.headers = {"Content-Type": self.kind}
                response.iter_content = lambda size: iter([b"jp", b"eg"])
                return response
        client = PhotoClient()
        service = server.PriceService(None, client, self.cache)
        good = server.IMAGE_PREFIX + "media/photo-o/1a/hotel.jpg"
        self.assertEqual(service.photo(good, 480), ("image/jpeg", b"jpeg"))
        self.assertEqual(client.calls[-1][1]["w"], 500)  # se ajusta a un ancho que admite el CDN
        for bad in ("https://otro.example/x.jpg", server.IMAGE_PREFIX + "../x.jpg",
                    server.IMAGE_PREFIX + "x.jpg?u=https://otro", "http://dynamic-media-cdn.tripadvisor.com/x.jpg"):
            with self.assertRaises(ValueError):
                service.photo(bad, 480)
        self.assertEqual(len(client.calls), 1)  # las direcciones ajenas ni se piden
        client.kind = "text/html"
        with self.assertRaises(ValueError):
            service.photo(good, 480)

    def test_a_map_hotel_is_matched_by_name_and_distance(self):
        hotels = [{"name": "Gran Hotel Miramar GL", "lat": 36.7201, "lon": -4.4075},
                  {"name": "Hostal Vecino", "lat": 36.7202, "lon": -4.4076}]
        self.assertEqual(server.match_hotel(hotels, "Gran Hotel Miramar", 36.7203, -4.4074)["name"], "Gran Hotel Miramar GL")
        self.assertIsNone(server.match_hotel(hotels, "Otro Sitio", 36.7215, -4.4075))   # nombre distinto y a 150 m
        self.assertIsNone(server.match_hotel(hotels, "Gran Hotel Miramar", 36.75, -4.4075))  # demasiado lejos
        self.assertEqual(server.match_hotel(hotels, "Edificio sin nombre común", 36.72011, -4.40751)["name"],
                         "Gran Hotel Miramar GL")  # a pocos metros se acepta aunque el nombre no coincida

    def test_single_hotel_availability(self):
        client = FakeClient()
        service = server.PriceService("clave", client, self.cache)
        params = server.parse_query(query(adults="2", rooms="1"))
        result = service.hotel(params, "Hotel Cerca", 36.7214, -4.4214)
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["hotel"]["available"])
        self.assertEqual(result["hotel"]["price"]["total"], 190)
        self.assertEqual(service.hotel(params, "Sin Tarifa", 36.73, -4.42)["hotel"]["available"], False)
        self.assertEqual(service.hotel(params, "Nada parecido", 36.80, -4.40)["status"], "not_found")
        lists = [url for url, _, _ in client.calls if url.endswith("/api/list")]
        self.assertEqual(len(lists), 1)  # la lista de la localidad se reutiliza

    def test_without_key_reports_it(self):
        self.assertEqual(server.PriceService(None, FakeClient(), self.cache).prices(server.parse_query(query()))["status"], "no_key")

    def test_only_the_app_is_served(self):
        server.Handler.service = server.PriceService(None, FakeClient(), self.cache)
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        try:
            with urllib.request.urlopen(f"{base}/app/index.html") as response:
                self.assertEqual(response.status, 200)
            with urllib.request.urlopen(f"{base}/api/status") as response:
                self.assertIn(b'"prices": false', response.read())
            for path in ("/src/app_server.py", "/requirements.txt", "/data/gold/batch_acquisition_report.json",
                         "/app/../src/app_server.py", "/app/%2e%2e/.git/config",
                         "/data/gold/planner_data.js/../../../src/app_server.py"):
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(base + path)
                self.assertEqual(error.exception.code, 404)
                error.exception.close()
            with self.assertRaises(urllib.error.HTTPError) as error:
                urllib.request.urlopen(f"{base}/api/photo?url=https://otro.example/x.jpg")
            self.assertEqual(error.exception.code, 400)
            error.exception.close()
            with self.assertRaises(urllib.error.HTTPError) as error:
                urllib.request.urlopen(f"{base}/api/prices?name=&lat=1&lon=1")
            self.assertEqual(error.exception.code, 400)
            error.exception.close()
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_api_only_answers_on_its_configured_host(self):
        import http.client
        import os
        server.Handler.service = server.PriceService(None, FakeClient(), self.cache)
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        port = httpd.server_address[1]

        def get(path, host):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            conn.request("GET", path, headers={"Host": host})
            response = conn.getresponse()
            response.read()
            conn.close()
            return response.status

        previous = {name: os.environ.get(name) for name in ("PLANNER_ALLOWED_HOSTS", "PLANNER_API_HOSTS")}
        os.environ["PLANNER_ALLOWED_HOSTS"] = "privado.example"
        os.environ["PLANNER_API_HOSTS"] = "privado.example"
        try:
            # En el host privado responde todo; en el resto de hosts permitidos se
            # sirve la app pero no la API; un Host no declarado se rechaza entero.
            self.assertEqual(get("/api/status", "privado.example"), 200)
            self.assertEqual(get("/app/index.html", "privado.example"), 200)
            self.assertEqual(get("/app/index.html", f"127.0.0.1:{port}"), 200)
            self.assertEqual(get("/api/status", f"127.0.0.1:{port}"), 404)
            self.assertEqual(get("/app/index.html", "desconocido.example"), 403)
            # HEAD tampoco revela archivos fuera de la app.
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            conn.request("HEAD", "/src/app_server.py", headers={"Host": f"127.0.0.1:{port}"})
            response = conn.getresponse()
            response.read()
            conn.close()
            self.assertEqual(response.status, 404)
        finally:
            for name, value in previous.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main()
