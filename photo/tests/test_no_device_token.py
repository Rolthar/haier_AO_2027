import httpx
import pytest

from photo_station.cloud import CloudClient, CloudError


def test_missing_device_token_is_named_and_nothing_is_sent():
    def refuse(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request should be made without a device token")

    client = CloudClient(httpx.Client(transport=httpx.MockTransport(refuse)), "http://cloud", "")
    with pytest.raises(CloudError, match="No device token set") as caught:
        client._send("POST", "http://cloud/api/v1/device/heartbeat")
    assert caught.value.retryable and caught.value.not_sent
    assert "No device token" in (client.connectivity.last_error or "")
