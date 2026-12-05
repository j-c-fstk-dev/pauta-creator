from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:8173/acessos.html"
BACKUP_PASSWORD = "senha do arquivo de teste"

def unlock(page, pin, first=False):
    form = page.locator("#gate")
    form.locator("[name=pin]").fill(pin)
    if first:
        form.locator("[name=confirm]").fill(pin)
    form.locator("button").click()
    expect(page.locator("#private")).to_be_visible()

def credential(page, service, email, secret, handle="", phone=""):
    page.locator("#add").click()
    form = page.locator("#credential")
    form.locator("[name=service]").select_option(service)
    if phone:
        form.locator("[name=phone]").fill(phone)
    if handle:
        form.locator("[name=handle]").fill(handle)
    if service == "Facebook":
        form.locator("[name=instagram]").select_option(index=1)
    form.locator("[name=email]").fill(email)
    form.locator("[name=password]").fill(secret)
    form.locator("button.primary").click()
    expect(form).to_be_hidden()

with sync_playwright() as pw, TemporaryDirectory() as tmp:
    browser = pw.chromium.launch(channel="chrome")
    first = browser.new_context().new_page()
    first.goto(URL)
    unlock(first, "98273154", first=True)
    credential(first, "Instagram", "ig@example.org", "segredo-ig", "@demo")
    credential(first, "Facebook", "", "segredo-fb", phone="+55 11 99999-0000")
    expect(first.locator("#entries")).to_contain_text("Instagram principal: @demo")
    first.locator("#entries button").last.click()
    first.locator("#reveal").click()
    expect(first.locator("[name=password]")).to_have_value("segredo-fb")
    first.locator("#cancel").click()
    first.evaluate("""localStorage.setItem('pauta-creator-v1:personal',JSON.stringify({
      accounts:[], platforms:[],deliveries:[],payments:[],campaigns:[{id:'test',name:'Job de teste',fee:100}]
    }))""")
    for field in ["pass", "confirm"]:
        first.locator(f"#backup [name={field}]").fill(BACKUP_PASSWORD)
    with first.expect_download() as download:
        first.locator("#backup button").click()
    archive = Path(tmp, "backup.json")
    download.value.save_as(archive)
    for value in ["segredo-ig", "ig@example.org", "+55 11 99999-0000", "Job de teste"]:
        assert value not in archive.read_text()
    first.locator("#lock").click()
    first.locator("#gate [name=pin]").fill("11111111")
    first.locator("#enter").click()
    expect(first.locator("#status")).to_contain_text("incorreta")
    expect(first.locator("#private")).to_be_hidden()
    assert "segredo-fb" not in first.evaluate("JSON.stringify(localStorage)")
    second = browser.new_context(viewport={"width":360,"height":800}).new_page()
    second.goto(URL)
    unlock(second, "71439285", first=True)
    second.locator("#restore [type=file]").set_input_files(archive)
    second.locator("#restore [name=pass]").fill("senha incorreta")
    second.locator("#restore button").click()
    expect(second.locator("#status")).to_contain_text("incorreta")
    expect(second.locator("#preview")).to_be_hidden()
    second.locator("#restore [name=pass]").fill(BACKUP_PASSWORD)
    second.locator("#restore button").click()
    expect(second.locator("#counts")).to_contain_text("2 login(s), 1 campanha(s)")
    expect(second.locator("#entries")).to_contain_text("Nenhum login")
    second.locator("#apply").click()
    expect(second.locator("#private")).to_be_hidden()
    unlock(second, "71439285")
    expect(second.locator("#entries")).to_contain_text("Instagram principal: @demo")
    assert "Job de teste" in second.evaluate("localStorage.getItem('pauta-creator-v1:personal')")
    expect(second.locator("#entries")).to_contain_text("+55 11 99999-0000")
    second.reload()
    expect(second.locator("#private")).to_be_hidden()
    browser.close()
