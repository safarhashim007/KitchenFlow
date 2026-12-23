import os, tempfile, subprocess, re
from pathlib import Path
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as d:
    env=dict(os.environ, PORT='0', KOT_DB=str(Path(d)/'test.sqlite'), KOT_DEMO='1', KOT_BILLING='1')
    server=subprocess.Popen(['node','server.mjs'],env=env,stdout=subprocess.PIPE,text=True)
    try:
        port=re.search(r'port (\d+)',server.stdout.readline())[1]
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-sandbox'])
            page=browser.new_page(viewport={'width':1440,'height':900})
            page.goto('http://127.0.0.1:'+port)
            page.locator('[name=username]').fill('admin')
            page.locator('[name=password]').fill('browser-password-123')
            page.get_by_role('button',name='Create account').click()
            page.get_by_role('heading',name='Dining room').wait_for()
            page.screenshot(path='docs/desktop.png')
            page.locator('[data-action=table]').first.click()
            page.get_by_text('Dal Soup',exact=True).first.wait_for()
            page.screenshot(path='docs/order.png')
            page.set_viewport_size({'width':820,'height':1180})
            page.screenshot(path='docs/tablet.png')
            page.get_by_role('button',name='Reports',exact=True).click()
            page.get_by_role('heading',name='Daily overview').wait_for()
            page.get_by_role('button',name='Sign out').click()
            page.get_by_role('heading',name='Staff sign in').wait_for()
            browser.close()
            print('PASS: browser setup, dining room, menu, tablet layout, reports, logout')
    finally:
        server.terminate();server.wait(timeout=10)
