"""Headless research workflow with real CPU checkpoints and an isolated catalog."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def exercise(page, tmp):
    page.set_default_timeout(11000)
    dialog = page.locator("dialog")
    def nav(name):
        page.locator("nav").get_by_text(name, exact=True).click()
    def button(name):
        page.get_by_role("button", name=name, exact=True).first.click()
    def field(name):
        return dialog.locator('[name="' + name + '"]')
    def wait(name):
        page.get_by_text(name, exact=True).first.wait_for()
    nav("Settings")
    button("Check integrity")
    dialog.get_by_text('"result": "ok"', exact=False).wait_for()
    page.keyboard.press("Escape")
    button("New metric")
    field("key").fill("reward")
    field("name").fill("My reward")
    field("formula").fill("val_accuracy - val_loss")
    assert "first values" in dialog.locator("output").text_content()
    dialog.get_by_role("button", name="Save", exact=True).click()
    wait("Metric saved")
    nav("Compare")
    button("Save ranking")
    field("name").fill("My comparison")
    dialog.get_by_role("button", name="Save", exact=True).click()
    wait("Ranking saved")
    button("Repeated seeds")
    wait("Sample SD")
    nav("Research journal")
    button("New entry")
    field("text").fill("Evidence from the declared configuration")
    button("Link evidence")
    dialog.locator("select").nth(1).select_option("R006")
    dialog.locator("select").nth(2).select_option("config")
    dialog.locator("select").nth(4).select_option(index=1)
    button("Save note")
    wait("Evidence from the declared configuration")
    nav("Library")
    button("Environments")
    wait("Recorded environments")
    button("Datasets")
    button("Register revision")
    field("name").fill("Examples")
    field("version").fill("r1")
    data = tmp / "private data.csv"
    data.write_text("id,prompt\n1,3\n",encoding="utf-8")
    field("path").fill(str(data))
    button("Hash and save")
    wait("Dataset fingerprint saved")
    button("Verify")
    wait("File matches this revision")
    button("Models")
    button("Evaluate weights")
    field("dataset").fill("linear-v1")
    field("cwd").fill(str(ROOT / "sdk"))
    field("command").fill(f'"{sys.executable}" evaluate.py --checkpoint {{checkpoint}} --prompts {{prompts}} --output {{output}}')
    field("confirm").check()
    button("Capture and queue")
    lists = []
    def inspect(route):
        payload = route.request.post_data_json
        if payload["action"] == "queue.sourceFiles":
            lists.append(payload["args"]["digest"])
            if len(lists) == 1:
                route.fulfill(status=400, json={"error": "Temporary source read failure"})
                return
        route.continue_()
    page.route("**/api", inspect)
    button("Review & start")
    details = dialog.locator("details").filter(has_text="Snapshot ·")
    summary = details.locator("summary")
    summary.wait_for()
    assert not lists
    summary.click()
    details.get_by_text("Temporary source read failure", exact=False).wait_for()
    summary.click()
    summary.click()
    details.get_by_text('"path": "evaluate.py"', exact=False).wait_for()
    assert len(lists) == 2 and lists[0] == lists[1]
    page.unroute("**/api", inspect)
    button("Start command")
    dialog.wait_for(state="hidden")
    nav("Library")
    button("Evaluations")
    button("Collect results")
    wait("Scored and saved")
    button("Inspect")
    wait("Compare prediction files")
    assert page.locator("table tbody tr").count() == 2


def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as runner:
        env=dict(os.environ, MLM_HOME=tmp)
        subprocess.run(["node","cli.mjs","run","--human","--cwd",str(ROOT / "sdk"),"--experiment","linear","--seed","42","--",sys.executable,"example.py"],cwd=ROOT,env=env,check=True,stdout=subprocess.DEVNULL)
        server=subprocess.Popen(["node","cli.mjs","serve"],cwd=ROOT,env=env,stdout=subprocess.PIPE,text=True)
        try:
            browser=runner.chromium.launch(executable_path=os.environ.get("CHROMIUM","/usr/bin/chromium"))
            page=browser.new_page(viewport={"width":1320,"height":890})
            errors=[]
            page.on("pageerror",lambda err: errors.append(str(err)))
            page.goto(server.stdout.readline().strip())
            try:
                exercise(page,Path(tmp))
                assert not errors,errors
            except Exception:
                print(errors, page.locator("body").inner_text()[-1600:])
                raise
            finally:
                browser.close()
            print("Research, dataset and evaluator workflow passed")
        finally:
            server.terminate()
            server.wait()


if __name__=="__main__":
    main()
