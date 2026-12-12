package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const vkAuthorize = "https://oauth.vk.com/authorize?client_id=7793118&display=mobile&redirect_uri=https%3A%2F%2Foauth.vk.ru%2Fblank.html&response_type=token&scope=1073737727&v=5.199&revoke=1"
const vkUA = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

const vkHook = `<script>
(function(){
  var door="/cgi-bin/silent-api/vk?u=";
  var authPage="https://id.vk.com/auth"+location.search;
  function fix(body){
    if(typeof body!=="string"||!body) return body;
    var here=location.href;
    if(here&&body.indexOf(here)>=0) body=body.split(here).join(authPage);
    var encHere=encodeURIComponent(here), encAuth=encodeURIComponent(authPage);
    if(encHere&&body.indexOf(encHere)>=0) body=body.split(encHere).join(encAuth);
    return body;
  }
  function wrap(u){
    u=String(u||"");
    if(!u||u.indexOf("/cgi-bin/silent-api/vk")===0) return u;
    if(u.indexOf("//")===0) u="https:"+u;
    if(/^https:\/\/([a-z0-9.-]+\.)?(vk\.com|vk\.ru|userapi\.com|vk\.me|assetcache\.ru|vkontakte\.com|vk-portal\.net)([\/:?#]|$)/i.test(u))
      return door+encodeURIComponent(u);
    return u;
  }
  function finish(token){
    var body=token?JSON.stringify({token:token}):null;
    var job=body?fetch("/cgi-bin/silent-api/call-in",{method:"POST",headers:{"Content-Type":"application/json"},body:body}):fetch("/cgi-bin/silent-api/vk-wait",{cache:"no-store"});
    job.finally(function(){
      try{ if(window.opener) window.opener.postMessage({sv:"call-in"}, location.origin); }catch(e){}
      window.close();
    });
  }
  if(window.fetch){
    var of=window.fetch;
    window.fetch=function(input,init){
      if(typeof input==="string") input=wrap(input);
      else if(input&&input.url) input=new Request(wrap(input.url), input);
      if(init&&typeof init.body==="string") init=Object.assign({},init,{body:fix(init.body)});
      return of.call(this,input,init);
    };
  }
  var oo=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(method,url){
    arguments[1]=wrap(url);
    return oo.apply(this, arguments);
  };
  var osend=XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send=function(body){
    if(typeof body==="string") body=fix(body);
    return osend.call(this, body);
  };
  setInterval(function(){
    fetch("/cgi-bin/silent-api/vk-wait",{cache:"no-store"}).then(function(res){return res.json();}).then(function(body){
      if(body&&body.ready) finish("");
    }).catch(function(){});
  }, 2000);
})();
</script>`

type vkSession struct {
	client  *http.Client
	jar     http.CookieJar
	authURL string
	gen     int
	on      bool
	ready   bool
	count   int
	detail  string
}

func (a *Agent) session() *vkSession {
	if a.vk == nil {
		a.vk = &vkSession{}
	}
	return a.vk
}

func exclusionDelivery(direct, tunnelUp, policyReady bool) map[string]any {
	delivery := "waiting"
	if direct {
		if policyReady {
			delivery = "received"
		} else if tunnelUp {
			delivery = "loading"
		}
	}
	return map[string]any{"ru_direct": direct, "delivery": delivery}
}

func (a *Agent) policyReady() bool {
	a.policyMu.RLock()
	defer a.policyMu.RUnlock()
	return a.policyRevision != ""
}

func (a *Agent) startGate() map[string]any {
	a.mu.RLock()
	connected, held := a.connected, a.bootstrapHeld
	a.mu.RUnlock()
	if connected || (held && a.apiPathReady()) {
		a.panelLog("временный канал уже включён")
		return map[string]any{"ok": true, "ready": true, "line": "временный канал включён"}
	}
	pending := map[string]any{"ok": true, "ready": false, "line": "включается временный канал"}
	a.mu.Lock()
	if a.gateStarting || a.connecting {
		a.mu.Unlock()
		return pending
	}
	a.gateStarting = true
	a.mu.Unlock()
	go func() {
		a.op.Lock()
		a.raiseBootstrap()
		a.op.Unlock()
		a.mu.Lock()
		a.gateStarting = false
		a.mu.Unlock()
	}()
	return pending
}

func (a *Agent) panelLog(msg string) {
	if msg == "" || strings.Contains(msg, "access_token") || strings.Contains(msg, "WDTT_VK_ACCESS_TOKEN") {
		return
	}
	line := time.Now().Format("15:04:05") + " " + msg
	a.logMu.Lock()
	defer a.logMu.Unlock()
	if n := len(a.logLines); n > 0 && a.logLines[n-1][9:] == msg {
		return
	}
	a.logLines = append(a.logLines, line)
	if len(a.logLines) > 200 {
		a.logLines = a.logLines[len(a.logLines)-200:]
	}
}

func (a *Agent) panelLogText() string {
	a.logMu.Lock()
	defer a.logMu.Unlock()
	if len(a.logLines) == 0 {
		return "Лог пуст\n"
	}
	return strings.Join(a.logLines, "\n") + "\n"
}

func validVKToken(token string) bool {
	if len(token) < 8 {
		return false
	}
	for _, c := range token {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func permanentToken(raw string) string {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "\r", ""))
	if !strings.Contains(raw, "access_token=") {
		return ""
	}
	payload := raw
	if i := strings.LastIndex(raw, "#"); i >= 0 {
		payload = raw[i+1:]
	} else if i := strings.Index(raw, "?"); i >= 0 {
		payload = raw[i+1:]
	}
	values, err := url.ParseQuery(payload)
	if err != nil {
		return ""
	}
	expires := values.Get("expires_in")
	if expires != "" && expires != "0" {
		return ""
	}
	token := values.Get("access_token")
	if !validVKToken(token) {
		return ""
	}
	return token
}

func vkAllowed(raw string) bool {
	if raw == "" || strings.ContainsAny(raw, " \t\r\n'\"\\") {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" {
		return false
	}
	host := parsed.Hostname()
	for _, suffix := range []string{"vk.com", "vk.ru", "userapi.com", "vk.me", "assetcache.ru", "vkontakte.com", "vk-portal.net"} {
		if host == suffix || strings.HasSuffix(host, "."+suffix) {
			return true
		}
	}
	return false
}

func authQuery(location string) (string, bool) {
	parsed, err := url.Parse(strings.TrimSpace(location))
	if err != nil || parsed.Scheme != "https" || parsed.Path != "/auth" {
		return "", false
	}
	if parsed.Host != "id.vk.com" && parsed.Host != "id.vk.ru" {
		return "", false
	}
	query := parsed.RawQuery
	if !strings.Contains(query, "app_id=7793118") || strings.ContainsAny(query, " \t\r\n'\"<>\\") {
		return "", false
	}
	return query, true
}

func openVKPage(query string) string {
	return "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>VK</title></head><body><p>Открываем вход VK…</p><script>location.replace(\"/cgi-bin/silent-api/vk?" + query + "\");</script></body></html>\n"
}

func (a *Agent) tokenFile() string {
	if a.path == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(a.path), "vk-token")
}

func (a *Agent) callsFile() string {
	if a.path == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(a.path), "vk-calls")
}

func (a *Agent) storedAccount() (string, []string) {
	tokenPath, callsPath := a.tokenFile(), a.callsFile()
	if tokenPath == "" {
		return "", nil
	}
	tokenBytes, err := os.ReadFile(tokenPath)
	if err != nil {
		return "", nil
	}
	token := strings.TrimSpace(string(tokenBytes))
	if !validVKToken(token) {
		return "", nil
	}
	raw, err := os.ReadFile(callsPath)
	if err != nil {
		return token, nil
	}
	var calls []string
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			calls = append(calls, line)
		}
	}
	return token, calls
}

func (a *Agent) writeAccount(token string, calls []string) error {
	tokenPath := a.tokenFile()
	if tokenPath == "" {
		return errors.New("no config path")
	}
	if err := os.WriteFile(tokenPath, []byte(token), 0o600); err != nil {
		return err
	}
	return os.WriteFile(a.callsFile(), []byte(strings.Join(calls, "\n")), 0o600)
}

func (a *Agent) clearAccount() {
	if path := a.tokenFile(); path != "" {
		_ = os.Remove(path)
		_ = os.Remove(a.callsFile())
	}
}

func (a *Agent) beginCallIn(token string) error {
	if !validVKToken(token) {
		return errors.New("temporary")
	}
	if err := a.writeAccount(token, nil); err != nil {
		return err
	}
	s := a.session()
	s.gen++
	gen := s.gen
	s.on = true
	s.ready = false
	s.count = 0
	s.detail = "Создаются звонки"
	go a.buildCalls(gen, token)
	return nil
}

func (a *Agent) callInOff() {
	s := a.session()
	s.gen++
	s.on = false
	s.ready = false
	s.count = 0
	s.detail = ""
	a.clearAccount()
	go a.raiseAccountChannel()
}

func (a *Agent) callInStatus() map[string]any {
	s := a.session()
	on, ready, count, detail := s.on, s.ready, s.count, s.detail
	if token, calls := a.storedAccount(); token != "" && !on && detail == "" {
		on = true
		count = len(calls)
		ready = count > 0
		if ready {
			detail = fmt.Sprintf("CALL IN, звонков %d", count)
		} else {
			detail = "Создаются звонки"
		}
	}
	return map[string]any{"ok": true, "on": on, "calls": count, "ready": ready, "detail": detail}
}

func callHash(link string) string {
	parsed, err := url.Parse(link)
	if err != nil {
		return ""
	}
	last := strings.Trim(parsed.Path, "/")
	if i := strings.LastIndex(last, "/"); i >= 0 {
		last = last[i+1:]
	}
	if len(last) < 6 || len(last) > 128 {
		return ""
	}
	for _, c := range last {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return ""
		}
	}
	return last
}

func (a *Agent) buildCalls(gen int, token string) {
	client := a.session().client
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second}
	}
	var calls []string
	var raised bool
	for i := 0; i < 6; i++ {
		if a.session().gen != gen {
			return
		}
		req, err := http.NewRequest(http.MethodPost, "https://api.vk.ru/method/calls.start", strings.NewReader("v=5.199"))
		if err != nil {
			return
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		res, err := client.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		res.Body.Close()
		var payload struct {
			Response struct {
				OKJoin string `json:"ok_join_link"`
				Join   string `json:"join_link"`
			} `json:"response"`
		}
		_ = json.Unmarshal(body, &payload)
		link := payload.Response.OKJoin
		if link == "" {
			link = payload.Response.Join
		}
		if hash := callHash(link); hash != "" {
			calls = append(calls, hash)
			_ = a.writeAccount(token, calls)
			s := a.session()
			s.count = len(calls)
			s.ready = true
			s.detail = fmt.Sprintf("CALL IN, звонков %d", len(calls))
			if !raised {
				raised = true
				a.raiseAccountChannel()
			}
		}
	}
	if a.session().gen != gen {
		return
	}
	if len(calls) == 0 {
		a.panelLog("CALL IN: звонок не создался")
		s := a.session()
		s.ready = false
		s.detail = "VK не принял вход"
		return
	}
	a.panelLog(fmt.Sprintf("CALL IN: звонков %d", len(calls)))
}

func (a *Agent) vkClient(fresh bool) *http.Client {
	s := a.session()
	if fresh || s.jar == nil {
		jar, _ := cookiejar.New(nil)
		s.jar = jar
		if s.client != nil {
			s.client.Jar = jar
		}
	}
	if s.client != nil {
		return s.client
	}
	s.client = &http.Client{
		Timeout: 25 * time.Second,
		Jar:     s.jar,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return s.client
}

func resolveVK(base, location string) string {
	location = strings.TrimSpace(strings.TrimRight(location, "\r"))
	switch {
	case strings.HasPrefix(location, "https://"):
		return location
	case strings.HasPrefix(location, "//"):
		return "https:" + location
	case strings.HasPrefix(location, "/"):
		parsed, err := url.Parse(base)
		if err != nil {
			return ""
		}
		return "https://" + parsed.Host + location
	default:
		return location
	}
}

func (a *Agent) vkFetch(ctx context.Context, fresh bool, method, target, contentType string, body []byte) (int, http.Header, []byte, error) {
	client := a.vkClient(fresh)
	for hop := 0; hop < 8; hop++ {
		req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
		if err != nil {
			return 0, nil, nil, err
		}
		req.Header.Set("User-Agent", vkUA)
		if auth := a.session().authURL; auth != "" {
			req.Header.Set("Origin", "https://id.vk.com")
			req.Header.Set("Referer", auth)
		}
		if method == http.MethodPost && contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		res, err := client.Do(req)
		if err != nil {
			return 0, nil, nil, err
		}
		payload, _ := io.ReadAll(io.LimitReader(res.Body, 2<<20))
		res.Body.Close()
		location := res.Header.Get("Location")
		if _, ok := authQuery(location); ok && !strings.Contains(target, "://id.vk.com/auth") && !strings.Contains(target, "://id.vk.ru/auth") {
			return res.StatusCode, res.Header, payload, nil
		}
		if permanentToken(location) != "" || res.StatusCode < 300 || res.StatusCode >= 400 || location == "" {
			return res.StatusCode, res.Header, payload, nil
		}
		next := resolveVK(target, location)
		if !vkAllowed(next) {
			return res.StatusCode, res.Header, payload, nil
		}
		target, method, body = next, http.MethodGet, nil
	}
	return 0, nil, nil, errors.New("vk hops")
}

func injectHook(body []byte) []byte {
	lower := strings.ToLower(string(body))
	if i := strings.Index(lower, "<head"); i >= 0 {
		if j := strings.Index(lower[i:], ">"); j >= 0 {
			at := i + j + 1
			out := make([]byte, 0, len(body)+len(vkHook))
			out = append(out, body[:at]...)
			out = append(out, vkHook...)
			out = append(out, body[at:]...)
			return out
		}
	}
	return append(append([]byte{}, body...), vkHook...)
}

func writeVKHTML(w http.ResponseWriter, text string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>CALL IN</title></head><body><p>"+text+"</p></body></html>\n")
}

var hrefAssign = regexp.MustCompile(`location\.href\s*=\s*["']([^"']+)["']`)

func tokenFromHTML(body []byte) string {
	if token := permanentToken(string(body)); token != "" {
		return token
	}
	if match := hrefAssign.FindSubmatch(body); len(match) == 2 {
		return permanentToken(string(match[1]))
	}
	return ""
}

func (a *Agent) serveVK(w http.ResponseWriter, r *http.Request) {
	rawQuery := r.URL.RawQuery
	target := vkAuthorize
	fresh := true
	if raw := r.URL.Query().Get("u"); raw != "" {
		if !vkAllowed(raw) {
			writeVKHTML(w, "Адрес входа VK отклонён")
			return
		}
		target, fresh = raw, false
	} else if strings.Contains(rawQuery, "app_id=7793118") {
		target, fresh = "https://id.vk.com/auth?"+rawQuery, false
	}
	body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	method := r.Method
	if method != http.MethodPost {
		method = http.MethodGet
	}
	_, header, payload, err := a.vkFetch(r.Context(), fresh, method, target, r.Header.Get("Content-Type"), body)
	if err != nil {
		writeVKHTML(w, "VK не ответил. Повторите вход.")
		return
	}
	location := ""
	contentType := ""
	if header != nil {
		location = header.Get("Location")
		contentType = header.Get("Content-Type")
	}
	if query, ok := authQuery(location); ok && !strings.Contains(target, "://id.vk.com/auth") && !strings.Contains(target, "://id.vk.ru/auth") {
		a.session().authURL = "https://id.vk.com/auth?" + query
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, openVKPage(query))
		return
	}
	if token := permanentToken(location); token != "" {
		_ = a.beginCallIn(token)
		writeVKHTML(w, "Вход выполнен. Создаются звонки.")
		return
	}
	if strings.Contains(strings.ToLower(contentType), "html") {
		if token := tokenFromHTML(payload); token != "" {
			_ = a.beginCallIn(token)
			writeVKHTML(w, "Вход выполнен. Создаются звонки.")
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(injectHook(payload))
		return
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (a *Agent) jarHasSession() bool {
	jar := a.session().jar
	if jar == nil {
		return false
	}
	for _, raw := range []string{"https://vk.com/", "https://login.vk.com/", "https://id.vk.com/"} {
		parsed, _ := url.Parse(raw)
		for _, cookie := range jar.Cookies(parsed) {
			if cookie.Name == "remixsid" && cookie.Value != "" {
				return true
			}
		}
	}
	return false
}

func (a *Agent) vkWait() map[string]any {
	if token, _ := a.storedAccount(); token != "" {
		return map[string]any{"ready": true}
	}
	if !a.jarHasSession() {
		return map[string]any{"ready": false}
	}
	_, header, payload, err := a.vkFetch(context.Background(), false, http.MethodGet, vkAuthorize, "", nil)
	if err != nil {
		return map[string]any{"ready": false}
	}
	token := ""
	if header != nil {
		token = permanentToken(header.Get("Location"))
	}
	if token == "" {
		token = tokenFromHTML(payload)
	}
	if token != "" && a.beginCallIn(token) == nil {
		return map[string]any{"ready": true}
	}
	return map[string]any{"ready": false}
}
