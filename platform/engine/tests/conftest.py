import pytest


@pytest.fixture(scope="session", autouse=True)
def no_method_selection_by_default(tmp_path_factory):
    """Tests see the engine without the project's method_selection.json; tests that need one patch the path."""
    from forecastbench import outputs
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(outputs, "METHOD_SELECTION", tmp_path_factory.mktemp("selection") / "none.json")
        yield
