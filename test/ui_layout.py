# Floating chips on Kress pages + every screen scrolls to its very bottom (phone and desktop).
import json, asyncio, re
src=open('test/ui4.py').read(); exec(src[:src.index('DEALER=False')])
from playwright.async_api import async_playwright
async def route(r):
  u=r.request.url
  if 'open-meteo' in u: await r.fulfill(status=500,body=''); return
  if '/api/dealer/' in u: await r.fulfill(status=403,json={})
  elif u.endswith('/api/actor'): await r.fulfill(json={"data":{"id":70941,"name":"Benton","surname":"Hodges"}})
  elif re.search(r'/users/70941/locations$',u): await r.fulfill(json={"data":[{"location":{"id":5,"name":"GTC Range"},"permission":"owner"},{"location":{"id":6,"name":"GTC Course"},"permission":"owner"}]})
  elif re.search(r'/locations/(\d+)/maps$',u):
      lid=int(re.search(r'/locations/(\d+)/maps$',u).group(1)); await r.fulfill(json={"data":[{"map":{"id":k,"name":v["name"],"active":True},"product_items_allocated":v["mowers"]} for k,v in M.items() if v["lid"]==lid]})
  elif re.search(r'/locations/(\d+)/items$',u):
      lid=int(re.search(r'/locations/(\d+)/items$',u).group(1)); await r.fulfill(json={"data":{"product_items":[{"uuid":x} for k,v in M.items() if v["lid"]==lid for x in v["mowers"]]}})
  elif re.search(r'/product-items/(\w+)$',u): await r.fulfill(json={"data":live(re.search(r'/product-items/(\w+)$',u).group(1))})
  elif re.search(r'/maps/(M\d)$',u): await r.fulfill(json={"data":mapdetail(re.search(r'/maps/(M\d)$',u).group(1))})
  else: await r.fulfill(body='<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#cfe8f3;height:3000px">Kress page</body></html>',content_type='text/html')
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    for label,ctxargs in [('desktop',dict(viewport={'width':1440,'height':820})),('phone',dict(**p.devices['iPhone 13']))]:
      ctx=await b.new_context(**ctxargs); pg=await ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
      await pg.route('**/*',route); await pg.goto('https://fleet.kress.com/users/70941/devices')
      await pg.evaluate("h=>localStorage.setItem('fleetplus.v2',JSON.stringify({history:h,autoOpen:false,tourDone:true,seenVersion:'9'}))", hist)
      await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui); await pg.wait_for_timeout(1800)
      R="document.querySelector('#fleetplus-host').shadowRoot"
      js=lambda code: pg.evaluate(f"async()=>{{const R={R}; {code} }}")
      if label=='phone':
          # Kress-like mobile controls: a column of map buttons on the right and a bottom schedule bar
          await pg.evaluate('''()=>{const add=(css)=>{const d=document.createElement('div');d.className='kressctl';d.style.cssText='position:fixed;background:#334;'+css;document.body.appendChild(d)};
            add('right:12px;top:40%;width:44px;height:240px'); add('left:16px;right:16px;bottom:16px;height:60px'); add('left:16px;top:16px;width:40px;height:40px'); add('right:16px;top:16px;width:40px;height:40px');}''')
          await js("window.__fleetPlus.toggle(false)"); await pg.wait_for_timeout(300)
          over=await pg.evaluate(f'''()=>{{const R={R}; const f=R.querySelector('#fab').getBoundingClientRect(); const st=R.querySelector('#stack'); const s=st&&st.offsetParent?st.getBoundingClientRect():null;
            const hit=(a,b)=>a&&b&&!(a.right<=b.left||a.left>=b.right||a.bottom<=b.top||a.top>=b.bottom);
            return [...document.querySelectorAll('.kressctl')].map(k=>k.getBoundingClientRect()).filter(k=>hit(f,k)||hit(s,k)).length}}''')
          await pg.screenshot(path='test/demo/18-phone-kress-pill.png')
          assert over==0, 'Fleet+ covers Kress mobile controls'
          assert await js("return R.querySelectorAll('#fab .fchip').length")==1, 'phone shows one pill'
          assert await js("return !(R.querySelector('#stack').offsetParent)"), 'no error cards over the Kress map on phones'
          await js("R.querySelector('[data-fgo=menu]').click()"); await pg.wait_for_timeout(250)
          await pg.screenshot(path='test/demo/18b-phone-kress-pill-open.png')
          # drag the pill and check it stays put after a re-render
          box=await pg.evaluate(f"()=>{{const r={R}.querySelector('[data-fgo=menu]').getBoundingClientRect(); return [r.left+r.width/2, r.top+r.height/2]}}")
          await js("R.querySelector('[data-fgo=menu]').click()"); await pg.wait_for_timeout(150)
          await pg.mouse.move(box[0],box[1]); await pg.mouse.down(); await pg.mouse.move(box[0]+40,box[1]-200,steps=8); await pg.mouse.up(); await pg.wait_for_timeout(200)
          saved=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2')).fabPos")
          assert saved and saved['y']<0.7, saved
          await pg.wait_for_timeout(500); await js("R.querySelector('[data-fgo=menu]').click()"); await pg.wait_for_timeout(250)
          await pg.screenshot(path='test/demo/18c-phone-pill-moved-open.png')
          pill_top=await pg.evaluate(f"()=>{R}.querySelector('[data-fgo=menu]').getBoundingClientRect().top")
          vh=await pg.evaluate("innerHeight")
          assert abs(pill_top/vh - saved['y']) < 0.03, (pill_top, vh, saved)
      # iPhone Safari: 100vh is taller than the visible screen, so the app's frame must never be sized in vh
      css=await js("return R.querySelector('style').textContent")
      import re as _re
      bad=[m for m in _re.findall(r'\.(?:app\.open|app|main|side)\{[^}]*\}', css) if _re.search(r'height:\s*100vh', m)]
      assert not bad, bad
      chips=await js("return [...R.querySelectorAll('#fab [data-fgo]')].map(b=>b.dataset.fgo+':'+b.textContent.trim())")
      if label=='phone': chips=['min:hide']+[c for c in chips if not c.startswith('menu:')]
      print(label,'chips',chips)
      assert [c.split(':')[0] for c in chips]==['min','schedule','map','orders','say']+(['sendme'] if label=='phone' else [])+['issues','overview'], chips
      assert 'issues:⚠ 1 mower needs help' in chips, chips
      assert 'say:🎤 Say an order' in chips and 'overview:Open Fleet+' in chips
      await pg.screenshot(path=f'test/demo/16-{label}-kress-chips.png')
      # chips fit on screen
      vw=await pg.evaluate("innerWidth"); rects=await js("return [...R.querySelectorAll('#fab .fchip')].map(b=>{const r=b.getBoundingClientRect();return [r.left,r.right,r.bottom]})")
      assert all(l>=0 and rr<=vw for l,rr,_ in rects), rects
      # issues chip opens Issues
      await js("R.querySelector('[data-fgo=issues]').click()"); await pg.wait_for_timeout(500)
      assert await js("return R.querySelector('#app').classList.contains('open')")
      assert await js("return R.querySelector('#app').classList.contains('open') && /Issues/.test(R.querySelector('#top').innerText)")
      # every screen scrolls to its last element
      views=['overview','orders','issues','schedule','care','settings','zones','map','log']
      for v in views:
          await js(f"window.__fleetPlus && 0; const b=R.querySelector('[data-nav=\"{v}\"]'); if(b) b.click(); else {{ }}")
          await js(f"const evt=new Event('x'); ")
          await pg.evaluate(f"()=>{{const R={R}; const btn=[...R.querySelectorAll('[data-nav=\"{v}\"]')].find(x=>x.offsetParent); if(btn) btn.click(); else {{ const m=[...R.querySelectorAll('[data-nav=\"more\"]')].find(x=>x.offsetParent); m&&m.click(); const b2=[...R.querySelectorAll('[data-nav=\"{v}\"]')].find(x=>x.offsetParent); b2&&b2.click(); }} }}")
          await pg.wait_for_timeout(300)
          frame=await js("const a=R.querySelector('#app').getBoundingClientRect(); return [Math.round(a.top), Math.round(a.bottom), innerHeight]")
          assert frame[0]==0 and abs(frame[1]-frame[2])<=1, ('app frame must match the visible screen', frame)
          res=await js("""const m=R.querySelector('.main'); m.scrollTop=m.scrollHeight; await new Promise(r=>setTimeout(r,120));
            const c=R.querySelector('#content'); let last=c.lastElementChild; while(last && last.lastElementChild && last.getBoundingClientRect().height>200) last=last.lastElementChild;
            const lb=(c.lastElementChild||c).getBoundingClientRect().bottom; const tabs=R.querySelector('#tabs'); const limit=tabs && tabs.offsetParent? tabs.getBoundingClientRect().top : innerHeight;
            return {view: R.querySelector('#top h1').innerText, lastBottom: Math.round(lb), limit: Math.round(limit), scrollable: m.scrollHeight>m.clientHeight, atBottom: Math.abs(m.scrollTop+m.clientHeight-m.scrollHeight)<3}""")
          ok = res['lastBottom'] <= res['limit']
          print(label, v, res, 'OK' if ok else 'HIDDEN')
          assert ok, (label, v, res)
      # red Back to Kress chip is visible on every screen and closes Fleet+
      vis=await js("const k=R.querySelector('#kback'); const r=k.getBoundingClientRect(); return {w:r.width, inView: r.bottom<=innerHeight && r.left>=0, bg:getComputedStyle(k).backgroundColor}")
      assert vis['w']>60 and vis['inView'] and vis['bg']=='rgb(214, 0, 28)', vis
      await pg.screenshot(path=f'test/demo/17-{label}-back-to-kress.png')
      await js("R.querySelector('#kback').click()"); await pg.wait_for_timeout(300)
      assert not await js("return R.querySelector('#app').classList.contains('open')"), 'Back to Kress closes Fleet+'
      # mic chip opens the scheduler (no speech engine in this browser → falls back without errors)
      await js("R.querySelector('#closeApp') ? R.querySelector('#closeApp').click() : window.__fleetPlus.toggle(false)"); await pg.wait_for_timeout(300)
      if label=='phone': await js("R.querySelector('[data-fgo=menu]').click()"); await pg.wait_for_timeout(200)
      await js("R.querySelector('[data-fgo=say]').click()"); await pg.wait_for_timeout(500)
      assert await js("return !!R.querySelector('#cmd')")
      # minimise → two chips (desktop)
      await js("window.__fleetPlus.toggle(false)"); await pg.wait_for_timeout(200)
      if label=='desktop':
          await js("R.querySelector('[data-fgo=min]').click()"); await pg.wait_for_timeout(200)
          assert await js("return R.querySelectorAll('#fab .fchip').length")==2
          await js("R.querySelector('[data-fgo=max]').click()"); await pg.wait_for_timeout(200)
      print(label,'layout errors',errs); assert not errs
      await ctx.close()
    await b.close()
asyncio.run(main())
