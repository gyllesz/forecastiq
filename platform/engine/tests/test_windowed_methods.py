import numpy as np
import pandas as pd

from forecastbench.models import known, resolve


def frame(values):
    return pd.DataFrame({"sell_in": np.asarray(values, dtype=float)})


def test_windowed_smoothing_ids_resolve():
    for identifier in ["holt_w12", "damped_w12", "ses_w12", "comb_w12", "median_3"]:
        assert known(identifier), identifier


def test_holt_w12_uses_only_the_last_12_periods():
    recent = list(range(100, 112))
    a = resolve("holt_w12").forecast(frame([5000] * 24 + recent), [0] * 3, "monthly").values
    b = resolve("holt_w12").forecast(frame(recent), [0] * 3, "monthly").values
    assert np.allclose(a, b)


def test_median_3_is_the_median_of_the_last_three():
    out = resolve("median_3").forecast(frame([1, 9, 2, 100, 4]), [0] * 2, "monthly").values
    assert np.allclose(out, [4, 4])


def test_windowed_forecasts_are_never_negative():
    out = resolve("holt_w12").forecast(frame([120, 100, 80, 60, 40, 30, 20, 10, 5, 2, 1, 0]), [0] * 12, "monthly").values
    assert (out >= 0).all()


def test_new_ids_have_plain_names_and_are_caught_as_internal_text():
    from forecastbench.names import INTERNAL_ID, describe
    assert describe("holt_w12")[0] == "smoothed trend (last 12 months)"
    assert describe("median_3")[0] == "3-month median"
    assert INTERNAL_ID.search("we used holt_w12 here") and INTERNAL_ID.search("median_3 wins")
