"""The built app is served from the API's origin: real files as they are, other paths as the one-page app,
and a missing script is a 404 (never index.html, which the browser would cache for a year as the script)."""
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from tests.conftest import DB_URL


def test_files_paths_and_missing_assets(tmp_path, redis_url):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Hisaab</title>")
    (tmp_path / "sw.js").write_text("self.x = 1")
    settings = Settings(database_url=DB_URL, redis_url=redis_url, secret=b"t", sms="test", reminders=False, web_dist=tmp_path / ".")
    with TestClient(create_app(settings)) as c:
        assert "Hisaab" in c.get("/").text
        assert "Hisaab" in c.get("/timeline").text  # an app route
        # a file added after start (a rebuild) is served, cached for a year
        (tmp_path / "assets" / "index-abc.js").write_text("export {}")
        r = c.get("/assets/index-abc.js")
        assert r.status_code == 200 and "immutable" in r.headers["cache-control"] and "javascript" in r.headers["content-type"]
        assert c.get("/assets/index-old.js").status_code == 404
        assert c.get("/missing.png").status_code == 404
        r = c.get("/sw.js")
        assert r.headers["cache-control"] == "no-cache" and r.headers["service-worker-allowed"] == "/"
        assert c.get("/api/nothing").status_code == 404
        assert c.get("/%2e%2e/%2e%2e/schema.sql").status_code == 404  # nothing outside the app's folder
