"""Manual live provider probe. Prints status and timing, never response details."""
import time

from . import llm


def main():
    llm.ensure_env()
    passed = False
    for provider in llm.PROVIDERS:
        if not llm.configured(provider):
            continue
        started = time.monotonic()
        try:
            reply = llm.call_provider(provider, [
                {"role": "user", "content": "Reply with the single word ok"}])
            ok = reply.strip().lower() == "ok"
        except Exception:
            ok = False
        passed = passed or ok
        print(f"{provider}: {'PASS' if ok else 'FAIL'} ({time.monotonic() - started:.2f}s)", flush=True)
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
