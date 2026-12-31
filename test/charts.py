"""After npm run build, verify range selection, display units, and reviewed offline reports."""
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
import csv
import json
import os

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def check(page, folder):
    def click(name):
        page.get_by_role("button", name=name, exact=True).first.click()

    def exported(name):
        with page.expect_download() as captured:
            click(name)
        file = folder / captured.value.suggested_filename
        captured.value.save_as(file)
        return file

    page.set_default_timeout(7000)
    page.locator("nav").get_by_text("Quick Plot", exact=True).click()
    chart = page.locator(".plot-chart svg").first
    chart.scroll_into_view_if_needed()
    area = chart.bounding_box()
    x, y, width = area["x"], area["y"] + 100, area["width"]
    page.mouse.move(x + width * .43, y)
    page.mouse.down()
    page.mouse.move(x + width * .88, y, steps=15)
    page.mouse.up()
    page.locator(".plot-range").wait_for()
    page.get_by_text("Axis limits and display units", exact=True).click()
    page.locator("label").filter(has_text="Display unit").locator("select").first.select_option("fraction")
    with exported("CSV").open() as source:
        rows = list(csv.DictReader(source))
    assert rows and all(0 < float(d["x"]) < 100 for d in rows)
    assert all(d["displayUnit"] == "fraction" for d in rows)
    assert all(abs(float(d["plotted"]) - .01 * float(d["value"])) < 1e-10 for d in rows)
    click("Clear range")
    click("HTML report")
    dialog = page.locator("dialog")
    dialog.get_by_label("Approved notes").fill("Approved result")
    dialog.get_by_text("Compare against", exact=True).click()
    dialog.get_by_text("Configuration, conclusions and reproduction", exact=True).click()
    dialog.get_by_text("dropout", exact=True).click()
    dialog.get_by_label("Reproduction instructions").fill("Run the recorded baseline")
    html = dialog.locator("iframe").get_attribute("srcdoc")
    path = exported("Save offline HTML")
    assert path.read_text() == html
    assert "+1.2 percentage points" in html and "dropout" in html and "Run the recorded baseline" in html
    assert "<script" not in html and "https://" not in html
    click("Advanced charts")
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    for kind in ["Heatmap", "Radar", "Parallel coordinates", "Pareto frontier"]:
        page.locator(".advanced select").first.select_option(kind)
        page.locator(".advanced-canvas svg").wait_for()
        records = list(csv.DictReader(exported("CSV").read_text().splitlines()))
        assert any(r["run"] == "R006" and r["unit"] == "%" for r in records)
        assert any(r["checkpoint"] == "R006-E75" and r["plotted"] == "true" for r in records)
        svg = exported("SVG").read_text()
        assert "<svg" in svg and "var(--" not in svg
        assert exported("PNG").read_bytes().startswith(b"\x89PNG")
        assert exported("PDF").read_bytes().startswith(b"%PDF")
        click("Copy")
        page.get_by_text("Copied plot", exact=True).wait_for()
        assert page.evaluate("async () => (await navigator.clipboard.read())[0].types.includes('image/png')")
        click("Pin")
        dialog.get_by_label("Plot name").fill("Review " + kind)
        dialog.get_by_text("Freeze source values and definitions", exact=True).click()
        dialog.get_by_role("button",name="Save",exact=True).click()
        click("Review " + kind + " · Frozen")
        assert page.locator(".advanced select").first.is_disabled()
        assert page.locator(".advanced select").first.input_value() == kind
        assert list(csv.DictReader(exported("CSV").read_text().splitlines())) == records
        click("Open live version")
        assert page.locator(".advanced select").first.is_enabled()
    page.locator("nav").get_by_text("Overview", exact=True).click()
    click("Review Radar")
    assert page.locator(".advanced select").first.input_value() == "Radar"
    click("Open live version")
    click("Training charts")
    page.locator(".plot-chart svg").first.wait_for()
    page.locator(".plot-rows").get_by_role("button", name="76", exact=True).first.click()
    dialog.locator("textarea").fill("Annotate this early value")
    click("Save note")
    page.get_by_text("Note saved", exact=True).wait_for()
    page.locator("nav").get_by_text("Research journal", exact=True).click()
    page.locator("button.ref").filter(has_text="R004 · Epoch 0").first.click()
    evidence = json.loads(dialog.locator("pre").text_content())
    assert evidence["value"] == 76 and evidence["observationIndex"] == 0


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as playwright:
        proc = Popen(["node", "cli.mjs", "serve"], cwd=ROOT, stdout=PIPE, text=True,
                     env={**os.environ, "MLM_HOME": tmp})
        try:
            url = proc.stdout.readline().strip()
            browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"))
            page = browser.new_context(viewport={"width": 1340, "height": 1000}).new_page()
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.goto(url)
            check(page, Path(tmp))
            assert not errors, errors
            browser.close()
            print("Chart selection, review, and export workflow passed")
        finally:
            proc.terminate()
            proc.wait()


if __name__ == "__main__":
    main()
