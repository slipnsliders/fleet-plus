# A newer version on GitHub → update banner, Update now (phone: opens the install link + shows the taps), pill hint, Settings line.
import json, asyncio, re
src=open('test/ui_layout.py').read(); exec(src[:src.index('async def main')])
LATEST={'v':'9.9.9'}
async def route2(r):
    if 'version.json' in r.request.url: await r.fulfill(json={"version":LATEST['v']}); return
    await route(r)
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    ctx=await b.new_context(**p.devices['iPhone 13']); pg=await ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    await pg.route('**/*',route2); await pg.goto('https://fleet.kress.com/home')
    await pg.evaluate("h=>localStorage.setItem('fleetplus.v2',JSON.stringify({history:h,autoOpen:false,tourDone:true,seenVersion:'9'}))", hist)
    await pg.add_init_script("window.__opened=[]; window.open=(u)=>{window.__opened.push(u); return null}"); await pg.evaluate("()=>{window.__opened=[]; window.open=(u)=>{window.__opened.push(u); return null}}")
    await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui); await pg.wait_for_timeout(2600)
    R="document.querySelector('#fleetplus-host').shadowRoot"
    js=lambda code: pg.evaluate(f"async()=>{{const R={R}; {code} }}")
    assert '↑' in await js("return R.querySelector('[data-fgo=menu]').textContent"), 'pill hints at the update'
    await js("R.querySelector('[data-fgo=menu]').click()"); await pg.wait_for_timeout(200)
    assert 'Update Fleet+ to 9.9.9' in await js("return R.querySelector('[data-fgo=update]').textContent")
    await js("R.querySelector('[data-fgo=menu]').click()"); await pg.wait_for_timeout(200)
    await js("window.__fleetPlus.toggle(true)"); await pg.wait_for_timeout(600)
    txt=await js("return R.querySelector('#content').innerText")
    assert 'Update available: Fleet+ 9.9.9' in txt, txt[:300]
    await pg.screenshot(path='test/demo/19-phone-update-available.png')
    await js("R.querySelector('#updNow').click()"); await pg.wait_for_timeout(400)
    opened=await pg.evaluate("window.__opened"); assert opened and 'Fleet-Plus.user.js' in opened[0], opened
    txt=await js("return R.querySelector('#content').innerText")
    assert 'Userscripts' in txt and 'Install' in txt, txt[:400]
    await pg.screenshot(path='test/demo/19b-phone-update-steps.png')
    # Settings line
    LATEST['v']='0.0.1'
    await pg.evaluate(f"()=>{{const R={R}; const b=[...R.querySelectorAll('[data-nav=more]')].find(x=>x.offsetParent); b&&b.click()}}"); await pg.wait_for_timeout(200)
    await pg.evaluate(f"()=>{{const R={R}; const b=[...R.querySelectorAll('[data-nav=settings]')].find(x=>x.offsetParent); b&&b.click()}}"); await pg.wait_for_timeout(300)
    await js("R.querySelector('#updCheck').click()"); await pg.wait_for_timeout(800)
    txt=await js("return R.querySelector('#content').innerText")
    assert 'You have the latest Fleet+' in txt and 'Up to date' in txt, txt[:400]
    print('update ui errors', errs); assert not errs
    await b.close()
asyncio.run(main())
