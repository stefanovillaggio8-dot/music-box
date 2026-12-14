from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import contextlib, threading, time, subprocess, re, json, os, sys
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
def script(source):
    start=source.index('  let _codaAggiornata = 0;')
    end=source.index('  /* La casella per mettere la chiave del servizio.',start)
    scheduler=re.search(r'  /\* Ogni tanto guardo se il computer ha scaricato quello che era in coda:[\s\S]*?\n  (?:setInterval\(\(\) => \{ _aggiornaCoda\(\); \}, 120000\);|_avviaMonitorCodaPublisher\(\);)',source)
    if not scheduler:
        raise AssertionError('Cannot find the publisher scheduler in app.js')
    return source[start:end]+'\n'+scheduler.group()+'\nwindow.__refresh = () => _aggiornaCoda();'
PREFIX="""
window.__hidden=false; window.__online=true; window.__scope='Ste';
const t=setTimeout.bind(window), i=setInterval.bind(window);
window.setInterval=(cb,ms,...a)=>i(cb,ms===120000?300:ms,...a);
window.setTimeout=(cb,ms,...a)=>t(cb,ms>=119000&&ms<=120000?300:ms,...a);
Object.defineProperty(document,'hidden',{get:()=>window.__hidden,configurable:true});
Object.defineProperty(navigator,'onLine',{get:()=>window.__online,configurable:true});
const SERVIZIO_PUBBLICA=location.origin;
let profile='Ste';
const _chiavePubblica=()=>window.__scope;
const $=id=>document.getElementById(id);
const _quantiNonCondivisi=()=>0;
const toast=()=>{};
window.__nowPerformance=()=>performance.now();
window.__visibility=(hidden)=>{window.__hidden=hidden;document.dispatchEvent(new Event('visibilitychange'));};
window.__network=(online)=>{window.__online=online;dispatchEvent(new Event(online?'online':'offline'));};
window.__setProfile=(next)=>{profile=next;window.__scope=next;};
"""
state={'hits':[],'delay':0,'fail':False}
class Server(BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        if self.path=='/coda':
            state['hits'].append(time.monotonic())
            time.sleep(state['delay'])
            data=json.dumps({'voci':[{'id':'qa'}]}).encode()
            self.send_response(503 if state['fail'] else 200)
        elif self.path=='/':
            data=b'<!doctype html><button id="btnCondividi"></button><span id="condividiBadge"></span>'
            self.send_response(200)
        else:
            self.send_response(404);self.end_headers();return
        self.send_header('Content-Length',str(len(data)));self.end_headers()
        with contextlib.suppress(BrokenPipeError,ConnectionResetError):
            self.wfile.write(data)
with ThreadingHTTPServer(('127.0.0.1',0),Server) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    url=f'http://127.0.0.1:{server.server_port}/'
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN'),args=['--no-sandbox'])
        candidate_bytes=(ROOT/'app.js').read_text(encoding='utf-8')
        baseline_bytes=subprocess.check_output(['git','show',sys.argv[1]+':app.js'],cwd=ROOT,text=True)
        measured={}
        def boot(source):
            page=browser.new_page();page.goto(url)
            page.evaluate(PREFIX+script(source))
            # Explicit boot read mirrors the app's separate initial callback.
            page.evaluate('() => __refresh()')
            page.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
            return page
        for label,source in [('before',baseline_bytes),('after',candidate_bytes)]:
            p=boot(source); state['hits'].clear()
            p.evaluate('() => __visibility(true)')
            p.wait_for_timeout(1200)
            quiet=len(state['hits'])
            p.locator('#condividiBadge').evaluate("e => e.textContent=''")
            t=time.monotonic()
            p.evaluate('() => {__visibility(false); dispatchEvent(new Event("focus"));}')
            p.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
            elapsed=(time.monotonic()-t)*1000
            before_off=len(state['hits'])
            p.evaluate('() => __network(false)')
            p.wait_for_timeout(950)
            offline=len(state['hits'])-before_off
            p.locator('#condividiBadge').evaluate("e => e.textContent=''")
            p.evaluate('() => __network(true)')
            p.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
            p.close()
            measured[label]={'hidden_requests':quiet,'offline_requests':offline,'first_visible_ms':round(elapsed,2)}
        assert measured['before']['hidden_requests']>=3, measured
        assert measured['before']['offline_requests']>=2, measured
        assert measured['after']['hidden_requests']==0, measured
        assert measured['after']['offline_requests']==0, measured
        # The active watchdog is still present. A broken response must not block it.
        p=boot(candidate_bytes)
        state['fail']=True
        p.locator('#condividiBadge').evaluate("e => e.textContent=''")
        p.wait_for_timeout(380)
        assert not p.locator('#condividiBadge').text_content()
        state['fail']=False
        p.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
        # Rapid foreground/reconnect events coalesce and stale old fetches are cancelled.
        state['delay']=0.12
        p.evaluate('() => __visibility(true)')
        p.locator('#condividiBadge').evaluate("e => e.textContent=''")
        start=len(state['hits'])
        p.evaluate('() => {__visibility(false); dispatchEvent(new Event("focus")); dispatchEvent(new Event("online"));}')
        p.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
        assert len(state['hits'])-start==1
        state['delay']=0
        # Different profile and key while a request is in flight: ignore old result.
        p.evaluate('() => __visibility(true)'); state['delay']=0.18
        p.locator('#condividiBadge').evaluate("e => e.textContent=''")
        p.evaluate('() => __visibility(false)')
        p.wait_for_timeout(25)
        p.evaluate("() => __setProfile('Damiano')")
        p.wait_for_timeout(190)
        assert not p.locator('#condividiBadge').text_content()
        state['delay']=0
        p.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
        # Chromium transport genuinely disabled; reveal how many attempts occur
        # while blocked, then exercise the app's documented online event.
        p.locator('#condividiBadge').evaluate("e => e.textContent=''")
        p.context.set_offline(True)
        p.evaluate('() => __network(false)')
        start=len(state['hits'])
        p.wait_for_timeout(650)
        assert len(state['hits'])==start
        p.context.set_offline(False)
        t=time.monotonic()
        p.evaluate('() => __network(true)')
        p.locator('#condividiBadge').get_by_text('1',exact=True).wait_for(timeout=2000)
        measured['after']['true_network_reconnect_ms']=round((time.monotonic()-t)*1000,2)
        p.close();browser.close()
    print(json.dumps(measured,indent=2))
    server.shutdown()
