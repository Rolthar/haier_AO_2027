from fastapi.testclient import TestClient


def test_lock_and_unlock_camera_settings(client: TestClient) -> None:
    assert client.get("/api/camera").json() == {"locked": True, "open": True, "flash": True}
    assert client.post("/api/camera/unlock").json()["locked"] is False
    assert client.get("/health").json()["camera"]["calibrated"] is False
    assert client.post("/api/camera/lock").json()["locked"] is True
    assert client.post("/api/camera/reset").status_code == 422
