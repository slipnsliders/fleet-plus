# Runner connection in the app, against fake Kress + fake GitHub: connect, check, hand over, send via runner (no Kress write from the browser).
import json, asyncio, re, base64, time
src=open('test/ui4.py').read(); exec(src[:src.index('DEALER=False')])
from playwright.async_api import async_playwright
GH={'files':{'state/orders.json':json.dumps({"orders":[]})}, 'dispatches':[], 'puts':[]}
KRESS_PUTS=[]
def ghfile(path):
    t=GH['files'].get(path); 
    return None if t is None else {"name":path.split('/')[-1],"path":path,"sha":str(abs(hash(t))),"encoding":"base64","content":base64.b64encode(t.encode()).decode()}
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=await b.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    async def route(r):
      u=r.request.url; m=r.request.method
      if u.startswith('https://api.github.com/repos/benton/fleet-plus-runner'):
        assert r.request.headers.get('authorization')=='Bearer github_pat_test', 'token sent'
        path=u.split('/repos/benton/fleet-plus-runner',1)[1].split('?')[0]
        if path=='': await r.fulfill(json={"private":True,"default_branch":"main"}); return
        if path=='/actions/workflows/fleet-plus-runner.yml': await r.fulfill(json={"id":1,"state":"active"}); return
        if path.endswith('/dispatches'): GH['dispatches'].append(json.loads(r.request.post_data)); await r.fulfill(status=204,body=''); return
        if path.startswith('/contents/'):
            fp=path[len('/contents/'):]
            if m=='GET':
                f=ghfile(fp); 
                if f is None: await r.fulfill(status=404,json={"message":"Not Found"})
                else: await r.fulfill(json=f)
                return
            if m=='PUT':
                body=json.loads(r.request.post_data); GH['files'][fp]=base64.b64decode(body['content']).decode(); GH['puts'].append(fp); await r.fulfill(json={"content":{"sha":"x"}}); return
        await r.fulfill(status=404,json={"message":"nope "+path}); return
      if '/schedule' in u and m=='PUT': KRESS_PUTS.append(u); await r.fulfill(json={"data":{}}); return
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
      else: await r.fulfill(body='<html><head><meta name="csrf-token" content="t"></head><body></body></html>',content_type='text/html')
    await pg.route('**/*',route)
    await pg.goto('https://fleet.kress.com/home')
    await pg.evaluate("()=>localStorage.setItem('fleetplus.v2',JSON.stringify({autoOpen:true,tourDone:true,seenVersion:'0.10.0',maps:{'70941|5|M1':{baseline:{slots:[]},lastWritten:{slots:[]},mapName:'GTC Range',orderIds:['old']}}}))")
    await pg.evaluate('window.__fleetPlusOpenOnLoad=true'); await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui)
    await pg.wait_for_timeout(1500)
    R="document.querySelector('#fleetplus-host').shadowRoot"
    js=lambda code: pg.evaluate(f"async()=>{{const R={R}; {code} }}")
    async def nav(v): await js(f"const b=[...R.querySelectorAll('[data-nav=\"{v}\"]')].find(x=>x.offsetParent)||R.querySelector('[data-nav=\"{v}\"]'); b.click()"); await pg.wait_for_timeout(300)
    await nav('settings')
    await js("R.querySelector('#rRepo').value='https://github.com/benton/fleet-plus-runner'; R.querySelector('#rToken').value='github_pat_test'; R.querySelector('#rConnect').click()")
    await pg.wait_for_timeout(800)
    txt=await js("return R.querySelector('.main').innerText")
    assert 'Connected. Run a sign-in check next' in txt, txt[:400]
    assert await js("return R.querySelector('#rHandover').disabled"), 'handover disabled before a passing check'
    await js("R.querySelector('[data-rrun=check]').click()"); await pg.wait_for_timeout(300)
    assert GH['dispatches'][-1]['inputs']['mode']=='check'
    # runner reports a passing check
    GH['files']['state/engine.json']=json.dumps({"maps":{},"events":[],"lastRun":{"mode":"check","at":time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),"ok":True,"tz":"America/Boise","steps":[{"name":"Kress sign-in","ok":True},{"name":"Fleet access","ok":True,"detail":"fleet login · 3 mower(s) · 2 map(s)"}]},"lastOk":"x"})
    await js("R.querySelector('#rRefresh').click()"); await pg.wait_for_timeout(600)
    assert not await js("return R.querySelector('#rHandover').disabled"), 'handover enabled after passing check'
    await pg.screenshot(path='test/demo/09b-desktop-runner-connected.png')
    pg.once('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await js("R.querySelector('#rHandover').click()"); await pg.wait_for_timeout(1200)
    assert 'state/handoff.json' in GH['files'], 'edited schedules handed over'
    assert json.loads(GH['files']['state/handoff.json'])['maps']['70941|5|M1']['mapName']=='GTC Range'
    assert GH['dispatches'][-1]['inputs']['mode']=='run'
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))")
    assert st['runner']['on'] is True and st['maps']=={}, st.get('maps')
    # an order now goes to the runner, not to Kress
    await nav('orders')
    await js("const c=R.querySelector('#cmd'); c.value='park all mowers tonight 11pm-1am for irrigation'; c.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))"); await pg.wait_for_timeout(500)
    await js("R.querySelector('#save').click()"); await pg.wait_for_timeout(900)
    await js("R.querySelector('#confirm').click()"); await pg.wait_for_timeout(1500)
    orders=json.loads(GH['files']['state/orders.json'])['orders']
    assert any('irrigation' in (o.get('reason') or '') for o in orders), orders
    assert KRESS_PUTS==[], 'browser sent nothing to Kress'
    assert len([d for d in GH['dispatches'] if d['inputs']['mode']=='run'])>=2
    txt=await js("return R.querySelector('.main').innerText")
    assert 'Handed to the runner' in txt, txt[:300]
    # a conflict reported by the runner shows with its buttons
    eng=json.loads(GH['files']['state/engine.json']); eng['maps']={'70941|5|M1':{'mapName':'GTC Range','conflict':'The schedule was changed in the Kress app after Fleet+ edited it.'}}; GH['files']['state/engine.json']=json.dumps(eng)
    await nav('settings'); await js("R.querySelector('#rRefresh').click()"); await pg.wait_for_timeout(600)
    assert await js("return !!R.querySelector('[data-rforce]')")
    pg.once('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await js("R.querySelector('[data-rforce]').click()"); await pg.wait_for_timeout(900)
    assert json.loads(GH['files']['state/orders.json'])['force'][0]['key']=='70941|5|M1'
    await pg.screenshot(path='test/demo/09c-desktop-runner-on.png')
    # token never in backups or the health report
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))")
    assert 'github_pat_test' not in json.dumps({k:v for k,v in st.items() if k!='runner'})
    print('runner ui errors', errs)
    assert not errs
    await b.close()
asyncio.run(main())
