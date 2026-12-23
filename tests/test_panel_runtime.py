"""Exercise the shipped panel's boot/login/navigation with browser boundaries stubbed."""
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
HARNESS = r'''
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const base = process.argv[1];
const modules = {};
for (const file of ['servers', 'subscription', 'theme', 'slang']) {
  modules[file] = await import('data:text/javascript;base64,' +
    Buffer.from(fs.readFileSync(`${base}/web/js/${file}.js`)).toString('base64'));
}
const source = fs.readFileSync(`${base}/web/js/app.js`, 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/^boot\(\).*;\s*$/m, '');
const storage = (values = new Map()) => ({
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: key => values.delete(key),
});
const profile = {email:'fixture@example.test', display_id:42, devices:[], max_devices:3};
function panel({local = storage(), tab = storage(new Map([['sv-panel-session','1']])), api = {}, delay = setTimeout} = {}) {
  const node = () => ({innerHTML:'', classList:{add(){},remove(){}},
    querySelectorAll:()=>[], querySelector:()=>null});
  const app = node(), timers = [], listeners = {};
  const document = {hidden:false, visibilityState:'visible', body:node(),
    getElementById:()=>app, addEventListener:(name, fn)=>{listeners[name]=fn;}};
  const win = {addEventListener:(name, fn)=>{listeners[name]=fn;},
    prompt:(msg, initial)=>(initial && String(initial).trim()) || 'Renamed', confirm:()=>true,
    lastOpen:'', popup:null};
  win.open = (url) => { win.lastOpen = String(url || ''); win.popup = {closed:false, close(){ win.popup.closed = true; }, location:{href:''}}; return win.popup; };
  const context = vm.createContext({console, document, localStorage:local,
    sessionStorage:tab, location:{hostname:'router.test'},
    window:win, open:win.open,
    setTimeout:delay, clearTimeout, setInterval:fn=>{timers.push(fn);return timers.length;},
    clearInterval(){}, ...modules.servers, ...modules.subscription, ...modules.slang,
    palette:modules.theme.palette, applyPalette(){}, mountToggleSnake(){}, toggleMarkup:()=>'',
    api:{status:async()=>({session:true,connected:true}), theme:async()=>({}),
      servers:async()=>({}), dns:async()=>({}), exclusions:async()=>({}),
      profile:async()=>profile, login:async()=>({profile,connected:true}),
      gate:async()=>({ready:true,line:'временный канал включён'}),
      prepareStart:async()=>({phase:'done',configs:true,line:'конфиги получены'}),
      prepareStatus:async()=>({phase:'done',configs:true,line:'конфиги получены'}),
      prepareCancel:async()=>({phase:'done',configs:false,line:'конфиги не получены'}),
      logout:async()=>({ok:true}), renameDevice:async()=>({}), deleteDevice:async()=>({}),
      ...api},
  });
  vm.runInContext(source + '\nwindow.open = open;\nglobalThis.panel={state,boot,login,logout,handle,toggleVpn,logEntries,logTextForCopy,clock:Date};', context);
  return {...context.panel, app, timers, listeners, api:context.api, document, win};
}
'''


@unittest.skipUnless(NODE, "Node required for real panel runtime scenarios")
class PanelRuntimeTests(unittest.TestCase):
    def test_connection_waits_through_status_timeouts_and_restarts_the_log(self):
        self.run_panel(r'''
let polls = 0, connectCalls = 0;
const p = panel({
  delay:(fn)=>queueMicrotask(fn),
  api:{
    connect:async()=>{ connectCalls++; return {started:true}; },
    status:async()=>{
      assert.equal(p.state.connecting,true);
      polls++;
      if (polls === 1) return {connected:false, connecting:true};
      if (polls === 2) throw Object.assign(new Error('status deadline'), {name:'AbortError'});
      if (polls === 3) throw Object.assign(new Error('HTTP 503'), {status:503});
      if (polls <= 5) return {connected:false, connecting:false};
      return {connected:true, connecting:false};
    },
  }
});
p.state.profile={...profile, subscription:{is_active:true}};
p.state.logText='14:00:00 Старый сеанс';
await p.toggleVpn();
assert.equal(connectCalls,1);
assert.equal(polls,6);
assert.equal(p.state.connected,true);
assert.equal(p.state.error,'');
assert.equal(p.state.logText,'');
''')

    def test_connection_stays_pending_while_the_router_still_reports_progress(self):
        self.run_panel(r'''
let now=0, polls=0;
const p=panel({
  delay:(fn)=>{ now+=10_000; queueMicrotask(fn); },
  api:{
    connect:async()=>({started:true}),
    status:async()=> (++polls === 24)
      ? {connected:true, connecting:false}
      : {connected:false, connecting:true},
  }
});
p.clock.now=()=>now;
p.state.profile={...profile, subscription:{is_active:true}};
await p.toggleVpn();
assert.equal(p.state.connected,true);
assert.equal(polls,24);
assert.equal(p.state.error,'');
''')

    def test_restoring_account_waits_for_a_slow_temporary_channel(self):
        self.run_panel(r'''
let finishGate, profileRequests = 0;
const p = panel({
  delay:(fn, ms)=>ms <= 100 ? queueMicrotask(fn) : setTimeout(fn, ms),
  api:{
    status:async()=>({session:true, connected:false, channel:false}),
    gate:()=>new Promise(done=>{ finishGate=done; }),
    profile:async()=>{ profileRequests++; return profile; },
  }
});
const booting = p.boot();
await new Promise(setImmediate);
assert.equal(profileRequests,0);
finishGate({ready:true});
await booting;
assert.equal(profileRequests,1);
assert.equal(p.state.profile.email,profile.email);
''')

    def test_server_pick_ignores_stale_refresh_and_waits_for_confirmation(self):
        self.run_panel(r'''
let finishRefresh, finishPick, requests = 0;
const p = panel({api:{
  status:async()=>({session:true, connected:false}),
  servers:async()=>({selected_server:'server4', servers:[]}),
  pickServer:()=>{ requests++; return new Promise(done=>{ finishPick=done; }); },
}});
await p.boot();
p.api.servers=()=>new Promise(done=>{ finishRefresh=done; });
await p.handle('page',{dataset:{page:'servers'}});
const selection=p.handle('server',{dataset:{key:'server5'}});
assert.equal(p.state.servers.selected_server,'server4');
assert.equal(requests,1);
const duplicate=p.handle('server',{dataset:{key:'server1'}});
assert.equal(requests,1);
finishPick({selected_server:'server5', servers:[]});
await selection;
await duplicate;
finishRefresh({selected_server:'server1', servers:[]});
await Promise.resolve();
assert.equal(p.state.servers.selected_server,'server5');
p.api.servers=async()=>({detail:'Сервер временно недоступен'});
await p.handle('page',{dataset:{page:'servers'}});
assert.equal(p.state.servers.selected_server,'server5');
p.api.pickServer=async()=>({selected_server:'server1', servers:[]});
await p.handle('server',{dataset:{key:'server3'}});
assert.equal(p.state.servers.selected_server,'server5');
assert.ok(p.app.innerHTML.includes('Не удалось подтвердить выбор сервера'));
''')

    def test_session_mutation_is_not_undone_by_an_older_profile(self):
        self.run_panel(r'''
let resolveOld;const original={...profile,devices_count:1,devices:[{id:'other',device_name:'Old',is_connected:true}]};
const p=panel({api:{profile:async()=>original,deleteDevice:async()=>({ok:true})}});await p.boot();
p.api.profile=()=>new Promise(done=>{resolveOld=done;});
const pending=p.handle('page',{dataset:{page:'devices'}});
await Promise.resolve();
p.api.profile=async()=>({...profile,devices_count:0,devices:[]});
await p.handle('device-delete',{dataset:{id:'other',self:'0'}});
resolveOld(original);await pending;
assert.equal(p.state.profile.devices.length,0);
''')

    def test_rename_survives_followup_profile_network_failure(self):
        self.run_panel(r'''
let failing=false, renamed;
const original={...profile,devices:[{id:'other',device_name:'Android',is_connected:true},{id:'pc',device_name:'PC',is_connected:false}]};
const p=panel({api:{profile:async()=>{if(failing)throw new Error('WAN blocked');return original;},renameDevice:async(id,name)=>{renamed={id,name};}}});
await p.boot();failing=true;
await p.handle('device-rename',{dataset:{id:'other'}});
assert.equal(renamed.id,'other');assert.equal(renamed.name,'Renamed');
assert.equal(p.state.profile.devices[0].device_name,'Renamed');
assert.equal(p.state.profile.devices[1].device_name,'PC');
assert.ok(p.state.profileError.includes('WAN blocked'));
''')

    def test_update_is_only_on_home_and_menu_has_close_and_back(self):
        self.run_panel('''
const p=panel({api:{updateCheck:async()=>({phase:'available',version:'1.0.170'}),updateStatus:async()=>({phase:'idle'})}});
await p.boot();await p.handle('update-check');
assert.ok(p.app.innerHTML.includes('Доступно обновление'));
assert.ok(!p.app.innerHTML.includes('dock-title'));
await p.handle('menu');assert.equal(p.state.menu,true);
assert.ok(p.app.innerHTML.includes('data-act="menu-close"'));
await p.handle('menu-close');assert.equal(p.state.menu,false);
await p.handle('page',{dataset:{page:'about'}});
assert.ok(p.app.innerHTML.includes('data-act="page-back"'));
assert.ok(!p.app.innerHTML.includes('data-act="update-start"'));
await p.handle('page-back');assert.equal(p.state.page,null);assert.equal(p.state.menu,true);
assert.ok(p.app.innerHTML.includes('data-act="update-start"'));
''')

    def test_update_button_is_in_home_dock_and_survives_temporary_restart(self):
        self.run_panel('''
const p=panel({api:{updateCheck:async()=>({phase:'available',version:'1.0.171'}),
 updateStatus:async()=>({phase:'idle'}),updateStart:async()=>({phase:'downloading',detail:'Downloading'})}});
await p.boot();await p.handle('update-check');
assert.ok(p.app.innerHTML.includes('data-act="update-start"'));
assert.ok(p.app.innerHTML.includes('1.0.171'));
await p.handle('update-start');assert.equal(p.state.update.phase,'downloading');
assert.ok(p.app.innerHTML.includes('Downloading'));
// Logout during update is blocked in the UI; call logout() directly.
await p.logout();assert.equal(p.state.session,null);
''')

    def test_about_uses_installed_version_from_router_status(self):
        self.run_panel('''
const p=panel({api:{status:async()=>({session:true,version:'1.0.171'})}});
await p.boot(); await p.handle('page',{dataset:{page:'about'}});
assert.ok(p.app.innerHTML.includes('Версия 1.0.171'));
assert.ok(!p.app.innerHTML.includes('WireGuard-туннель через VK TURN/DTLS'));
assert.ok(!p.app.innerHTML.includes('Версия 1.0.170'));
assert.ok(!p.app.innerHTML.includes('WDTT'));
assert.ok(!p.app.innerHTML.includes('только панель'));
''')

    def test_connect_diagnostics_after_slow_tunnel(self):
        self.run_panel(r'''
const p=panel({api:{connect:async()=>({started:true})}});
await p.boot();
p.state.profile={...profile,subscription:{is_active:true}};
p.state.connected=false;
let now=0;
p.clock.now=()=>now;
p.api.status=async()=>{
  if (!now) {now=47000;return {connecting:true};}
  return {connected:false,connecting:false,connect_error:'Ошибка подключения. DNS TCP 15353 занят'};
};
await p.toggleVpn();
assert.equal(p.state.error,'Ошибка подключения. DNS TCP 15353 занят');
const rows=p.logEntries('10:00:01 DNS\n10:00:03 Ошибка\n10:00:07 DNS');
const grouped=p.logEntries('10:00:01 DNS\n10:00:02 DNS\n10:00:03 Ошибка\n10:00:07 DNS');
assert.deepEqual(Array.from(grouped, row=>[row.time,row.lastTime,row.count]),[
  ['10:00:01','10:00:02',2],['10:00:03','10:00:03',1],['10:00:07','10:00:07',1],
]);
assert.match(p.logTextForCopy('10:00:01 DNS\n10:00:02 DNS'), /10:00:01–10:00:02 DNS \(×2\)/);
assert.match(p.logTextForCopy('10:00:01 DTLS'), /10:00:01 хендшейк/);
assert.equal(rows.length,3);
assert.equal(rows[2].time,'10:00:07');
''')

    def test_early_login_is_blocked_and_gate_retries_without_reload(self):
        self.run_panel(r'''
let launches=0, logins=0;
const p=panel({tab:storage(),api:{
  status:async()=>({channel:false,connected:false,session:false}),
  gate:async()=>({ready:++launches===2}),
  login:async()=>{logins++;return {profile};}
}});
await p.boot();
assert.match(p.app.innerHTML, /type="submit"[^>]*disabled/);
p.state.email=profile.email;p.state.password='fixture-password';
await p.login();
assert.equal(logins,0);
await new Promise(resolve=>setTimeout(resolve,4500));
assert.equal(p.state.channelReady,true);
assert.equal(launches,2);
assert.equal(logins,0);
await p.login();assert.equal(logins,1);
''')

    def test_login_network_failure_rechecks_channel_without_replaying_credentials(self):
        self.run_panel(r'''
let attempts=0,ready=true;
const p=panel({tab:storage(),api:{
  status:async()=>({channel:ready,connected:false,session:false}),
  gate:async()=>({ready}),
  login:async()=>{attempts++; ready=false;throw new Error("Failed to fetch");}
}});
await p.boot();
p.state.email=profile.email;p.state.password='fixture-password';
await p.login();
assert.equal(p.state.channelReady,false);
ready=true;
await new Promise(resolve=>setTimeout(resolve,2300));
assert.equal(p.state.channelReady,true);
assert.equal(attempts,1);
assert.equal(p.state.password,'fixture-password');
''')

    def run_panel(self, scenario):
        result = subprocess.run([NODE, "--input-type=module", "-e", HARNESS + scenario,
                                 ROOT.as_posix()], capture_output=True, text=True,
                                encoding="utf-8", timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reopen_loads_account_from_boolean_router_status(self):
        self.run_panel('''
const p = panel(); await p.boot();
assert.equal(p.state.profile?.email, profile.email);
assert.ok(p.app.innerHTML.includes('fixture@example.test'));
assert.equal(p.state.connected, true);
''')

    def test_other_browser_on_lan_requires_password_even_if_router_has_session(self):
        self.run_panel('''
const p = panel({tab:storage()}); await p.boot();
assert.equal(p.state.session, null);
assert.ok(p.app.innerHTML.includes('data-act="login"'));
''')

    def test_login_does_not_show_the_boot_animation(self):
        self.run_panel(r'''
let sawSplash = false;
const p = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: false}),
  prepareStart: async () => { if (p.state.splash) sawSplash = true; return {phase:'running'}; },
  prepareStatus: async () => { if (p.state.splash) sawSplash = true; return {phase:'done', configs:true}; },
}});
await p.boot();
assert.equal(p.state.splash, false);
p.state.email = 'fixture@example.test';
p.state.password = 'fixture-password';
await p.login();
assert.equal(sawSplash, false);
assert.equal(p.state.splash, false);
assert.equal(p.state.profile.email, profile.email);
assert.ok(!p.app.innerHTML.includes('launch-track'));
''')

    def test_toggle_treats_a_dropped_connect_as_up_when_the_tunnel_answers(self):
        self.run_panel(r'''
let polls = 0;
const p = panel({api: {
  status: async () => ({session: true, connected: false, connecting: false, channel: true}),
  connect: async () => { throw new Error('Failed to fetch'); },
}});
await p.boot();
p.state.profile = {...profile, subscription: {is_active: true}};
p.state.connected = false;
p.api.status = async () => {
  polls += 1;
  if (polls < 2) throw new Error('Failed to fetch');
  return {session: true, connected: true, connecting: false};
};
await p.handle('toggle');
assert.equal(p.state.connected, true);
assert.equal(p.state.error, '');
assert.ok(!String(p.state.error).includes('Failed to fetch'));
''')

    def test_restored_session_stays_on_the_animation_until_account_data_arrives(self):
        self.run_panel(r'''
let releaseProfile;
let saw = {profile:false, servers:false, prepare:false};
const p = panel({api: {
  status: async () => ({session: true, connected: false, channel: true}),
  gate: async () => ({ready: true, line: 'временный канал включён'}),
  profile: () => new Promise((done) => { releaseProfile = () => { saw.profile = p.state.splash; done(profile); }; }),
  servers: async () => { saw.servers = p.state.splash; return {servers:[{slot:'server1', title:'One'}], selected_server:'server1'}; },
  prepareStart: async () => { saw.prepare = p.state.splash; return {phase:'running'}; },
  prepareStatus: async () => ({phase:'done', configs:true, line:'конфиги получены'}),
}});
const pending = p.boot();
await new Promise((done) => setTimeout(done, 300));
assert.equal(p.state.splash, true);
assert.ok(p.app.innerHTML.includes('launch-track'));
assert.equal(p.state.profile, null);
releaseProfile();
await pending;
assert.equal(saw.profile, true);
assert.equal(saw.servers, true);
assert.equal(saw.prepare, true);
assert.equal(p.state.splash, false);
assert.equal(p.state.profile.email, profile.email);
assert.equal(p.state.servers.selected_server, 'server1');
''')

    def test_login_opens_the_menu_without_waiting_for_configs(self):
        self.run_panel(r'''
let release;
const p = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: false, channel: true}),
  login: async () => ({ok: true, profile, connected: false}),
  prepareStatus: () => new Promise((done) => { release = done; }),
}});
await p.boot();
p.state.email = 'fixture@example.test';
p.state.password = 'fixture-password';
let opened = false;
const pending = p.login().then(() => { opened = true; });
await new Promise((done) => setTimeout(done, 200));
assert.equal(opened, true);
assert.equal(p.state.loading, false);
assert.equal(p.state.profile.email, profile.email);
assert.ok(!p.app.innerHTML.includes('launch-track'));
release({phase: 'done', configs: true});
await pending;
''')

    def test_launch_bar_does_not_wait_for_a_stuck_channel(self):
        self.run_panel(r'''
const p = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: false, channel: false}),
  gate: () => new Promise(() => {}),
}});
await p.boot();
assert.equal(p.state.splash, false);
assert.ok(p.app.innerHTML.includes('Канал ещё включается'));
assert.ok(p.app.innerHTML.includes('data-act="login"'));
''')

    def test_login_turns_green_when_the_channel_is_already_up(self):
        self.run_panel(r'''
const p = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: false, channel: true}),
  gate: async () => ({ready: false, line: 'временный канал не включился'}),
}});
await p.boot();
assert.equal(p.state.channelReady, true);
assert.ok(p.app.innerHTML.includes('Канал готов'));
assert.ok(p.app.innerHTML.includes('color:#16A34A'));
assert.ok(!p.app.innerHTML.includes('Канал ещё включается'));
''')

    def test_ready_channel_stays_green_and_a_missing_one_stays_gray(self):
        self.run_panel(r'''
const ready = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: false}),
  gate: async () => ({ready: true, line: 'временный канал включён'}),
}});
await ready.boot();
assert.equal(ready.state.channelReady, true);
assert.ok(ready.app.innerHTML.includes('Канал готов'));
assert.ok(ready.app.innerHTML.includes('color:#16A34A'));
assert.ok(!ready.app.innerHTML.includes('VPN на роутере включён'));
const down = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: false}),
  gate: async () => ({ready: false, line: 'временный канал не включился'}),
}});
await down.boot();
assert.equal(down.state.channelReady, false);
assert.ok(down.app.innerHTML.includes('Канал ещё включается'));
assert.ok(down.app.innerHTML.includes('color:#6B7280'));
assert.ok(!down.app.innerHTML.includes('Канал готов'));
const main = panel({tab: storage(), api: {
  status: async () => ({session: false, connected: true}),
  gate: async () => ({ready: false, line: 'временный канал не включился'}),
}});
await main.boot();
assert.equal(main.state.channelReady, true);
assert.ok(main.app.innerHTML.includes('Канал готов'));
assert.ok(main.app.innerHTML.includes('color:#16A34A'));
''')

    def test_call_in_opens_vk_authorization(self):
        self.run_panel(r'''
const p = panel({tab: storage(), api: {
  callInStatus: async () => ({ok:true, on:true, ready:true, calls:1, detail:'CALL IN, звонков 1'}),
}});
await p.boot();
await p.handle('call-in');
assert.equal(p.state.callInUrl, '/cgi-bin/silent-api/vk');
assert.equal(p.win.lastOpen, '/cgi-bin/silent-api/vk');
assert.equal(p.state.logOpen, false);
assert.equal(p.state.callInOn, true);
assert.equal(p.state.callInWait, false);
assert.ok(p.app.innerHTML.includes('call-in on'));
assert.ok(!p.app.innerHTML.includes('data-act="call-in-use"'));
assert.ok(!p.app.innerHTML.includes('вставьте'));
assert.ok(!p.app.innerHTML.includes('access_token'));
''')

    def test_exceptions_turn_green_when_the_list_is_received(self):
        self.run_panel(r'''
const p = panel({api:{exclusions: async () => ({ru_direct:true, delivery:'received'})}});
await p.boot();
await p.handle('page', {dataset:{page:'exceptions'}});
assert.ok(p.app.innerHTML.includes('Список получен'));
assert.ok(p.app.innerHTML.includes('#15803D'));
assert.ok(!p.app.innerHTML.includes('Список будет получен'));
''')

    def test_logout_shows_login_without_waiting_for_the_channel(self):
        self.run_panel(r'''
let releaseGate;
const p = panel({api:{
  logout: async () => ({ok:true, connected:false}),
  status: async () => ({session:false, connected:false, channel:false}),
  gate: () => new Promise((done) => { releaseGate = done; }),
}});
await p.boot();
const pending = p.logout();
await new Promise((done) => setTimeout(done, 50));
assert.equal(p.state.session, null);
assert.equal(p.state.loading, false);
assert.ok(p.app.innerHTML.includes('data-act="login"'));
releaseGate({ready:true});
await pending;
''')

    def test_logout_keeps_vpn_connected_flag_from_api(self):
        self.run_panel('''
const p=panel({api:{logout:async()=>({ok:true,connected:true}),
  status:async()=>({session:true,connected:true})}});
await p.boot();assert.equal(p.state.connected,true);
p.api.status=async()=>({session:false,connected:true});
await p.logout();
assert.equal(p.state.session,null);
assert.equal(p.state.connected,true);
assert.ok(p.app.innerHTML.includes('data-act="login"'));
''')

    def test_unchecked_remember_requires_login_in_new_tab_without_logout(self):
        self.run_panel('''
const local = storage(); let logouts = 0;
const api = {logout:async()=>{logouts++;return {};}};
const p = panel({local, api}); p.state.email=profile.email;
p.state.password='fixture-password'; p.state.remember=false; await p.login();
const reloaded = panel({local, tab:storage(), api}); await reloaded.boot();
assert.equal(reloaded.state.session, null);
assert.equal(logouts, 0, 'Closing a tab must leave router VPN running');
''')

    def test_devices_navigation_fetches_new_online_state(self):
        self.run_panel('''
let calls=0; const p=panel({api:{login:async()=>({profile:{...profile,
  devices:[{device_name:'Fixture',is_connected:false}]} }),profile:async()=>{
  calls++;return {...profile, devices:[{device_name:'Fixture',is_connected:true}]};
}}}); p.state.email=profile.email; p.state.password='fixture-password';await p.login();
await p.handle('page',{dataset:{page:'devices'}});
assert.equal(p.state.profile.devices[0].is_connected,true);
assert.equal(calls,1);
assert.ok(p.app.innerHTML.includes('VPN онлайн: 1'));
''')

    def test_checked_remember_prefills_credentials_after_logout_and_reopen(self):
        self.run_panel('''
const values=new Map(), local=storage(values);const p=panel({local});
p.state.email=profile.email;p.state.password='fixture-password';await p.login();
const reopened=panel({local});await reopened.boot();
assert.equal(reopened.state.profile.email,profile.email);
assert.equal(p.state.password,'');
await p.logout();
assert.equal(p.state.email,profile.email);
assert.equal(p.state.password,'fixture-password');
assert.ok(p.app.innerHTML.includes('value="fixture-password"'));
const loggedOut=panel({local,api:{status:async()=>({session:false})}});
await loggedOut.boot();assert.equal(loggedOut.state.session,null);
assert.equal(loggedOut.state.email,profile.email);
assert.equal(loggedOut.state.password,'fixture-password');
''')

    def test_unchecked_remember_clears_previous_saved_credentials(self):
        self.run_panel('''
const local=storage();const p=panel({local});
p.state.email=profile.email;p.state.password='fixture-password';await p.login();
await p.logout();p.state.remember=false;p.state.password='new-password';await p.login();
await p.logout();assert.equal(p.state.password,'');assert.equal(p.state.email,'');
const reopened=panel({local,api:{status:async()=>({session:false})}});await reopened.boot();
assert.equal(reopened.state.password,'');assert.equal(reopened.state.email,'');
''')

    def test_failed_login_does_not_replace_saved_credentials(self):
        self.run_panel('''
const local=storage();const p=panel({local});
p.state.email=profile.email;p.state.password='fixture-password';await p.login();await p.logout();
p.state.email='wrong@example.test';p.state.password='wrong-password';
p.api.login=async()=>{throw new Error('Invalid login');};await p.login();
const reopened=panel({local,api:{status:async()=>({session:false})}});await reopened.boot();
assert.equal(reopened.state.email,profile.email);assert.equal(reopened.state.password,'fixture-password');
''')

    def test_unchecked_remember_survives_reload_of_same_tab(self):
        self.run_panel('''
const local=storage(), tab=storage();const p=panel({local,tab});
p.state.email=profile.email;p.state.password='fixture-password';p.state.remember=false;await p.login();
const reloaded=panel({local,tab});await reloaded.boot();
assert.equal(reloaded.state.profile.email,profile.email);
''')

    def test_unavailable_profile_shows_retry_and_never_empty_account(self):
        self.run_panel('''
let healthy=false; const p=panel({api:{profile:async()=>healthy?profile:{detail:'Temporary failure'}}});
await p.boot();assert.equal(p.state.session,null);
assert.ok(p.app.innerHTML.includes('Повторить загрузку аккаунта'));
healthy=true;await p.handle('restore');assert.equal(p.state.profile.email,profile.email);
''')

    def test_profile_poll_preserves_last_data_on_error_and_pauses_when_hidden(self):
        self.run_panel('''
let calls=0;const p=panel({api:{profile:async()=>{calls++;
  if(calls>1)throw new Error('Offline');return profile;}}});await p.boot();
await p.handle('page',{dataset:{page:'devices'}});
assert.equal(p.state.profile.email,profile.email);
assert.ok(p.app.innerHTML.includes('Показаны последние данные'));
// Only the actual list timer runs; an idle or hidden page makes no requests.
p.state.page=null;for(const tick of p.timers)await tick();assert.equal(calls,2);
p.state.page='devices';p.document.hidden=true;
for(const tick of p.timers)await tick();assert.equal(calls,2);
''')

    def test_late_profile_does_not_restore_logged_out_account(self):
        self.run_panel('''
let resolve;const p=panel();await p.boot();
p.api.profile=()=>new Promise(done=>{resolve=done;});
const pending=p.handle('page',{dataset:{page:'devices'}});
await p.logout();resolve(profile);await pending;
assert.equal(p.state.session,null);assert.equal(p.state.profile,null);
assert.ok(p.app.innerHTML.includes('data-act="login"'));
''')

    def test_visible_list_poll_updates_online_devices_without_parallel_requests(self):
        self.run_panel('''
let calls=0, resolve;const p=panel();await p.boot();p.state.page='devices';
p.api.profile=()=>{calls++;return new Promise(done=>{resolve=done;});};
for(const tick of p.timers)tick();p.listeners.focus();
assert.equal(calls,1);
resolve({...profile,devices:[{device_name:'Fixture',is_connected:true}]});
await new Promise(done=>setImmediate(done));
assert.ok(p.app.innerHTML.includes('VPN онлайн: 1'));
''')

    def test_own_router_uses_local_connection_and_other_sessions_keep_server_state(self):
        self.run_panel('''
const p=panel({api:{status:async()=>({session:true,connected:true,device_id:'router'}),
profile:async()=>({...profile,devices:[{id:'router',device_type:'pc',is_connected:false},
  {id:'other',device_type:'pc',is_connected:false}]})}});await p.boot();
assert.equal(p.state.profile.devices[0].self,true);
assert.equal(p.state.profile.devices[0].is_connected,true);
assert.equal(p.state.profile.devices[1].is_connected,false);
p.api.status=async()=>({session:true,connected:false,device_id:'router'});
await p.handle('page',{dataset:{page:'devices'}});
assert.equal(p.state.profile.devices[0].is_connected,false);
assert.equal(p.state.connected,false);
''')

    def test_other_devices_keep_hive_online_while_router_tunnel_is_up(self):
        self.run_panel('''
const p=panel({api:{status:async()=>({session:true,connected:true,device_id:'router'}),
profile:async()=>({...profile,devices:[
  {id:'router',device_type:'pc',device_name:'OpenWrt',is_connected:false},
  {id:'phone',device_type:'android',device_name:'Android',is_connected:true},
  {id:'laptop',device_type:'pc',device_name:'PC',is_connected:true},
]})}});
await p.boot();await p.handle('page',{dataset:{page:'devices'}});
assert.equal(p.state.profile.devices[0].is_connected,true);
assert.equal(p.state.profile.devices[1].is_connected,true);
assert.equal(p.state.profile.devices[2].is_connected,true);
assert.ok(p.app.innerHTML.includes('VPN онлайн: 3'));
assert.equal((p.app.innerHTML.match(/В сети/g)||[]).length,3);
''')

    def test_slow_profile_cannot_undo_completed_vpn_toggle(self):
        self.run_panel('''
let resolve;const p=panel({api:{disconnect:async()=>({connected:false})}});await p.boot();
p.api.profile=()=>new Promise(done=>{resolve=done;});
const pending=p.handle('page',{dataset:{page:'devices'}});
await p.toggleVpn();assert.equal(p.state.connected,false);
resolve(profile);await pending;assert.equal(p.state.connected,false);
''')

    def test_devices_page_exposes_rename_and_delete_actions(self):
        self.run_panel('''
const p=panel({api:{status:async()=>({session:true,connected:true,device_id:'router'}),
  profile:async()=>({...profile,devices:[{id:'router',device_name:'OpenWrt lab',device_type:'pc',is_connected:true},
    {id:'phone',device_name:'Android',device_type:'android',is_connected:false}]})}});
await p.boot();await p.handle('page',{dataset:{page:'devices'}});
assert.ok(p.app.innerHTML.includes('data-act="device-rename"'));
assert.ok(p.app.innerHTML.includes('data-act="device-delete"'));
assert.ok(p.app.innerHTML.includes('data-id="phone"'));
let renamed=null, deleted=null;
p.api.renameDevice=async(id,name)=>{renamed={id,name};};
p.api.deleteDevice=async(id)=>{deleted=id;};
p.api.profile=async()=>({...profile,devices:[{id:'phone',device_name:'Phone',device_type:'android'}]});
await p.handle('device-rename',{dataset:{id:'phone'}});
assert.deepEqual(renamed,{id:'phone',name:'Renamed'});
await p.handle('device-delete',{dataset:{id:'phone',self:'0'}});
assert.equal(deleted,'phone');
''')

    def test_router_tokens_without_panel_flag_stay_on_login_while_vpn_up(self):
        self.run_panel('''
const p=panel({tab:storage(), api:{status:async()=>({session:true,connected:true})}});
await p.boot();
assert.equal(p.state.session,null);
assert.equal(p.state.connected,true);
assert.ok(p.app.innerHTML.includes('data-act="login"'));
assert.ok(p.app.innerHTML.includes('VPN на роутере включён'));
''')


if __name__ == "__main__":
    unittest.main()
