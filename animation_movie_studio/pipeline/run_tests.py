import sys
import tempfile

sys.path.insert(
    0,
    r"C:\Users\bharg_4mtuttl\Desktop\BGK_Applications\AI ChatBot\animation_movie_studio\pipeline",
)
import test_comfy_client_video as t  # noqa: E402


def main():
    with tempfile.TemporaryDirectory() as td:
        t.test_post_history_wait_completion_first_output()
        t.test_get_outputs_structure()
        t.test_get_video_and_download_artifact(td)
        t.test_generate_video_end_to_end(td)
        t.test_interrupt_queue_remaining_ping()
        t.test_wait_for_completion_ws_falls_back_to_http()
    print("ALL TESTS PASSED")


if __name__ == "__main__":
    main()
