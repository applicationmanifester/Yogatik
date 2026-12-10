import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.request import urlopen


SERVER_PATH = Path(__file__).with_name("localDiffusionServer.py")


class LocalDiffusionReadinessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.previous_models_dir = os.environ.get("YOGATIK_MODELS_DIR")
        cls.models_dir = tempfile.TemporaryDirectory(prefix="yogatik-ready-test-")
        os.environ["YOGATIK_MODELS_DIR"] = cls.models_dir.name

        spec = importlib.util.spec_from_file_location("yogatik_local_diffusion_test_server", SERVER_PATH)
        cls.worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.worker)

        def fail_if_called():
            raise AssertionError("/ready must not import or probe hardware runtimes")

        cls.original_hw_info = cls.worker._hw_info
        cls.worker._hw_info = fail_if_called
        cls.server = cls.worker.ThreadingHTTPServer(("127.0.0.1", 0), cls.worker.Handler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.server_thread.join(timeout=2)
        cls.worker._hw_info = cls.original_hw_info
        if cls.previous_models_dir is None:
            os.environ.pop("YOGATIK_MODELS_DIR", None)
        else:
            os.environ["YOGATIK_MODELS_DIR"] = cls.previous_models_dir
        cls.models_dir.cleanup()

    def test_ready_endpoint_responds_without_hardware_probe(self):
        port = self.server.server_address[1]
        with urlopen(f"http://127.0.0.1:{port}/ready", timeout=2) as response:
            self.assertEqual(response.status, 200)
            payload = json.loads(response.read().decode("utf-8"))

        self.assertTrue(payload["ok"])
        self.assertTrue(payload["listening"])
        self.assertEqual(payload["service"], "yogatik-local-diffusion")


if __name__ == "__main__":
    unittest.main()
